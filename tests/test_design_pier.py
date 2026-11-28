"""End-to-end design of a pier with ETABS simulated: forces, story groups, layout, boundary,
shear, ties, steel take-off, DXF and report, all through the MCP tools and the engine."""

import json
from pathlib import Path

import openpyxl
import pytest

from placaia import core, etabs_live
from placaia import etabs_section as es
from placaia import mcp_server as srv
from placaia.etabs_section import Segment

STORIES = ["N1", "N2", "N3", "N4"]
LEVELS = {"N1": [0.0, 3.0], "N2": [3.0, 5.7], "N3": [5.7, 8.4], "N4": [8.4, 11.1]}


class FakeModel:
    def GetModelFilename(self, full):
        return "fake.EDB"


@pytest.fixture
def fake_etabs(monkeypatch, tmp_path):
    rows = ["Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3"]
    for k, st in enumerate(STORIES):
        scale = len(STORIES) - k
        for combo, sgn in (("Comb1", 1), ("Comb2 Max", 1), ("Comb2 Min", -1)):
            for loc in ("Top", "Bottom"):
                rows.append(f"{st},PX,{combo},{loc},{-60 * scale},{sgn * 12 * scale},1,0,{sgn * 2},{sgn * 45 * scale}")

    def export(out_path, combos, piers=None):
        Path(out_path).write_text("\n".join(rows) + "\n", encoding="utf-8")
        return {"path": out_path, "rows": len(rows) - 1}

    monkeypatch.setattr(srv, "etabs_export_pier_forces", export)
    monkeypatch.setattr(etabs_live, "connect", lambda: FakeModel())
    monkeypatch.setattr(etabs_live, "wall_height_and_top_displacement", lambda model, pier, output: {
        "output": output, "hm_m": 11.1, "stories_m": LEVELS, "two_stories_m": 5.7,
        "top_elastic_displacement_cm": 1.0 if output == "SDX" else 0.4, "axis_angle": 90.0})
    monkeypatch.setattr(es, "read_segments", lambda model, pier, story: ([Segment((0, 0), (0, 300), 25)], 90.0, 20.6))
    return tmp_path


def test_design_pier_end_to_end(fake_etabs):
    res = srv.design_pier("PX", str(fake_etabs / "out"), r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"],
                          seismic_cases=["SDX", "SDY"], max_groups=2, waste=0.05, project="Prueba")
    assert res["found"] and res["run_id"] and res["seismic_case"] == "SDX"
    assert res["delta_u_cm"] == pytest.approx(4.131)
    covered = [s for g in res["groups"] for s in g["stories"]]
    assert covered == STORIES  # consecutive groups cover every story once
    for g in res["groups"]:
        assert g["flexure_ok"] and g["boundary_needed_cm"] <= g["layout"]["core_length"]
        assert g["biaxial_ok"] and all(0 < v <= 1 for v in g["biaxial_demand_capacity"].values())
        assert all(x["spacing"] >= 10 for x in g["shear"])
        assert g["steel"]["total_kg"] == pytest.approx(g["steel"]["net_kg"] * 1.05)
        assert Path(g["dxf"]).exists()
        assert "SIN APROBAR" in str(openpyxl.load_workbook(g["memoria"])["Resumen"]["A3"].value)
    assert res["steel_total_kg"] == pytest.approx(sum(g["steel"]["total_kg"] for g in res["groups"]))
    # what the 3D building model needs to place the groups: story elevations above the wall base and the base itself
    assert res["stories_m"] == LEVELS and res["base_m"] == 0.0 and res["tie_bar"] == '3/8"'
    for g in res["groups"]:
        assert es.load(g["section"]).placement is not None


def test_takeoff_binding_matches_hand_count():
    t = core.takeoff(longitudinal_area=100.0, height=3.0, horizontal_length=4.0,
                     horizontal=[{"height": 3.0, "bar_area": 0.71, "spacing": 20.0, "layers": 2}],
                     cores=[], concrete_area=12000.0)
    assert t["longitudinal_kg"] == pytest.approx(235.5)
    assert t["horizontal_kg"] == pytest.approx(16 * 2 * 4.0 * 0.71 * 0.785)
    assert t["confinement_kg"] == 0.0


def test_design_building_skips_columns_and_writes_the_takeoff(fake_etabs, monkeypatch):
    monkeypatch.setattr(etabs_live, "status", lambda model: {
        "model": "fake.EDB", "piers": ["PX", "C1", "PZ"], "stories": list(reversed(STORIES))})
    real = es.read_segments

    def segments(model, pier, story):
        if pier == "C1":
            raise ValueError("el pier C1 no tiene muros en el piso N1")
        if pier == "PZ":
            return [Segment((0, 0), (100, 50), 25)], 90.0, 20.6  # not orthogonal
        return real(model, pier, story)

    monkeypatch.setattr(es, "read_segments", segments)
    res = srv.design_building(str(fake_etabs / "edificio"), r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"],
                              seismic_cases=["SDX"], project="Prueba")
    assert set(res["designed"]) == {"PX"} and set(res["skipped"]) == {"C1", "PZ"}
    assert "ortogonal" in res["skipped"]["PZ"]
    saved = json.loads((fake_etabs / "edificio" / "PX" / "resultado_design.json").read_text(encoding="utf-8"))
    assert saved["pier"] == "PX" and "levels_m" in saved  # what `placaia improve --baseline` reuses
    book = openpyxl.load_workbook(res["takeoff"])["Metrado"]
    assert "SIN APROBAR" in book["A2"].value
    assert res["steel_total_kg"] == pytest.approx(res["designed"]["PX"]["steel_total_kg"])
    assert res["designed"]["PX"]["stories_m"] == LEVELS and res["designed"]["PX"]["tie_bar"] == '3/8"'


def test_impossible_demands_retry_the_extended_grid_and_name_the_stories(fake_etabs, monkeypatch):
    def huge(out_path, combos, piers=None):
        rows = ["Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3"]
        rows += [f"{st},PX,Comb1,Bottom,-100,10,0,0,0,{90000 if st == 'N2' else 10}" for st in STORIES]
        Path(out_path).write_text("\n".join(rows) + "\n", encoding="utf-8")
        return {"path": out_path}

    monkeypatch.setattr(srv, "etabs_export_pier_forces", huge)
    res = srv.design_pier("PX", str(fake_etabs / "imposible"), r=4.86, drift_factor=4.131, combos=["Comb1"],
                          seismic_cases=["SDX"])
    assert res["found"] is False and res["complete"] is False
    assert res["extended_grid"] is True
    assert res["infeasible_stories"] == ["N2"] and "grilla" in res["advice"]
    # The stories that do have a solution are still designed and reported; only N2 is a failed group.
    failed = [g for g in res["groups"] if not g["found"]]
    assert [g["stories"] for g in failed] == [["N2"]]
    assert [s for g in res["groups"] for s in g["stories"]] == STORIES
    assert res["steel_total_kg"] > 0 and all(g["found"] for g in res["groups"] if g["stories"] != ["N2"])


def test_walls_starting_above_the_first_story_are_not_skipped(monkeypatch):
    def segments(model, pier, story):
        if story == "N1":
            raise ValueError(f"el pier {pier} no tiene muros en el piso N1")
        return [Segment((0, 0), (0, 300), 25)], 90.0, 20.6

    monkeypatch.setattr(es, "read_segments", segments)
    assert srv._classify_pier(None, "PU", ["N1", "N2", "N3"]) is None  # starts at N2: designable
    def none(model, pier, story):
        raise ValueError(f"el pier {pier} no tiene muros en el piso {story}")

    monkeypatch.setattr(es, "read_segments", none)
    assert "no tiene muros" in srv._classify_pier(None, "C9", ["N1", "N2"])


_EMPTY_CONTEXT = {"format": "placaia-context/1", "stories": [], "columns": [], "beams": [], "slabs": [], "walls": [],
                  "warnings": []}


def test_design_pier_saves_the_model_geometry_next_to_the_design(fake_etabs, monkeypatch):
    from placaia import etabs_context

    monkeypatch.setattr(etabs_context, "read", lambda model: dict(_EMPTY_CONTEXT))
    res = srv.design_pier("PX", str(fake_etabs / "out"), r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"],
                          seismic_cases=["SDX"])
    assert res["context_file"] == str(fake_etabs / "out" / "modelo_etabs.json") and "warnings" not in res
    assert etabs_context.load(fake_etabs / "out")["format"] == "placaia-context/1"


def test_a_geometry_failure_only_adds_a_warning_to_the_design(fake_etabs, monkeypatch):
    from placaia import etabs_context

    def boom(model):
        raise RuntimeError("COM ocupado")

    monkeypatch.setattr(etabs_context, "read", boom)
    res = srv.design_pier("PX", str(fake_etabs / "out"), r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"],
                          seismic_cases=["SDX"])
    assert res["found"] and "context_file" not in res
    assert any("COM ocupado" in w and "modelo_etabs.json" in w for w in res["warnings"])
    assert not (fake_etabs / "out" / "modelo_etabs.json").exists()


def test_design_building_saves_the_geometry_once_at_the_end(fake_etabs, monkeypatch):
    from placaia import etabs_context

    calls = []
    monkeypatch.setattr(etabs_context, "read", lambda model: calls.append(1) or dict(_EMPTY_CONTEXT))
    monkeypatch.setattr(etabs_live, "status", lambda model: {
        "model": "fake.EDB", "piers": ["PX"], "stories": list(reversed(STORIES))})
    res = srv.design_building(str(fake_etabs / "edificio"), r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"],
                              seismic_cases=["SDX"])
    assert calls == [1] and res["context_file"] == str(fake_etabs / "edificio" / "modelo_etabs.json")
