"""Regression tests for the findings of the external review of the PR (one section per finding)."""

import pytest

from placaia import core
from placaia import etabs_section as es
from placaia import mcp_server as srv
from placaia.etabs_section import Layout, Segment

LAYOUT = Layout(core_bar='3/4"', core_length=60, core_spacing=15, web_bar='3/8"', web_spacing=20, cover=6)
HEADER = "Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3\n"


def _section(tmp_path):
    wall = es.build_wall([Segment((0, 0), (0, 300), 25)], axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    return wall, str(es.save(wall, tmp_path / "w.json", source={"pier": "PX", "story": "N1"}))


# ---------- 2. non-finite D/C never reaches Python as null ----------

def test_combination_above_pure_compression_is_flagged_not_null(tmp_path):
    wall, sec = _section(tmp_path)
    forces = [{"story": "N1", "pier": "PX", "combo": "C", "location": "Bottom", "p": -1e5, "v2": 0.0, "v3": 0.0,
               "t": 0.0, "m2": 5.0, "m3": 20.0}]
    bi = core.check_biaxial(wall, forces)
    assert bi["checks"][0]["demand_capacity"] == 999.0 and bi["checks"][0]["out_of_range"] is True
    assert bi["max_demand_capacity"] == 999.0 and bi["passes"] is False and bi["out_of_range"] is True
    uni = core.verify(wall, forces)
    assert uni["max_demand_capacity"] == 999.0 and uni["checks"][0]["strong"]["out_of_range"] is True


def test_check_tools_fail_the_combination_instead_of_crashing(tmp_path):
    _, sec = _section(tmp_path)
    csv = tmp_path / "f.csv"
    csv.write_text(HEADER + "N1,PX,Ok,Bottom,-50,5,0,0,0,20\nN1,PX,Crush,Bottom,-100000,5,0,0,5,20\n",
                   encoding="utf-8")
    bi = srv.check_wall_biaxial(sec, str(csv), pier="PX")
    assert bi["passes"] is False and bi["out_of_range"] is True and bi["failures"] == 1
    assert bi["governing"][0]["combo"] == "Crush" and bi["governing"][0]["out_of_range"] is True
    assert bi["governing"][0]["dc"] == 999.0
    uni = srv.check_wall(sec, str(csv), pier="PX")
    assert uni["passes"] is False and uni["out_of_range"] is True
    assert uni["failures"][0]["combo"] == "Crush" and uni["failures"][0]["out_of_range"] is True


# ---------- shared ETABS fakes ----------

from pathlib import Path

import openpyxl

from placaia import etabs_live

STORIES = ["N1", "N2", "N3", "N4"]
LEVELS = {"N1": [0.0, 3.0], "N2": [3.0, 5.7], "N3": [5.7, 8.4], "N4": [8.4, 11.1]}


class FakeModel:
    def GetModelFilename(self, full):
        return "fake.EDB"


def _write_forces(path, rows):
    Path(path).write_text(HEADER + "\n".join(rows) + "\n", encoding="utf-8")
    return str(path)


def _fake_etabs(monkeypatch, known_cases=None):
    """Open model with 4 stories of a 300 x 25 cm wall. `known_cases` limits the names ETABS accepts."""
    seen = []

    def displacement(model, pier, output):
        seen.append(output)
        if known_cases is not None and output not in known_cases:
            raise ValueError(f"{output!r} no es un caso ni una combinación del modelo")
        return {"output": output, "hm_m": 11.1, "stories_m": LEVELS, "two_stories_m": 5.7,
                "top_elastic_displacement_cm": 1.0, "axis_angle": 90.0}

    monkeypatch.setattr(etabs_live, "connect", lambda: FakeModel())
    monkeypatch.setattr(etabs_live, "wall_height_and_top_displacement", displacement)
    monkeypatch.setattr(es, "read_segments", lambda model, pier, story: ([Segment((0, 0), (0, 300), 25)], 90.0, 20.6))
    srv._built_wall.cache_clear()
    return seen


# ---------- 4. story grouping asks ETABS for real case names ----------

def test_story_grouping_uses_the_real_combo_name_not_the_envelope_label(monkeypatch, tmp_path):
    seen = _fake_etabs(monkeypatch, known_cases={"Env", "Zeta"})
    rows = []
    for st in STORIES:
        for combo in ("Env Max", "Env Min", "Zeta"):  # ETABS envelopes come as "<combo> Max / Min"
            rows.append(f"{st},PX,{combo},Bottom,-60,5,0,0,1,30")
    forces = _write_forces(tmp_path / "f.csv", rows)
    res = srv.group_pier_stories("PX", forces, max_groups=2)
    assert res["found"] is True
    assert seen and all(name in {"Env", "Zeta"} for name in seen), seen


def test_envelope_labels_map_to_the_combo_that_owns_them():
    assert etabs_live.case_name("Comb1 Max") == "Comb1"
    assert etabs_live.case_name("Comb1 Min") == "Comb1"
    assert etabs_live.case_name("Comb1") == "Comb1"
    assert etabs_live.case_name("SDX Max") == "SDX"


# ---------- 5. every group is designed on its own ----------

def test_a_base_group_without_layout_does_not_lose_the_upper_groups(monkeypatch, tmp_path):
    _fake_etabs(monkeypatch)
    rows = []
    for k, st in enumerate(STORIES):
        scale = len(STORIES) - k
        m3 = 90000 if st == "N1" else 45 * scale  # nothing carries N1
        for combo, sgn in (("Comb1", 1), ("Comb2 Max", 1), ("Comb2 Min", -1)):
            for loc in ("Top", "Bottom"):
                rows.append(f"{st},PX,{combo},{loc},{-60 * scale},{sgn * 12 * scale},1,0,{sgn * 2},{sgn * m3}")

    def export(out_path, combos, piers=None):
        return {"path": _write_forces(out_path, rows)}

    monkeypatch.setattr(srv, "etabs_export_pier_forces", export)
    res = srv.design_pier("PX", str(tmp_path / "out"), r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"],
                          seismic_cases=["SDX"], max_groups=2, project="Prueba")
    assert res["found"] is False and res["complete"] is False
    assert res["infeasible_stories"] == ["N1"]
    by_first = {g["stories"][0]: g for g in res["groups"]}
    assert by_first["N1"]["found"] is False and by_first["N1"]["reason"]
    upper = [g for g in res["groups"] if g["stories"][0] != "N1"]
    assert upper and all(g["found"] for g in upper)  # N2..N4 designed and reported
    assert [s for g in res["groups"] for s in g["stories"]] == STORIES
    assert res["steel_total_kg"] > 0
    assert res["steel_total_kg"] == pytest.approx(sum(g["steel"]["total_kg"] for g in upper))
    # Without a designed base group the shear cannot take the base factor: not silently "ok".
    assert all(g["shear_ok"] is False and g["shear_note"] for g in upper)


# ---------- 6. the take-off's "Cumple" uses every check ----------

def _fake_group(stories, **over):
    g = {"stories": stories, "found": True, "title": "N1-N2", "layout": {"core_bar": '3/4"'},
         "max_demand_capacity": {"as_exported": 0.5}, "biaxial_demand_capacity": {"as_exported": 0.5},
         "flexure_ok": True, "biaxial_ok": True, "shear": [], "shear_ok": True, "cores_failing_hx": [],
         "cores_needing_closer_bars": [], "boundary_needed_cm": 0.0, "core_details": [],
         "web_layouts_rejected": 0, "section": "s.json", "dxf": "d.dxf", "memoria": "m.xlsx",
         "steel": {"longitudinal_kg": 1.0, "horizontal_kg": 1.0, "confinement_kg": 1.0, "total_kg": 3.0,
                   "concrete_m3": 1.0, "kg_per_m3": 3.0}}
    g.update(over)
    return g


def _building(monkeypatch, tmp_path, groups_by_pier):
    monkeypatch.setattr(etabs_live, "connect", lambda: FakeModel())
    monkeypatch.setattr(etabs_live, "status", lambda model: {
        "model": "fake.EDB", "piers": list(groups_by_pier), "stories": list(reversed(STORIES))})
    monkeypatch.setattr(srv, "_classify_pier", lambda model, pier, stories: None)

    def fake(pier, out_dir, **kw):
        groups = groups_by_pier[pier]
        ok = [g for g in groups if g.get("found")]
        return {"pier": pier, "found": len(ok) == len(groups), "complete": False, "run_id": 1, "hm_m": 11.1,
                "delta_u_cm": 4.0, "seismic_case": "SDX", "steel_total_kg": 3.0 * len(ok), "groups": groups}

    monkeypatch.setattr(srv, "design_pier", fake)
    return srv.design_building(str(tmp_path / "b"), r=4.86, drift_factor=4.131, combos=["C"], seismic_cases=["S"])


@pytest.mark.parametrize("bad", [
    {"biaxial_ok": False}, {"flexure_ok": False}, {"shear_ok": False},
    {"cores_failing_hx": [{"core": 0}]}, {"cores_needing_closer_bars": [{"core": 0}]},
])
def test_takeoff_cumple_needs_flexure_biaxial_shear_web_and_boundary(monkeypatch, tmp_path, bad):
    res = _building(monkeypatch, tmp_path, {"P1": [_fake_group(["N1", "N2"]), _fake_group(["N3"], **bad)]})
    ws = openpyxl.load_workbook(res["takeoff"])["Metrado"]
    cumple = [ws.cell(row=r, column=9).value for r in (5, 6)]
    assert cumple == ["Sí", "Revisar"], cumple
    assert res["complete"] is False


def test_takeoff_marks_cumple_when_everything_passes(monkeypatch, tmp_path):
    res = _building(monkeypatch, tmp_path, {"P1": [_fake_group(["N1", "N2"])]})
    ws = openpyxl.load_workbook(res["takeoff"])["Metrado"]
    assert ws.cell(row=5, column=9).value == "Sí"


# ---------- 3. the building summary never carries null for lists or maps ----------

def test_building_summary_has_lists_and_maps_not_nulls(monkeypatch, tmp_path):
    failed = {"stories": ["N1"], "found": False, "reason": "sin armado", "boundary_needed_cm": 80.0}
    res = _building(monkeypatch, tmp_path, {"P1": [failed, _fake_group(["N2", "N3"])], "P2": [_fake_group(["N1"])]})
    p1 = res["designed"]["P1"]
    assert p1["infeasible_stories"] == []
    bad = p1["groups"][0]
    assert bad["max_demand_capacity"] == {} and bad["biaxial_demand_capacity"] == {}
    assert bad["shear"] == [] and bad["cores_failing_hx"] == [] and bad["core_details"] == []
    assert bad["flexure_ok"] is False and bad["biaxial_ok"] is False and bad["shear_ok"] is False
    assert bad["found"] is False and bad["layout"] is None and bad["steel"] is None
    for pier in res["designed"].values():
        for g in pier["groups"]:
            for k in ("stories", "max_demand_capacity", "biaxial_demand_capacity", "shear", "cores_failing_hx",
                      "cores_needing_closer_bars", "core_details"):
                assert g[k] is not None, k
        assert pier["infeasible_stories"] is not None


# ---------- 7. the spectrum is written in the decimal separator ETABS reads ----------

import json as _json

from placaia import etabs_model

FIELDS = ("Name", "Period", "Value", "DampRatio", "GUID")


def _tables(existing=(), n=0):
    sent = {}

    class Tables:
        def GetTableForEditingArray(self, key, group):
            return [1, FIELDS, n, existing, 0]

        def SetTableForEditingArray(self, key, version, flds, count, data):
            sent["n"], sent["data"] = count, list(data)
            return [0]

        def ApplyEditedTables(self, log):
            return [0, 0, 0, 0, "", 0]

    return type("M", (), {"DatabaseTables": Tables()})(), sent


def _cells(sent, col):
    return [sent["data"][i * len(FIELDS) + FIELDS.index(col)] for i in range(sent["n"])]


@pytest.mark.parametrize("known, expected_sep", [("0,05", ","), ("0.05", ".")])
def test_separator_is_read_back_from_an_existing_table_value(monkeypatch, known, expected_sep):
    monkeypatch.setattr(etabs_model, "_windows_decimal", lambda: "?")  # must not be consulted
    existing = ("UnifRS", "0", "1", known, "g1", None, "1", "1", None, None)
    model, sent = _tables(existing, n=2)
    etabs_model._set_user_function(model, "ESPXX", [0.0, 0.5], [2.5, 1.25])
    values = [v for v in _cells(sent, "Value") if v][-2:]
    assert values == [f"2{expected_sep}5000000000", f"1{expected_sep}2500000000"]
    assert _cells(sent, "Period")[-1] == f"0{expected_sep}5000000000"
    assert _cells(sent, "DampRatio")[-2] == f"0{expected_sep}0500000000"


@pytest.mark.parametrize("windows, expected_sep", [(",", ","), (".", ".")])
def test_without_a_sample_value_the_windows_decimal_setting_decides(monkeypatch, windows, expected_sep):
    monkeypatch.setattr(etabs_model, "_windows_decimal", lambda: windows)
    model, sent = _tables()
    etabs_model._set_user_function(model, "ESPXX", [0.0, 0.02], [2.5, 2.5])
    assert _cells(sent, "Period")[1] == f"0{expected_sep}0200000000"
    assert "," not in "".join(_cells(sent, "Period")) or expected_sep == ","


def test_decimal_separator_falls_back_to_the_python_locale_then_a_dot(monkeypatch):
    monkeypatch.setattr(etabs_model, "_windows_decimal", lambda: None)
    monkeypatch.setattr(etabs_model.locale, "localeconv", lambda: {"decimal_point": ","})
    assert etabs_model.decimal_separator() == ","
    monkeypatch.setattr(etabs_model.locale, "localeconv", lambda: {"decimal_point": ""})
    assert etabs_model.decimal_separator() == "."


def test_ambiguous_thousand_groups_are_not_taken_as_decimals():
    assert etabs_model.decimal_separator(["1,000", "2,500"], windows=lambda: ".") == "."
    assert etabs_model.decimal_separator(["1,000", "0,25"], windows=lambda: ".") == ","
    assert etabs_model.decimal_separator(["hola", None, ""], windows=lambda: ",") == ","


def test_mass_source_uses_the_same_separator(monkeypatch):
    monkeypatch.setattr(etabs_model, "_windows_decimal", lambda: ".")
    fields = ("Name", "IsDefault", "IncLateral", "IncVertical", "LumpMass", "SourceSelf", "SourceAdded",
              "SourceLoads", "MoveMass", "LoadPattern", "Multiplier", "GUID")
    sent = {}

    class Tables:
        def GetTableForEditingArray(self, key, group):
            return [1, fields, 0, (), 0]

        def SetTableForEditingArray(self, key, version, flds, count, data):
            sent["data"] = list(data)
            return [0]

        def ApplyEditedTables(self, log):
            return [0, 0, 0, 0, "", 0]

    etabs_model.add_mass_source(type("M", (), {"DatabaseTables": Tables()})(), 0.25)
    assert "0.250000" in sent["data"] and "0,250000" not in sent["data"]


# ---------- 9. the ETABS spectrum is the engine's spectrum, point by point ----------

SEISMIC = {"z": 0.35, "u": 1.0, "s": 1.15, "tp": 0.6, "tl": 2.0, "r": 6.0}


def _created_spectrum(monkeypatch, tmp_path, seismic):
    from test_etabs_model import PROPOSAL, Api  # same recording stand-in as the model tests

    monkeypatch.setattr(etabs_model, "_windows_decimal", lambda: ".")
    path = tmp_path / "p.json"
    path.write_text(_json.dumps(PROPOSAL), encoding="utf-8")
    log = []
    monkeypatch.setattr(etabs_live, "connect", lambda: Api(log))
    srv.etabs_create_model(str(path), str(tmp_path / "m.EDB"), approved_by="Ing. Prueba", cip="12345",
                           seismic=seismic)
    sent = next(a for c, a in log if c == "DatabaseTables.SetTableForEditingArray")
    flds, n, rows = list(sent[2]), sent[3], list(sent[4])
    w = len(flds)
    return [(float(rows[i * w + flds.index("Period")]), float(rows[i * w + flds.index("Value")])) for i in range(n)]


def test_default_etabs_spectrum_has_no_short_period_branch_and_matches_the_engine(monkeypatch, tmp_path):
    points = _created_spectrum(monkeypatch, tmp_path, dict(SEISMIC))
    engine = core.spectrum(**SEISMIC, t_max=6.0, dt=0.02)  # engine default: plateau from T = 0
    assert len(points) == len(engine["points"]) > 100
    for (t, sa), p in zip(points, engine["points"]):
        assert t == pytest.approx(p["t"], abs=1e-9) and sa == pytest.approx(p["sa"], rel=1e-8, abs=1e-9)
    assert points[0][1] == pytest.approx(0.35 * 1.0 * 1.15 / 6.0 * 9.80665 * 2.5)  # C = 2.5 at T = 0


def test_the_short_period_branch_is_an_explicit_opt_in_and_still_matches_the_engine(monkeypatch, tmp_path):
    points = _created_spectrum(monkeypatch, tmp_path, {**SEISMIC, "short_period": True})
    engine = core.spectrum(**SEISMIC, t_max=6.0, dt=0.02, short_period=True)
    for (t, sa), p in zip(points, engine["points"]):
        assert sa == pytest.approx(p["sa"], rel=1e-8, abs=1e-9)
    assert points[0][1] == pytest.approx(0.35 * 1.15 / 6.0 * 9.80665 * 1.0)  # C = 1 at T = 0
