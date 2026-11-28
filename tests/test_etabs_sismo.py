"""Seismic response read from a fake ETABS (diaphragm displacements, drifts, modal periods, missing tables): units,
tolerance to column names, the engine's drift check and the `sismo` block of `modelo_etabs.json`. Read-only."""

import json

import pytest

from placaia import cli, core, etabs_context, etabs_sismo
from test_etabs_context import make

DISP_FIELDS = ("Story", "Diaphragm", "OutputCase", "CaseType", "StepType", "StepNumber", "UX", "UY", "RZ", "X", "Y")
DRIFT_FIELDS = ("Story", "OutputCase", "CaseType", "StepType", "StepNumber", "Direction", "Drift", "Label", "X", "Y", "Z")
PERIOD_FIELDS = ("Case", "Mode", "Period", "Frequency", "CircFreq", "Eigenvalue")


def table(fields, rows):
    data = tuple(str(v) for r in rows for v in r)
    return [1, tuple(fields), tuple(fields), len(rows), data, 0]


class Tables:
    """DatabaseTables of a model analysed with SDX, SDY (spectra), a combination SDX1 and a Modal case. Records the
    selection it was given so the tests can tell which cases each read asked for. Lengths are in mm (units 9)."""

    def __init__(self, upper_case=False, missing=()):
        self.cases, self.combos, self.reads = [], [], []
        self.upper, self.missing = upper_case, set(missing)

    def SetLoadCasesSelectedForDisplay(self, names):
        self.cases = list(names)
        return 0

    def SetLoadCombinationsSelectedForDisplay(self, names):
        self.combos = list(names)
        return 0

    def _t(self, fields, rows):
        return table([f.upper() for f in fields] if self.upper else fields, rows)

    def GetTableForDisplayArray(self, key, fields, group):
        self.reads.append((key, tuple(self.cases), tuple(self.combos)))
        if key in self.missing:
            return [1, (), (), 0, (), 1]
        if key == etabs_sismo.DISPLACEMENTS:
            rows = []
            for case in self.cases:
                if case == "Modal":
                    rows += [("N1", "D1", "Modal", "Modal", "Mode", m, 0.1 * m, 0.0, 0.001 * m, 2500, 2000) for m in (1, 2)]
                    rows += [("N2", "D1", "Modal", "Modal", "Mode", m, 0.3 * m, 0.0, 0.002 * m, 2500, 2000) for m in (1, 2)]
                    continue
                k = 1.0 if case == "SDX" else 0.4
                rows += [("N1", "D1", case, "LinRespSpec", "Max", "", 10 * k, 2 * k, 0.0005 * k, 2500, 2000),
                         ("N1", "D1", case, "LinRespSpec", "Min", "", -10 * k, -2 * k, -0.0005 * k, 2500, 2000),
                         ("N2", "D1", case, "LinRespSpec", "Max", "", 25 * k, 4 * k, 0.0012 * k, 2510, 2010),
                         ("N2", "D2", case, "LinRespSpec", "Max", "", 99, 99, 0, 0, 0)]
            for case in self.combos:
                rows += [("N1", "D1", case, "Combination", "Max", "", 11, 1, 0.0006, 2500, 2000),
                         ("N2", "D1", case, "Combination", "Max", "", 26, 3, 0.0013, 2510, 2010)]
            return self._t(DISP_FIELDS, rows)
        if key == etabs_sismo.DRIFTS:
            rows = []
            for case in [*self.cases, *self.combos]:
                rows += [("N1", case, "LinRespSpec", "Max", "", "X", "0,000900", "11", 0, 0, 0),
                         ("N1", case, "LinRespSpec", "Max", "", "X", "0,000700", "12", 0, 0, 0),
                         ("N1", case, "LinRespSpec", "Max", "", "Y", 0.0002, "11", 0, 0, 0),
                         ("N2", case, "LinRespSpec", "Max", "", "X", 0.00104, "11", 0, 0, 0),
                         ("N2", case, "LinRespSpec", "Max", "", "Y", 0.0003, "11", 0, 0, 0)]
            return self._t(DRIFT_FIELDS, rows)
        if key == etabs_sismo.PERIODS:
            return self._t(PERIOD_FIELDS, [("Modal", m, 0.5 / m, 2 * m, 12.6 * m, 1.0) for m in (1, 2, 3)])
        return [1, (), (), 0, (), 1]


class Cases:
    kinds = {"Dead": 1, "SDX": 4, "SDY": 4, "Modal": 3}

    def GetNameList(self):
        return [len(self.kinds), tuple(self.kinds), 0]

    def GetTypeOAPI(self, name):
        return [self.kinds[name], 0, 0]


class Combos:
    def GetNameList(self):
        return [3, ("1.4D+1.7L", "SDX1", "Env"), 0]


def analysed(**kw):
    m = make()
    m.stories = [0.0, 2, ("N1", "N2"), (3000.0, 6000.0), (3000.0, 3000.0), 0]
    m.DatabaseTables, m.LoadCases, m.RespCombo = Tables(**kw), Cases(), Combos()
    m.GetModelIsLocked = lambda: True
    return m


def sismo_of(model, **kw):
    doc = etabs_context.read(model)
    etabs_context.read_sismo(model, doc, **kw)
    return doc


def test_spectrum_cases_and_the_combination_give_story_displacements_in_metres_and_radians():
    doc = sismo_of(analysed())
    s = doc["sismo"]
    assert s["format"] == "placaia-sismo/1" and s["units"] == {"length": "m", "angle": "rad"}
    assert [c["name"] for c in s["cases"]] == ["SDX", "SDY", "SDX1"]
    assert [c["kind"] for c in s["cases"]] == ["spectrum", "spectrum", "combo"]
    sdx = s["cases"][0]
    assert [r["story"] for r in sdx["stories"]] == ["N1", "N2"]  # one diaphragm per story, bottom-up
    n2 = sdx["stories"][1]
    assert (n2["ux"], n2["uy"], n2["rz"]) == (0.025, 0.004, 0.0012)  # mm -> m, radians kept
    assert (n2["x"], n2["y"], n2["diaphragm"]) == (2.51, 2.01, "D1")  # the center of mass
    assert s["cases"][1]["stories"][1]["ux"] == pytest.approx(0.01)  # the Max row, not the Min one


def test_only_the_max_step_is_kept_for_spectra_and_a_second_diaphragm_is_warned():
    doc = sismo_of(analysed())
    assert all(r["ux"] >= 0 for c in doc["sismo"]["cases"] for r in c["stories"])
    assert any("varios diafragmas" in w for w in doc["warnings"])


def test_modal_shapes_come_with_their_periods_up_to_six_modes():
    s = sismo_of(analysed())["sismo"]
    assert [m["mode"] for m in s["modes"]] == [1, 2]  # the fake solves two modes
    assert [m["period"] for m in s["modes"]] == [0.5, 0.25]
    m1 = s["modes"][0]
    assert m1["case"] == "Modal" and m1["id"] == "mode:1"
    assert [(r["story"], r["ux"]) for r in m1["stories"]] == [("N1", 0.0001), ("N2", 0.0003)]
    assert len(sismo_of(analysed())["sismo"]["modes"]) <= etabs_sismo.MAX_MODES


def test_the_cases_asked_from_ETABS_are_the_spectra_and_the_sdx_combinations_only():
    model = analysed()
    sismo_of(model)
    reads = model.DatabaseTables.reads
    first = next(r for r in reads if r[0] == etabs_sismo.DISPLACEMENTS)
    assert first[1] == ("SDX", "SDY") and first[2] == ("SDX1",)  # not Dead, not the other combinations
    modal = [r for r in reads if r[0] == etabs_sismo.DISPLACEMENTS][-1]
    assert modal[1] == ("Modal",)


def test_the_engineers_own_case_list_replaces_the_default_one():
    doc = sismo_of(analysed(), cases=["SDY", "Nada"])
    assert [c["name"] for c in doc["sismo"]["cases"]] == ["SDY"]
    assert any("Nada" in w for w in doc["warnings"])


def test_column_names_are_read_whatever_their_case():
    lower = sismo_of(analysed())["sismo"]
    upper = sismo_of(analysed(upper_case=True))["sismo"]  # FX vs Fx happened before: UX, STORY, OUTPUTCASE...
    assert lower["cases"] == upper["cases"] and lower["modes"] == upper["modes"] and lower["drifts"] == upper["drifts"]


def test_step_number_may_be_called_step_num():
    model = analysed()
    original = model.DatabaseTables.GetTableForDisplayArray

    def renamed(key, fields, group):
        r = original(key, fields, group)
        if key == etabs_sismo.DISPLACEMENTS:
            r[2] = tuple("StepNum" if f == "StepNumber" else f for f in r[2])
        return r

    model.DatabaseTables.GetTableForDisplayArray = renamed
    assert [m["mode"] for m in sismo_of(model)["sismo"]["modes"]] == [1, 2]


def test_drifts_keep_the_largest_value_per_story_case_and_direction():
    s = sismo_of(analysed())["sismo"]
    sdx = {(d["story"], d["direction"]): d["elastic"] for d in s["drifts"] if d["case"] == "SDX"}
    assert sdx == {("N1", "X"): 0.0009, ("N1", "Y"): 0.0002, ("N2", "X"): 0.00104, ("N2", "Y"): 0.0003}  # decimal comma read
    assert s["derivas"] is None
    assert any("sin factor de deriva" in w for w in s["warnings"])


def test_the_engine_decides_the_drift_check_and_python_stores_its_answer():
    s = sismo_of(analysed(), drift_factor=6.8)["sismo"]
    d = s["derivas"]
    assert d["parametros"] == {"factor": 6.8, "material": "concreto_armado", "limite": 0.007}
    row = next(r for r in d["filas"] if (r["case"], r["story"], r["direction"]) == ("SDX", "N2", "X"))
    engine = core.drift_check(0.00104, 6.8, "concreto_armado")
    assert {k: row[k] for k in ("elastic", "inelastic", "limit", "ratio", "ok")} == {k: engine[k] for k in ("elastic", "inelastic", "limit", "ratio", "ok")}
    assert row["inelastic"] == pytest.approx(0.007072) and row["ok"] is False  # 6.8 * 0.00104 > 0.007
    assert next(r for r in d["filas"] if (r["case"], r["story"], r["direction"]) == ("SDX", "N1", "X"))["ok"] is True
    assert [a["code"] for a in d["articulos"]] == ["E030_2018.31", "E030_2018.32"]
    assert all(a["verified"] is False for a in d["articulos"])


def test_a_missing_table_is_a_warning_and_the_rest_is_kept():
    doc = sismo_of(analysed(missing=[etabs_sismo.DRIFTS, etabs_sismo.PERIODS]), drift_factor=6.8)
    s = doc["sismo"]
    assert s["drifts"] == [] and s["derivas"] is None
    assert [c["name"] for c in s["cases"]] == ["SDX", "SDY", "SDX1"]
    assert [m["period"] for m in s["modes"]] == [None, None]
    text = " | ".join(doc["warnings"])
    assert "Story Drifts" in text and "Modal Periods And Frequencies" in text


def test_a_model_without_results_has_no_sismo_and_says_so():
    model = analysed()
    model.GetModelIsLocked = lambda: False
    doc = sismo_of(model)
    assert "sismo" not in doc and any("no tiene resultados" in w for w in doc["warnings"])


def test_a_com_failure_only_adds_a_warning_and_keeps_the_geometry():
    model = analysed()
    model.LoadCases = None  # no case API at all
    doc = sismo_of(model)
    assert doc["columns"] and any("casos de carga" in w for w in doc["warnings"])


def test_write_for_saves_the_sismo_block_and_the_model_is_only_read(tmp_path):
    info = etabs_context.write_for(analysed(), tmp_path, drift_factor=6.8)  # no setter on the fake except the selections
    saved = json.loads((tmp_path / "modelo_etabs.json").read_text(encoding="utf-8"))
    assert saved["sismo"]["derivas"]["parametros"]["factor"] == 6.8
    assert info["sismo"] == {"cases": ["SDX", "SDY", "SDX1"], "modes": 2, "drift_checked": 12, "drift_factor": 6.8}
    assert etabs_context.load(tmp_path)["sismo"]["cases"][0]["name"] == "SDX"


def test_without_sismo_the_file_has_none(tmp_path):
    info = etabs_context.write_for(analysed(), tmp_path, sismo=False)
    assert info["sismo"] is None and "sismo" not in json.loads((tmp_path / "modelo_etabs.json").read_text(encoding="utf-8"))


def test_the_drift_factor_falls_back_to_the_one_of_the_design_in_the_folder(tmp_path):
    assert etabs_sismo.factor_from(tmp_path) is None
    (tmp_path / "P1").mkdir()
    (tmp_path / "P1" / "resultado_design.json").write_text(json.dumps({"r": 8, "drift_factor": 6.8}), encoding="utf-8")
    assert etabs_sismo.factor_from(tmp_path) == 6.8
    info = etabs_context.write_for(analysed(), tmp_path)
    assert info["sismo"]["drift_factor"] == 6.8
    # backfill: once saved, a later run without design results still finds the factor in the previous document
    other = tmp_path.parent / (tmp_path.name + "_b")
    other.mkdir()
    (other / "modelo_etabs.json").write_text((tmp_path / "modelo_etabs.json").read_text(encoding="utf-8"), encoding="utf-8")
    assert etabs_sismo.factor_from(other) == 6.8


def test_the_cli_reads_the_sismo_by_default_and_skips_it_with_sin_sismo(tmp_path, monkeypatch, capsys):
    from placaia import etabs_live

    monkeypatch.setattr(etabs_live, "connect", lambda: analysed())
    assert cli.main(["context", "--out", str(tmp_path / "a"), "--drift-factor", "6.8", "--json"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["sismo"]["drift_factor"] == 6.8 and "sismo" in json.loads((tmp_path / "a" / "modelo_etabs.json").read_text(encoding="utf-8"))
    assert cli.main(["context", "--out", str(tmp_path / "b"), "--sin-sismo", "--json"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["sismo"] is None
    assert "sismo" not in json.loads((tmp_path / "b" / "modelo_etabs.json").read_text(encoding="utf-8"))


def test_the_design_result_keeps_r_and_the_drift_factor_for_the_backfill():
    import inspect

    from placaia import mcp_server

    assert '"r": r, "drift_factor": drift_factor' in inspect.getsource(mcp_server._design_pier)
