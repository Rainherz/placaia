"""Minimum web reinforcement and end-specific confinement (P4-like 200 x 35 cm wall).

The rules live in placa-core; these tests check that the Python layers use the engine's answers:
layouts below the web minimum are discarded, ends that need no special boundary element get
ordinary ties or none, and the DXF, the take-off and the memoria say so per core.
"""

import dataclasses
from pathlib import Path

import ezdxf
import openpyxl
import pytest

from placaia import core, dxf, etabs_live, memoria
from placaia import etabs_section as es
from placaia import mcp_server as srv
from placaia.etabs_section import Layout, Segment

STORIES = ["N1", "N2", "N3", "N4"]
LEVELS = {"N1": [0.0, 3.0], "N2": [3.0, 5.7], "N3": [5.7, 8.4], "N4": [8.4, 11.1]}
MAT = {"fc": 210.0, "fy": 4200.0}
WALL = [Segment((0, 0), (0, 200), 35)]


class FakeModel:
    def GetModelFilename(self, full):
        return "fake.EDB"


def _rows(heavy=("N1", "N2")):
    rows = ["Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3"]
    for st in STORIES:
        p, v, m = (-100, 15, 150) if st in heavy else (-40, 8, 20)
        for combo, sgn in (("Comb1", 1), ("Comb2 Max", 1), ("Comb2 Min", -1)):
            for loc in ("Top", "Bottom"):
                rows.append(f"{st},P4,{combo},{loc},{p},{sgn * v},0,0,0,{sgn * m}")
    return rows


@pytest.fixture
def fake_etabs(monkeypatch, tmp_path):
    def export(out_path, combos, piers=None):
        Path(out_path).write_text("\n".join(_rows()) + "\n", encoding="utf-8")
        return {"path": out_path}

    monkeypatch.setattr(srv, "etabs_export_pier_forces", export)
    monkeypatch.setattr(etabs_live, "connect", lambda: FakeModel())
    monkeypatch.setattr(etabs_live, "story_levels", lambda model, pier: {
        "pier": pier, "hm_m": 11.1, "stories_m": LEVELS, "two_stories_m": 5.7})
    monkeypatch.setattr(etabs_live, "wall_height_and_top_displacement", lambda model, pier, output: {
        "output": output, "hm_m": 11.1, "stories_m": LEVELS, "two_stories_m": 5.7,
        "top_elastic_displacement_cm": 1.0, "axis_angle": 90.0})
    monkeypatch.setattr(es, "read_segments", lambda model, pier, story: (WALL, 90.0, 20.6))
    srv._built_wall.cache_clear()
    return tmp_path


# ---------- engine binding ----------

def test_web_check_binding_flags_p4_web_below_0_0025_above_the_shear_threshold():
    steel = {"bar_area": 0.71, "spacing": 20.0, "layers": 2}
    r = core.web_check(vu=120.0, acw=7000.0, thickness=35.0, material=MAT, horizontal=steel, vertical=steel)
    assert r["requirement"]["above_threshold"] and r["requirement"]["rho_v_min"] == 0.0025
    assert r["vertical"]["rho_provided"] == pytest.approx(2 * 0.71 / (35 * 20), rel=1e-12)  # 0.00203
    assert not r["vertical"]["ok"] and not r["ok"]
    # threshold 0.27·√210·7000 kgf = 27.39 t: 20 t is below it, 50 t is not
    low = core.web_check(vu=20.0, acw=7000.0, thickness=35.0, material=MAT, vertical=steel)
    assert low["requirement"]["rho_v_min"] == 0.0015 and low["ok"]
    mid = core.web_check(vu=50.0, acw=7000.0, thickness=35.0, material=MAT, vertical=steel)
    assert mid["requirement"]["rho_v_min"] == 0.0025 and not mid["ok"]


def test_design_shear_reports_the_web_minimum_it_applied():
    r = core.design_shear(vua=20.0, mua=100.0, mn=100.0, r=4.5, hm=18.0, lm=2.0, thickness=35.0, material=MAT,
                          bar_area=0.71, layers=2)
    assert r["rho_h_min"] == 0.0020 and r["vu_threshold"] == pytest.approx(27.389, abs=0.01)
    assert r["rho_h_provided"] >= r["rho_h"] - 1e-12 and r["spacing"] <= r["spacing_max"] == 40.0


# ---------- layouts below the minimum are rejected ----------

def test_optimize_layout_rejects_web_layouts_below_the_minimum(fake_etabs, monkeypatch):
    forces = str(fake_etabs / "f.csv")
    Path(forces).write_text("\n".join(_rows()) + "\n", encoding="utf-8")
    monkeypatch.setattr(etabs_live, "connect", lambda: FakeModel())
    weak = {"core_bars": ['5/8"'], "core_lengths": [60], "core_spacings": [10], "web_bars": ['3/8"'],
            "web_spacings": [20]}  # rho_v = 0.00203
    above = srv.optimize_layout("P4", "N1", forces, str(fake_etabs / "a.json"), grid=weak, web_vu=120.0)
    assert above["found"] is False and above["web_rejected"] == 1 and above["total"] == 0
    below = srv.optimize_layout("P4", "N1", forces, str(fake_etabs / "b.json"), grid=weak, web_vu=20.0)
    assert below["found"] is True and below["web_rejected"] == 0  # 20 t < 27.39 t: 0.00203 >= 0.0015

    grid = {**weak, "web_spacings": [15, 20]}  # 3/8" @ 15: 0.00270 passes 0.0025
    r = srv.optimize_layout("P4", "N1", forces, str(fake_etabs / "c.json"), grid=grid, web_vu=120.0)
    assert r["found"] and r["layout"]["web_spacing"] == 15 and r["web_rejected"] == 1


def test_web_vertical_steel_takes_the_core_bars_when_the_wall_is_all_core():
    webs = [{"t": 35.0, "l": 100.0}, {"t": 35.0, "l": 300.0}]
    lay = Layout('5/8"', 60, 15, '3/8"', 20)
    short, long_ = es.web_vertical_steel(webs, lay)
    assert (short["bar"], short["spacing"]) == ('5/8"', 15)  # 100 cm <= two cores of 60 cm
    assert (long_["bar"], long_["spacing"], long_["layers"]) == ('3/8"', 20, 2)


# ---------- per-core detail ----------

def _wall_p4(core_length=60, core_bar='5/8"'):
    return es.build_wall(WALL, 90.0, 20.6, 4200.0, Layout(core_bar, core_length, 15, '3/8"', 20))


def _end(end, detail, needs=False, rho=0.0076):
    return {"end": end, "detail": detail, "needs_special": needs, "rho_end": rho, "rho_limit": 0.0068,
            "tie_spacing_max": 20.0 if detail == "ordinary" else None}


def test_core_details_pick_the_most_demanding_detail_of_each_end():
    wall = _wall_p4()
    ends = [_end("low", "none", rho=0.004), _end("low", "special", True), _end("high", "ordinary")]
    d = srv.core_details(wall, ends)
    assert [x["detail"] for x in d] == ["special", "ordinary"]  # low core, high core
    assert d[1]["tie_spacing_max"] == 20.0 and d[0]["end"] == "low"


def test_a_core_that_is_at_no_wall_end_stays_special():
    t = [Segment((0, 0), (0, 200), 35), Segment((-100, 100), (100, 100), 20)]  # a crossing wall: joint cores
    wall = es.build_wall(t, 90.0, 20.6, 4200.0, Layout('5/8"', 60, 15, '3/8"', 20))
    d = srv.core_details(wall, [_end("low", "none", rho=0.004), _end("high", "none", rho=0.004)])
    assert any(x["detail"] == "special" and x["end"] is None for x in d)


def test_core_confinement_gives_ordinary_ties_at_the_engine_spacing_and_none_for_light_ends():
    wall = _wall_p4()
    wall = dataclasses.replace(wall, core_details=srv.core_details(wall, [_end("low", "ordinary"),
                                                                           _end("high", "none", rho=0.004)]))
    low, high = srv.core_confinement(wall, '3/8"')
    assert (low["detail"], low["s"], low["crossties"], low["hx_ok"]) == ("ordinary", 20.0, 0, None)
    assert low["tie"] == {"bar": '3/8"', "spacing": 20.0, "crossties": [], "detail": "ordinary"}
    assert (high["detail"], high["s"], high["tie"]["spacing"]) == ("none", None, None)
    special = srv.core_confinement(dataclasses.replace(wall, core_details=[]), '3/8"')
    assert all(c["detail"] == "special" and c["s"] for c in special)  # no details: as before


def test_takeoff_charges_special_ordinary_and_no_ties_per_core():
    wall = _wall_p4()
    heights = {"N3": 2.7}
    shear = [{"story": "N3", "bar": '3/8"', "spacing": 20.0}]
    special = srv._group_takeoff(wall, heights, shear, srv.core_confinement(wall, '3/8"'), '3/8"', 0.0)
    mixed_wall = dataclasses.replace(wall, core_details=srv.core_details(
        wall, [_end("low", "ordinary"), _end("high", "none", rho=0.004)]))
    mixed = srv._group_takeoff(mixed_wall, heights, shear, srv.core_confinement(mixed_wall, '3/8"'), '3/8"', 0.0)
    assert special["confinement_special_kg"] == special["confinement_kg"] > 0
    assert mixed["confinement_special_kg"] == 0.0
    assert 0 < mixed["confinement_ordinary_kg"] == mixed["confinement_kg"] < special["confinement_kg"]


def test_dxf_labels_each_core_special_ordinary_or_none(tmp_path):
    wall = _wall_p4()
    wall = dataclasses.replace(wall, core_details=srv.core_details(wall, [_end("low", "ordinary"),
                                                                           _end("high", "none", rho=0.004)]))
    ties = [c["tie"] for c in srv.core_confinement(wall, '3/8"')]
    out = dxf.write_section(wall, tmp_path / "p4.dxf", "P4", ties=ties)
    doc = ezdxf.readfile(out)
    texts = [e.dxf.text for e in doc.modelspace().query("TEXT")]
    assert any("(estribos ord.)" in t and "@ .20" in t for t in texts)
    assert any("(sin confinamiento)" in t for t in texts)
    hoops = [e for e in doc.modelspace().query("LWPOLYLINE") if e.dxf.layer == "ESTRIBOS"]
    assert len(hoops) == 1  # the ordinary core only: the unconfined one draws no tie


def test_memoria_lists_the_end_detail_and_the_web_minimum(tmp_path):
    ends = [{"end": "low", "c_max": 10.0, "governing": "N3 C1 Bottom", "c_limit": 66.7, "needs_by_displacement": False,
             "stress_max": 20.0, "needs_by_stress": False, "length": 5.0, "rho_end": 0.0076, "rho_ok": True,
             "needs_special": False, "detail": "ordinary", "rho_limit": 0.0068, "tie_spacing_max": 20.0}]
    shear = {"rho_h": 0.002, "rho_h_min": 0.002, "rho_h_provided": 0.00203, "vu_threshold": 87.46,
             "web_check": {"requirement": {"rho_h_min": 0.002, "rho_v_min": 0.0015, "spacing_max": 40.0},
                           "vertical": [{"t": 35.0, "bar": '3/8"', "spacing": 20.0, "rho_provided": 0.00203,
                                         "ok": True}], "ok": True}}
    out = memoria.write_memoria(
        tmp_path / "m.xlsx", project={"name": "P"}, wall={}, checks={}, shear=shear,
        boundary={"story": "N3", "location": "Bottom", "sign": "as_exported", "ends": ends}, articles=[], runs=[],
        approval=None, core_details=[{"detail": "ordinary", "end": "low", "rho_end": 0.0076, "rho_limit": 0.0068,
                                      "tie_spacing_max": 20.0}])
    wb = openpyxl.load_workbook(out)
    text = " ".join(str(c.value) for ws in (wb["Corte"], wb["Elementos de borde"]) for row in ws.iter_rows()
                    for c in row if c.value is not None)
    assert "Estribos ordinarios" in text and "Detalle transversal por núcleo" in text
    assert "Cumple el refuerzo mínimo del alma" in text


# ---------- end to end ----------

def test_p4_like_wall_upper_stories_get_no_special_confinement_and_a_lighter_takeoff(fake_etabs):
    res = srv.design_pier("P4", str(fake_etabs / "out"), r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"],
                          seismic_cases=["SDX"], max_groups=2, project="P4")
    assert res["found"], res
    by_story = {s: g for g in res["groups"] for s in g["stories"]}
    low, up = by_story["N1"], by_story["N4"]
    assert low is not up
    assert all(c["detail"] == "special" for c in low["core_details"])  # boundary elements needed: unchanged
    assert up["boundary_needed_cm"] == 0.0
    assert up["core_details"] and all(c["detail"] in ("ordinary", "none") for c in up["core_details"])
    # lighter than charging every core as a full special boundary element
    wall = srv._wall(up["section"])
    special = srv.core_confinement(dataclasses.replace(wall, core_details=[]), '3/8"')
    heights = {s: LEVELS[s][1] - LEVELS[s][0] for s in up["stories"]}
    all_special = srv._group_takeoff(wall, heights, up["shear"], special, '3/8"', 0.0)
    assert up["steel"]["confinement_kg"] < all_special["confinement_kg"]
    assert up["steel"]["confinement_special_kg"] == 0.0
    # the DXF says so core by core
    texts = [e.dxf.text for e in ezdxf.readfile(up["dxf"]).modelspace().query("TEXT")]
    assert any("(estribos ord.)" in t or "(sin confinamiento)" in t for t in texts)
    low_texts = [e.dxf.text for e in ezdxf.readfile(low["dxf"]).modelspace().query("TEXT")]
    assert not any("(estribos ord.)" in t or "(sin confinamiento)" in t for t in low_texts)
    # every story's web meets the minimum
    for g in (low, up):
        assert all(x["web_ok"] and x["rho_h"] >= x["rho_h_min"] - 1e-12 for x in g["shear"])
        assert all(x["rho_v"] is None or x["rho_v"] >= x["rho_v_min"] - 1e-12 for x in g["shear"])
