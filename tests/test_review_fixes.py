"""Regression tests for the review of PR #1 (each test names the failure it guards)."""

import json
import math
from pathlib import Path

import pytest

from placaia import core
from placaia import mcp_server as srv

SOURCE = Path(__file__).resolve().parents[1] / "fixtures" / "p1a" / "source"
CDB = str(SOURCE / "P1A.CDB")
HEADER = "Story,Pier,Load Case/Combo,Location,P,V2,V3,T,M2,M3\n"


def _csv(tmp_path, rows: list[str]) -> str:
    p = tmp_path / "forces.csv"
    p.write_text(HEADER + "".join(r + "\n" for r in rows), encoding="utf-8")
    return str(p)


def _strict_json(obj) -> None:
    json.dumps(obj, allow_nan=False)  # what serde_json and the MCP transport accept


def test_out_of_range_pu_does_not_crash_the_biaxial_check(tmp_path):
    # Pu far above φPn,max: the engine has no capacity at that load, so the ratio is unbounded.
    forces = _csv(tmp_path, ["N1,P1a,Crush,Bottom,-90000,10,1,0,5,50", "N1,P1a,Comb1,Bottom,-500,10,1,0,5,50"])
    r = srv.check_wall_biaxial(CDB, forces, pier="P1a")
    assert r["passes"] is False and r["failures"] >= 1
    assert r["governing"][0]["combo"] == "Crush" and r["governing"][0]["dc"] is None
    assert r["max_demand_capacity"] is None
    _strict_json(r)


def test_out_of_range_pu_does_not_crash_the_uniaxial_check(tmp_path):
    forces = _csv(tmp_path, ["N1,P1a,Crush,Bottom,-90000,10,1,0,5,50"])
    r = srv.check_wall(CDB, forces, pier="P1a")
    assert r["passes"] is False
    _strict_json(r)


def test_core_reads_unbounded_ratios_as_infinite(tmp_path):
    wall = srv._wall(CDB)
    forces = [{"story": "N1", "pier": "P1a", "combo": "Crush", "location": "Bottom",
               "p": -90000.0, "v2": 10.0, "v3": 1.0, "t": 0.0, "m2": 5.0, "m3": 50.0}]
    b = core.check_biaxial(wall, forces)
    assert math.isinf(b["max_demand_capacity"]) and math.isinf(b["checks"][0]["demand_capacity"])
    assert core.json_safe({"a": [math.inf, 1.0, {"b": -math.inf}], "c": math.nan}) == {"a": [None, 1.0, {"b": None}], "c": None}


# ---------- design flow from ETABS (simulated) ----------

import openpyxl  # noqa: E402

from placaia import etabs_live  # noqa: E402
from test_design_pier import LEVELS, fake_etabs  # noqa: E402,F401  (fixture)

DESIGN = dict(r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"], seismic_cases=["SDX", "SDY"], project="Prueba")


def _strict_cases(monkeypatch):
    """ETABS only knows real cases: an envelope name like 'Comb2 Max' is rejected, as in the API."""
    def displ(model, pier, output):
        if output not in ("SDX", "SDY"):
            raise ValueError(f"{output!r} no es un caso ni una combinación del modelo")
        return {"output": output, "hm_m": 11.1, "stories_m": LEVELS, "two_stories_m": 5.7,
                "top_elastic_displacement_cm": 1.0, "axis_angle": 90.0}
    monkeypatch.setattr(etabs_live, "wall_height_and_top_displacement", displ)


def test_grouping_reads_story_levels_without_a_load_case(fake_etabs, monkeypatch):
    # Review #4: group_pier_stories passed the CSV's first combo ('Comb1' / 'Comb2 Max') as a case.
    _strict_cases(monkeypatch)
    res = srv.design_pier("PX", str(fake_etabs / "out"), **DESIGN)
    assert res["found"]


def test_building_result_has_no_nulls_where_lists_are_expected(fake_etabs, monkeypatch):
    # Review #3: res.get(...) turned absent keys into explicit nulls the app could not parse.
    monkeypatch.setattr(etabs_live, "status", lambda model: {"model": "fake.EDB", "piers": ["PX"], "stories": ["N4", "N3", "N2", "N1"]})
    res = srv.design_building(str(fake_etabs / "edificio"), **DESIGN)
    px = res["designed"]["PX"]
    assert px["infeasible_stories"] == []
    for g in px["groups"]:
        assert all(v is not None for k, v in g.items() if k not in ("title", "reason", "layout", "steel", "section", "dxf", "memoria")), g
    _strict_json(res)


def test_takeoff_does_not_mark_a_group_that_fails_biaxial_as_complying(fake_etabs, monkeypatch):
    # Review #6: the workbook's 'Cumple' ignored biaxial_ok.
    monkeypatch.setattr(etabs_live, "status", lambda model: {"model": "fake.EDB", "piers": ["PX"], "stories": ["N4", "N3", "N2", "N1"]})
    real = srv.check_wall_biaxial
    monkeypatch.setattr(srv, "check_wall_biaxial", lambda *a, **k: {**real(*a, **k), "passes": False})
    res = srv.design_building(str(fake_etabs / "edificio"), **DESIGN)
    assert not res["designed"]["PX"]["complete"]
    ws = openpyxl.load_workbook(res["takeoff"])["Metrado"]
    head = next(r for r in ws.iter_rows(values_only=True) if r and r[0] == "Placa")
    col = head.index("Cumple")
    marks = [r[col] for r in ws.iter_rows(values_only=True) if r and r[0] == "PX"]
    assert marks and "Sí" not in marks


def test_upper_groups_survive_when_the_base_group_has_no_layout(fake_etabs, monkeypatch):
    # Review #5: base_section stayed None, so every upper group raised 'no incluye el piso base'.
    monkeypatch.setattr(srv, "group_pier_stories", lambda pier, forces, **k: {
        "found": True, "groups": [{"stories": ["N1"]}, {"stories": ["N2", "N3", "N4"]}]})
    real = srv.optimize_layout
    monkeypatch.setattr(srv, "optimize_layout", lambda pier, story, *a, **k: (
        {"found": False, "web_rejected": 0} if story == "N1" else real(pier, story, *a, **k)))
    res = srv.design_pier("PX", str(fake_etabs / "out"), **DESIGN)
    by = {tuple(g["stories"]): g for g in res["groups"]}
    assert by[("N1",)]["found"] is False
    assert by[("N2", "N3", "N4")]["found"] is True
    assert not res["complete"]
