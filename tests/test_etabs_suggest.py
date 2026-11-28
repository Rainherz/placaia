"""What `status` suggests from the open ETABS model (design combinations, seismic cases, piers), with a
fake COM model: no CSi install needed. Suggestions are read-only hints; the engineer confirms them."""

import json

import pytest

from placaia import cli, etabs_live, etabs_suggest

G_MM = 9806.65


class Fake:
    """A small ETABS model. Units 9 = N, mm. Outputs follow comtypes: [by-ref outputs..., return code]."""

    def __init__(self, *, combos, cases, patterns=None, functions=None, piers=None, file="C:\\obras\\edificio.EDB",
                 no_sf=False, broken=()):
        self.combos, self.cases, self.no_sf, self.broken = combos, cases, no_sf, set(broken)
        self.patterns = patterns or {"D": 1, "L": 3}
        self.functions = functions or {}
        self.piers = piers or {}
        self.file = file
        fk = self

        def combo_case_list(_, name):
            fk._guard("RespCombo.GetCaseList")
            items = fk.combos[name]["items"]
            kinds = tuple(1 if n in fk.combos else 0 for n, _ in items)  # eCNameType: 0 case, 1 combination
            out = [len(items), kinds, tuple(n for n, _ in items)]
            if not fk.no_sf:
                out.append(tuple(s for _, s in items))
            return [*out, 0]

        self.RespCombo = type("RC", (), {
            "GetNameList": lambda _: [len(fk.combos), tuple(fk.combos), 0],
            "GetTypeOAPI": lambda _, n: [fk.combos[n].get("type", 0), 0],
            "GetCaseList": combo_case_list,
        })()

        def case_type(_, name):
            fk._guard("LoadCases.GetTypeOAPI")
            return [fk.cases[name]["type"], 0, 0]

        def static_loads(_, name):
            loads = fk.cases[name]["loads"]
            return [len(loads), tuple("Load" for _ in loads), tuple(p for p, _ in loads), tuple(s for _, s in loads), 0]

        def rs_case(_, name):
            c = fk.cases[name]
            n = len(c["dirs"])
            return [n, tuple(c["dirs"]), tuple(c["func"] for _ in c["dirs"]), tuple(c["sf"] for _ in c["dirs"]),
                    tuple("Global" for _ in c["dirs"]), (0.0,) * n, "Modal", 0, 0, 0.05, 0]

        self.LoadCases = type("LC", (), {
            "GetNameList": lambda _: [len(fk.cases), tuple(fk.cases), 0],
            "GetTypeOAPI": case_type,
            "StaticLinear": type("SL", (), {"GetLoads": static_loads})(),
            "ResponseSpectrum": type("RS", (), {"GetCase": rs_case})(),
        })()
        self.LoadPatterns = type("LP", (), {"GetLoadType": lambda _, p: [fk.patterns[p], 0]})()

        def get_user(_, f):
            fk._guard("Func.FuncRS.GetUser")
            if f not in fk.functions:
                raise OSError("function is not a user function")
            ts, vs = zip(*fk.functions[f])
            return [len(ts), ts, vs, 0.05, 0]

        self.Func = type("F", (), {"FuncRS": type("FR", (), {"GetUser": get_user})()})()

        def table(_, key, fields, group):
            assert key == "Pier Section Properties"
            rows = [(s, p) for p, stories in fk.piers.items() for s in stories]
            return [0, 1, ("Story", "Pier"), len(rows), tuple(c for r in rows for c in r), 0]

        self.DatabaseTables = type("DT", (), {"GetTableForDisplayArray": table})()
        self.Story = type("S", (), {
            "GetStories_2": lambda _: [0.0, 4, ("N1", "N2", "N3", "N4"), (3000.0, 6000.0, 9000.0, 12000.0), 0],
            "GetNameList": lambda _: [4, ("N4", "N3", "N2", "N1"), 0]})()
        self.PierLabel = type("P", (), {"GetNameList": lambda _: [len(fk.piers), tuple(fk.piers), 0]})()

    def _guard(self, what):
        if what in self.broken:
            raise OSError(f"{what} failed")

    def GetModelFilename(self, full):
        return self.file

    def GetPresentUnits(self):
        return 9

    def GetVersion(self):
        return ["22.1", 0]

    def GetModelIsLocked(self):
        return True


def combo(*items, type=0):
    return {"type": type, "items": list(items)}


def model(**over):
    base = dict(
        patterns={"D": 1, "L": 3, "SXE": 5, "W": 6},
        cases={
            "D": {"type": 1, "loads": [("D", 1.0)]},
            "L": {"type": 1, "loads": [("L", 1.0)]},
            "W": {"type": 1, "loads": [("W", 1.0)]},
            "SXE": {"type": 1, "loads": [("SXE", 1.0)]},
            "Modal": {"type": 3},
            "SX": {"type": 4, "dirs": ["U1"], "func": "ESPEC", "sf": 1.81},
            "SY": {"type": 4, "dirs": ["U2"], "func": "ESPEC", "sf": 1.81},
        },
        combos={
            "Comb1": combo(("D", 1.4), ("L", 1.7)),
            "Serv": combo(("D", 1.0), ("L", 1.0)),
            "Comb2": combo(("D", 1.25), ("L", 1.25), ("SX", 1.0)),
            "Comb3": combo(("D", 0.9), ("SY", -1.0)),
            "Comb4": combo(("D", 1.25), ("W", 1.0)),
            "Comb5": combo(("D", 1.25), ("SXE", 1.0)),
            "ENVOLVENTE": combo(("Comb1", 1.0), ("Comb2", 1.0), type=1),
            "MaxSis": combo(("Comb2", 1.0), ("Comb3", 1.0)),
        },
        functions={"ESPEC": [(0.0, 0.1125), (0.4, 0.1125), (1.0, 0.045)]},
        piers={"P1": ["N1", "N2", "N3"], "P2": ["N2", "N3", "N4"]},
    )
    return Fake(**{**base, **over})


def by_name(s, key="combos"):
    return {c["name"]: c for c in s[key]}


def test_gravity_strength_and_seismic_combos_are_selected_with_a_reason():
    s = etabs_suggest.suggest(model())
    c = by_name(s)
    assert c["Comb1"]["selected"] and c["Comb1"]["kind"] == "gravity" and "1.7" in c["Comb1"]["reason"]
    assert c["Comb2"]["selected"] and c["Comb2"]["kind"] == "seismic" and "SX" in c["Comb2"]["reason"]
    assert c["Comb3"]["selected"] and "SY" in c["Comb3"]["reason"]
    assert all(c[n]["reason"] for n in c)  # every combo says why it is, or is not, selected
    assert [x["name"] for x in s["combos"]] == list(model().combos)  # model order


def test_a_static_quake_pattern_makes_the_combo_seismic():
    c = by_name(etabs_suggest.suggest(model()))
    assert c["Comb5"]["selected"] and c["Comb5"]["kind"] == "seismic" and "SXE" in c["Comb5"]["reason"]


def test_service_wind_and_envelope_combos_are_left_unselected():
    c = by_name(etabs_suggest.suggest(model()))
    assert not c["Serv"]["selected"] and c["Serv"]["kind"] == "service"
    assert not c["Comb4"]["selected"] and c["Comb4"]["kind"] == "other" and "viento" in c["Comb4"]["reason"]
    assert not c["ENVOLVENTE"]["selected"] and c["ENVOLVENTE"]["kind"] == "envelope"


def test_an_envelope_is_detected_by_its_type_or_by_its_name():
    m = model()
    m.combos["Max"] = combo(("Comb1", 1.0), ("Comb2", 1.0), type=1)
    m.combos["Comb ENV sis"] = combo(("D", 1.25), ("SX", 1.0))
    c = by_name(etabs_suggest.suggest(m))
    assert c["Max"]["kind"] == "envelope" and not c["Max"]["selected"]
    assert c["Comb ENV sis"]["kind"] == "envelope"
    assert c["Comb3"]["kind"] == "seismic"  # names that merely contain letters of "env" are not envelopes


def test_nested_combinations_are_expanded_to_find_the_seismic_case():
    c = by_name(etabs_suggest.suggest(model()))
    assert c["MaxSis"]["selected"] and c["MaxSis"]["kind"] == "seismic" and "SX" in c["MaxSis"]["reason"]


def test_without_readable_factors_gravity_combos_are_selected_but_flagged_to_confirm():
    c = by_name(etabs_suggest.suggest(model(no_sf=True)))
    assert c["Comb1"]["selected"] and "confirma" in c["Comb1"]["reason"]
    assert c["Serv"]["selected"]  # cannot tell service from strength without factors


def test_seismic_cases_are_the_response_spectrum_cases_with_direction_and_spectrum_plateau():
    s = etabs_suggest.suggest(model())
    cases = {c["name"]: c for c in s["seismic_cases"]}
    assert list(cases) == ["SX", "SY"]  # modal, static and quake patterns are not spectrum cases
    sx = cases["SX"]
    assert sx["direction"] == "X" and cases["SY"]["direction"] == "Y"
    sp = sx["spectrum"]
    assert sp["function"] == "ESPEC" and sp["peak"] == pytest.approx(0.1125) and sp["scale_factor"] == pytest.approx(1.81)
    # plateau Sa in g: peak * SF / (g in model length units: 9806.65 mm/s2)
    assert sp["plateau_g"] == pytest.approx(0.1125 * 1.81 / G_MM)


def test_a_spectrum_that_is_not_a_user_function_is_reported_without_a_plateau():
    s = etabs_suggest.suggest(model(functions={}))
    sp = s["seismic_cases"][0]["spectrum"]
    assert sp["function"] == "ESPEC" and sp["peak"] is None and sp["plateau_g"] is None


def test_piers_come_with_their_story_range_bottom_to_top():
    s = etabs_suggest.suggest(model())
    assert s["piers"] == [
        {"pier": "P1", "from_story": "N1", "to_story": "N3", "stories": 3},
        {"pier": "P2", "from_story": "N2", "to_story": "N4", "stories": 3},
    ]


def test_the_output_folder_suggested_is_next_to_the_model_file():
    s = etabs_suggest.suggest(model())
    assert s["out_dir"].replace("/", "\\") == "C:\\obras\\PlacaIA"
    assert etabs_suggest.suggest(model(file=""))["out_dir"] is None  # unsaved model


def test_a_failing_read_degrades_to_a_warning_and_keeps_the_rest():
    s = etabs_suggest.suggest(model(broken=["LoadCases.GetTypeOAPI"]))
    assert s["warnings"] and any("casos" in w for w in s["warnings"])
    assert [p["pier"] for p in s["piers"]] == ["P1", "P2"]
    assert s["combos"]  # combos still listed (kind unknown, not selected blindly)
    assert all(not c["selected"] for c in s["combos"])


def test_suggestion_failures_never_break_status():
    class Bare:
        def GetModelFilename(self, full):
            return "x.EDB"

        def GetVersion(self):
            return ["22.1", 0]

        def GetPresentUnits(self):
            return 9

        def GetModelIsLocked(self):
            return True

        PierLabel = type("P", (), {"GetNameList": lambda _: [1, ("P1",), 0]})()
        Story = type("S", (), {"GetNameList": lambda _: [1, ("N1",), 0]})()
        RespCombo = type("C", (), {"GetNameList": lambda _: [1, ("Comb1",), 0]})()

    st = etabs_live.status(Bare())
    assert st["piers"] == ["P1"] and st["combos"] == ["Comb1"]
    assert st["suggested"]["warnings"]  # nothing readable, but the summary is still returned


def test_status_json_carries_the_suggestions(capsys, monkeypatch):
    monkeypatch.setattr(etabs_live, "connect", lambda: model())
    assert cli.main(["status", "--json"]) == 0
    out = capsys.readouterr().out
    assert out.isascii()  # safe on any console code page
    doc = json.loads(out)
    assert doc["piers"] == ["P1", "P2"] and doc["combos"][0] == "Comb1"
    assert doc["suggested"]["combos"][0]["name"] == "Comb1" and doc["suggested"]["seismic_cases"][0]["name"] == "SX"


def test_etabs23_spectrum_comes_from_getloads_and_the_user_function_table():
    # ETABS 23 through comtypes: ResponseSpectrum.GetLoads (no GetCase) and the user function read
    # from its table with decimal commas, as the engineer's model returns them.
    from placaia import etabs_suggest

    class RS:
        def GetLoads(self, name):
            return [2, ("U1", "U2"), ("ESPXX", "ESPXX"), (1440.0, 430.0), ("Global", "Global"), (0.0, 0.0), 0]

    class Tables:
        def GetTableForDisplayArray(self, key, fields, group):
            assert key == etabs_suggest.USER_RS_TABLE
            f = ("Name", "Period", "Value", "DampRatio")
            return [1, f, f, 2, ("ESPXX", "0", "0,847", "0,05", "ESPXX", "0,2", "2,119", None), 0]

    model = type("M", (), {"LoadCases": type("LC", (), {"ResponseSpectrum": RS()})(),
                           "DatabaseTables": Tables(), "GetPresentUnits": lambda self: 9})()
    case = etabs_suggest._spectrum_case(model, "SX")
    assert case["direction"] == "X"
    assert case["spectrum"]["function"] == "ESPXX" and case["spectrum"]["peak"] == pytest.approx(2.119)
    assert case["spectrum"]["scale_factor"] == 1440.0
