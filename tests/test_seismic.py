"""E.030 seismic data checks read from ETABS (art. 29.4 minimum dynamic shear), with a fake COM model.
The ratio and the scale factor come from the engine; the warnings are data checks on the model."""

import pytest

from placaia import core, etabs_live, runs
from placaia import mcp_server as srv

USER_LOADS = "Load Pattern Definitions - Auto Seismic - User Loads"
LOADS_FIELDS = ("Name", "Story", "Diaphragm", "Fx", "Fy", "Mz")  # as ETABS 23 names them
REACTION_FIELDS = ("OutputCase", "CaseType", "StepType", "FX", "FY", "FZ", "MX", "MY", "MZ")

# kN, Windows decimal commas. SISMOX: pure X, 2287 kN. SISMOY: 2300 kN in Y plus 1081 kN in X (47 %).
LOAD_ROWS = [
    ("SISMOX", "N2", "D1", "1000,50", "0", "0"),
    ("SISMOX", "N1", "D1", "1.286,50", "0", "0"),
    ("SISMOY", "N2", "D1", "500,00", "1000,00", "0"),
    ("SISMOY", "N1", "D1", "581,00", "1300,00", "0"),
]
REACTION_ROWS = [
    ("SISMOX", "LinStatic", "", "-2287,00", "0", "0", "0", "0", "0"),
    ("SISMOY", "LinStatic", "", "-1081,00", "-2100,00", "0", "0", "0", "0"),  # 8.7 % short of 2300
    ("SX", "LinRespSpec", "Max", "2197,00", "10,00", "0", "0", "0", "0"),
    ("SX", "LinRespSpec", "Min", "-2197,00", "-10,00", "0", "0", "0", "0"),
    ("SY", "LinRespSpec", "Max", "40,00", "1500,00", "0", "0", "0", "0"),
    ("SY", "LinRespSpec", "Min", "-40,00", "-1500,00", "0", "0", "0", "0"),
    ("SISMOZ", "LinStatic", "", "-1000,00", "0", "0", "0", "0", "0"),
    ("SZ", "LinRespSpec", "Max", "700,00", "0", "0", "0", "0", "0"),
]


class FakeTables:
    def __init__(self, loads, reactions):
        self.loads, self.reactions, self.cases = loads, reactions, []

    def SetLoadCasesSelectedForDisplay(self, names):
        self.cases = list(names)
        return [(), 0]

    def SetLoadCombinationsSelectedForDisplay(self, names):
        return [(), 0]

    def GetTableForDisplayArray(self, key, fields, group):
        if key == USER_LOADS and self.loads is not None:
            flat = [c for r in self.loads for c in r]
            return [0, 1, LOADS_FIELDS, len(self.loads), tuple(flat), 0]
        if key == "Base Reactions":
            rows = [r for r in self.reactions if r[0] in self.cases]
            return [0, 1, REACTION_FIELDS, len(rows), tuple(c for r in rows for c in r), 0]
        return [0, 1, (), 0, (), 1]  # table not available


class FakeModel:
    def __init__(self, loads=LOAD_ROWS, reactions=REACTION_ROWS, locked=True, units=6):
        self.DatabaseTables = FakeTables(loads, reactions)
        self.locked, self.units = locked, units
        names = ("SISMOX", "SISMOY", "SISMOZ", "SX", "SY", "SZ")
        self.LoadCases = type("L", (), {"GetNameList": lambda _, *a: [len(names), names, 0]})()

    def GetModelIsLocked(self):
        return self.locked

    def GetPresentUnits(self):
        return self.units


@pytest.fixture
def fake(monkeypatch):
    model = FakeModel()
    monkeypatch.setattr(etabs_live, "connect", lambda: model)
    return model


def _dir(res, name):
    return next(d for d in res["directions"] if d["direction"] == name)


def test_reads_applied_loads_and_reactions_in_kn_with_locale_commas():
    model = FakeModel()
    applied = etabs_live.read_auto_seismic_loads(model, ["SISMOX", "SISMOY", "SISMOZ"])
    assert applied["SISMOX"] == pytest.approx({"fx": 2287.0, "fy": 0.0})
    assert applied["SISMOY"] == pytest.approx({"fx": 1081.0, "fy": 2300.0})
    assert "SISMOZ" not in applied  # not a User Loads pattern
    react = etabs_live.read_base_reactions(model, ["SISMOX", "SX"], dynamic=["SX"])
    assert react["SISMOX"] == pytest.approx({"fx": -2287.0, "fy": 0.0})
    assert react["SX"] == pytest.approx({"fx": 2197.0, "fy": 10.0})  # StepType Max, not Min
    assert model.DatabaseTables.cases == ["SISMOX", "SX"]


def test_force_units_are_converted_to_kn():
    model = FakeModel(units=12)  # Ton_m: 1 tonf = 9.80665 kN
    react = etabs_live.read_base_reactions(model, ["SISMOX"], dynamic=[])
    assert react["SISMOX"]["fx"] == pytest.approx(-2287.0 * 9.80665)


def test_no_user_loads_table_means_no_applied_loads():
    assert etabs_live.read_auto_seismic_loads(FakeModel(loads=None), ["SISMOX"]) == {}


def test_refuses_unanalysed_models_and_unknown_cases():
    with pytest.raises(RuntimeError, match="análisis"):
        etabs_live.read_base_reactions(FakeModel(locked=False), ["SX"], dynamic=["SX"])
    with pytest.raises(ValueError, match="inexistentes"):
        etabs_live.read_base_reactions(FakeModel(), ["NOPE"], dynamic=[])


def test_irregular_building_uses_the_engine_ratio_per_direction(fake):
    res = srv.etabs_check_seismic(["SISMOX", "SISMOY"], ["SX", "SY"], regular=False)
    x, y = _dir(res, "X"), _dir(res, "Y")
    assert (x["static_case"], x["dynamic_case"]) == ("SISMOX", "SX")
    assert (y["static_case"], y["dynamic_case"]) == ("SISMOY", "SY")
    assert x["v_static_kn"] == pytest.approx(2287.0) and x["v_dynamic_kn"] == pytest.approx(2197.0)
    assert x["v_static_tonf"] == pytest.approx(2287.0 / 9.80665)
    assert x["applied_source"] == "user_loads"
    engine = core.dynamic_shear_check(2287.0, 2197.0, False)
    assert x["min_dynamic_shear"] == {k: v for k, v in engine.items() if k != "articles"}
    assert x["min_dynamic_shear"]["ratio"] == pytest.approx(0.9606, abs=1e-4)
    assert x["min_dynamic_shear"]["ok"] and x["min_dynamic_shear"]["scale_factor"] == 1.0
    assert y["v_static_kn"] == pytest.approx(2300.0)
    assert y["min_dynamic_shear"]["required_ratio"] == 0.90 and not y["min_dynamic_shear"]["ok"]
    assert y["min_dynamic_shear"]["scale_factor"] == pytest.approx(0.9 * 2300.0 / 1500.0)
    assert res["ok"] is False and res["regular"] is False


def test_regular_building_requires_eighty_percent(fake):
    res = srv.etabs_check_seismic(["SISMOX", "SISMOY"], ["SX", "SY"], regular=True)
    y = _dir(res, "Y")
    assert y["min_dynamic_shear"]["required_ratio"] == 0.80
    assert y["min_dynamic_shear"]["scale_factor"] == pytest.approx(0.8 * 2300.0 / 1500.0)
    assert y["min_dynamic_shear"]["scale_factor"] == pytest.approx(1.2267, abs=1e-4)
    assert _dir(res, "X")["min_dynamic_shear"]["ok"]


def test_warns_about_a_non_unidirectional_static_case_and_an_equilibrium_mismatch(fake):
    res = srv.etabs_check_seismic(["SISMOX", "SISMOY"], ["SX", "SY"], regular=False)
    assert _dir(res, "X")["warnings"] == []  # pure X; the reaction is negative but equal in magnitude
    kinds = {w["kind"]: w for w in _dir(res, "Y")["warnings"]}
    assert set(kinds) == {"not_unidirectional", "equilibrium_mismatch"}
    assert kinds["not_unidirectional"]["orthogonal_ratio"] == pytest.approx(1081.0 / 2300.0)  # 47 %
    mismatch = kinds["equilibrium_mismatch"]
    assert mismatch["axis"] == "fy" and mismatch["applied_kn"] == pytest.approx(2300.0)
    assert mismatch["reaction_kn"] == pytest.approx(2100.0)
    assert mismatch["error"] == pytest.approx(200.0 / 2300.0)
    assert all(w["case"] == "SISMOY" for w in _dir(res, "Y")["warnings"])
    assert {w["kind"] for w in res["warnings"]} == {"not_unidirectional", "equilibrium_mismatch"}


def test_orthogonal_component_within_five_percent_does_not_warn(fake, monkeypatch):
    rows = [("SISMOX", "N1", "D1", "1000,00", "49,00", "0")]  # 4.9 %
    monkeypatch.setattr(fake.DatabaseTables, "loads", rows)
    monkeypatch.setattr(fake.DatabaseTables, "reactions", [
        ("SISMOX", "LinStatic", "", "-1000,00", "-49,00", "0", "0", "0", "0"),
        ("SX", "LinRespSpec", "Max", "900,00", "0", "0", "0", "0", "0")])
    res = srv.etabs_check_seismic(["SISMOX"], ["SX"], regular=True)
    assert res["warnings"] == []


def test_pattern_without_user_loads_falls_back_to_base_reactions(fake):
    res = srv.etabs_check_seismic(["SISMOZ"], ["SZ"], regular=True)
    d = res["directions"][0]
    assert d["direction"] == "X" and d["applied_kn"] is None and d["applied_source"] == "base_reactions"
    assert d["v_static_kn"] == pytest.approx(1000.0) and d["v_dynamic_kn"] == pytest.approx(700.0)
    assert d["warnings"] == []  # no applied load to compare the reactions with
    assert d["min_dynamic_shear"]["scale_factor"] == pytest.approx(0.8 * 1000.0 / 700.0)


def test_cases_are_paired_and_validated(fake):
    with pytest.raises(ValueError, match="mismo número"):
        srv.etabs_check_seismic(["SISMOX", "SISMOY"], ["SX"], regular=True)
    with pytest.raises(ValueError, match="al menos"):
        srv.etabs_check_seismic([], [], regular=True)


def test_result_is_recorded_as_a_run_with_the_engine_article(fake):
    res = srv.etabs_check_seismic(["SISMOX"], ["SX"], regular=False)
    stored = runs.get(res["run_id"])
    assert stored["tool"] == "etabs_check_seismic" and stored["norm"] == "E030_2018"
    assert [a["code"] for a in stored["articles"]] == ["E030_2018.29.4"]
    assert all(not a["verified"] for a in stored["articles"])
    assert stored["inputs"]["regular"] is False and stored["inputs"]["static_cases"] == ["SISMOX"]


def test_engine_binding_matches_the_worked_example():
    c = core.dynamic_shear_check(2287.0, 2197.0, False)
    assert c["ratio"] == pytest.approx(0.9606, abs=1e-4) and c["ok"] and c["scale_factor"] == 1.0
    r = core.dynamic_shear_check(2287.0, 1500.0, True)
    assert r["scale_factor"] == pytest.approx(1.2197, abs=1e-4) and not r["ok"]
    assert all(not a["verified"] for a in c["articles"])
    assert core.articles("seismic") == c["articles"]
    with pytest.raises(ValueError):
        core.dynamic_shear_check(0.0, 1.0, True)
