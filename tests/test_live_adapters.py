"""Live adapters (ETABS, AutoCAD) and the approval gate, exercised with fakes: no CSi or Autodesk
install needed. The adapters only translate units, signs and geometry; the engine still decides."""

import sqlite3
from pathlib import Path

import pytest

from placaia import acad_live, approvals, csicol, dxf, etabs, etabs_live
from placaia import mcp_server as srv

SOURCE = Path(__file__).resolve().parents[1] / "fixtures" / "p1a" / "source"
CDB = SOURCE / "P1A.CDB"
FIELDS = ("Story", "Pier", "OutputCase", "CaseType", "StepType", "Location", "P", "V2", "V3", "T", "M2", "M3")


class FakeTables:
    def __init__(self, rows):
        self.rows, self.combos = rows, None

    def SetLoadCasesSelectedForDisplay(self, names):
        return [(), 0]

    def SetLoadCombinationsSelectedForDisplay(self, names):
        self.combos = list(names)
        return [(), 0]

    def GetTableForDisplayArray(self, key, fields, group):
        flat = [c for r in self.rows if r[2] in self.combos for c in r]
        return [0, 1, FIELDS, len(flat) // len(FIELDS), tuple(flat), 0]


class FakeModel:
    def __init__(self, rows, locked=True, units=9):
        self.DatabaseTables = FakeTables(rows)
        self.locked, self.units = locked, units
        self.RespCombo = type("C", (), {"GetNameList": lambda _: [2, ("Comb1", "Comb2"), 0]})()

    def GetModelIsLocked(self):
        return self.locked

    def GetPresentUnits(self):
        return self.units


# Units 9 = N, mm. One tonf = 9806.65 N; one tonf·m = 9.80665e6 N·mm. Windows-locale decimal comma.
ROWS = [
    ("N1", "P1a", "Comb1", "Combination", "", "Bottom", "-980665,0", "9806,65", "0", "0", "0", "-19613300,0"),
    ("N1", "P1a", "Comb2", "Combination", "Max", "Bottom", "-490332,5", "0", "0", "0", "9806650,0", "0"),
    ("N1", "P1a", "Comb2", "Combination", "Min", "Bottom", "-1961330,0", "0", "0", "0", "0", "0"),
    ("N1", "P2", "Comb1", "Combination", "", "Bottom", "1,0", "0", "0", "0", "0", "0"),
]


def test_reads_pier_forces_in_tonf_with_max_min_steps_and_pier_filter(tmp_path):
    model = FakeModel(ROWS)
    rows = etabs_live.read_pier_forces(model, combos=["Comb1", "Comb2"], piers=["P1a"])
    assert [r["combo"] for r in rows] == ["Comb1", "Comb2 Max", "Comb2 Min"]
    first = rows[0]
    assert first["p"] == pytest.approx(-100.0) and first["v2"] == pytest.approx(1.0)
    assert first["m3"] == pytest.approx(-2.0) and rows[1]["m2"] == pytest.approx(1.0)
    assert model.DatabaseTables.combos == ["Comb1", "Comb2"]

    # The snapshot reads back through the same parser as the table the engineer exports by hand.
    back = etabs.read_pier_forces(etabs_live.write_csv(rows, tmp_path / "f.csv"), pier="P1a")
    assert back == rows


def test_refuses_unanalysed_models_unknown_combos_and_an_empty_choice():
    with pytest.raises(RuntimeError, match="análisis"):
        etabs_live.read_pier_forces(FakeModel(ROWS, locked=False), combos=["Comb1"])
    with pytest.raises(ValueError, match="inexistentes"):
        etabs_live.read_pier_forces(FakeModel(ROWS), combos=["COMB9"])
    with pytest.raises(ValueError, match="ingeniero"):
        etabs_live.read_pier_forces(FakeModel(ROWS), combos=[])


@pytest.mark.parametrize("text, value", [("-50390,2", -50390.2), ("1.234,5", 1234.5), ("1,234.5", 1234.5), ("7", 7.0)])
def test_parses_locale_numbers(text, value):
    assert etabs_live._num(text) == pytest.approx(value)


def test_units_table_is_consistent():
    assert etabs_live.UNITS[12] == (etabs_live.TONF, 1000.0)  # Ton_m_C
    assert etabs_live.UNITS[14] == (9.80665, 10.0)  # kgf_cm_C


SCHEMA = """CREATE TABLE approvals (id INTEGER PRIMARY KEY, created_at TEXT, engine_version TEXT, pier TEXT,
sign TEXT, passes INTEGER, max_demand_capacity REAL, failures INTEGER, combinations INTEGER, steel_area REAL,
engineer TEXT, cip TEXT, notes TEXT, cdb_name TEXT, cdb_sha256 TEXT, etabs_name TEXT, etabs_sha256 TEXT,
hm REAL, delta_u REAL)"""


def _db(folder: Path, passes=1, sha=None, engineer="Ing. Prueba") -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    db = folder / "placaia.sqlite"
    with sqlite3.connect(db) as c:
        c.execute(SCHEMA)
        c.execute(
            "INSERT INTO approvals VALUES (1, '2026-11-28T00:00:00Z', '0.1.0', 'P1a', 'inverted', ?, 0.9, 0, 90,"
            " 351.9, ?, '12345', '', 'P1A.CDB', ?, 'f.xlsx', 'x', 21.0, 5.0)",
            (passes, engineer, sha or approvals.sha256_file(CDB)),
        )
    return db


def test_approval_gate_accepts_only_a_signed_passing_approval_of_the_same_cdb(tmp_path):
    good = _db(tmp_path / "ok")
    assert approvals.require(1, CDB, good)["engineer"] == "Ing. Prueba"
    with pytest.raises(PermissionError, match="no existe"):
        approvals.require(7, CDB, good)
    cases = (({"passes": 0}, "no cumple"), ({"sha": "0" * 64}, "cambió"), ({"engineer": " "}, "ingeniero"))
    for i, (kwargs, msg) in enumerate(cases):
        with pytest.raises(PermissionError, match=msg):
            approvals.require(1, CDB, _db(tmp_path / str(i), **kwargs))


def test_autocad_tool_refuses_without_an_approval_record(tmp_path, monkeypatch):
    monkeypatch.setenv("PLACAIA_DB", str(tmp_path / "missing.sqlite"))
    monkeypatch.setattr(acad_live, "connect", lambda: pytest.fail("AutoCAD must not be touched"))
    with pytest.raises(PermissionError, match="aprueba"):
        srv.autocad_draw_detail(str(CDB), "P1A", approval_id=1)


def test_plan_scales_and_moves_the_engine_detail():
    wall = csicol.read_cdb(CDB)
    ops = acad_live.plan(dxf.build_section(wall, "P1A"), origin=(100.0, 50.0), scale=0.01)
    kinds = [o["op"] for o in ops]
    assert kinds.count("circle") == len(wall.bars) == kinds.count("fill_circle")
    assert kinds.count("polyline") == 1 and kinds.count("dim") >= 2 and "text" in kinds
    assert all(o["layer"].startswith("PLACAIA-") for o in ops)
    outline = next(o for o in ops if o["op"] == "polyline")
    xs = [p[0] for p in outline["points"]]
    span = max(y for _, y in wall.polygon) - min(y for _, y in wall.polygon)  # wall length, cm
    assert min(xs) == pytest.approx(100.0 + 0.01 * min(y for _, y in wall.polygon))
    assert max(xs) - min(xs) == pytest.approx(span * 0.01)


class FakeDisplModel:
    """Pier with two top joints at z = 36000 mm, base at -1250 mm, axis 90° (length along global Y)."""

    def __init__(self):
        coords = {"a": (0, 0, -1250.0), "b": (0, 650, 36000.0), "c": (0, 1300, 36000.0)}
        self.AreaObj = type("A", (), {
            "GetNameList": lambda _: [1, ("W1",), 0], "GetPier": lambda _, a: ["P1", 0],
            "GetLabelFromName": lambda _, a: ["W1", "N12", 0], "GetPoints": lambda _, a: [3, ("a", "b", "c"), 0]})()
        self.PointObj = type("P", (), {"GetCoordCartesian": lambda _, q: [*coords[q], 0]})()
        self.Story = type("S", (), {"GetStories_2": lambda _: [-1250.0, 2, ("N11", "N12"), (33250.0, 36000.0), 0]})()
        sel = type("Set", (), {"DeselectAllCasesAndCombosForOutput": lambda _: 0,
                               "SetCaseSelectedForOutput": lambda _, n: 1, "SetComboSelectedForOutput": lambda _, n: 0})()
        disp = {"b": (2.0, 30.0), "c": (5.0, -45.0)}  # mm: U1 (X), U2 (Y)
        self.Results = type("R", (), {"Setup": sel, "JointDispl": lambda _, q, k: [
            1, (q,), (q,), ("SDX",), ("Max",), (0.0,), (disp[q][0],), (disp[q][1],), (0,), (0,), (0,), (0,), 0]})()
        self.DatabaseTables = type("D", (), {"GetTableForDisplayArray": lambda _, *a: [
            0, 1, ("Story", "Pier", "AxisAngle"), 1, ("N12", "P1", "90"), 0]})()

    def GetModelIsLocked(self):
        return True

    def GetPresentUnits(self):
        return 9


def test_wall_height_and_elastic_top_displacement_along_the_wall_length():
    r = etabs_live.wall_height_and_top_displacement(FakeDisplModel(), "P1", "SDX")
    assert r["hm_m"] == pytest.approx(37.25)
    assert r["top_elastic_displacement_cm"] == pytest.approx(4.5)  # |U2| of joint c, local 2 = +Y
    assert r["at"]["joint"] == "c" and "ingeniero" in r["note"]


def test_story_levels_are_measured_from_the_wall_base():
    r = etabs_live.wall_height_and_top_displacement(FakeDisplModel(), "P1", "SDX")
    assert r["stories_m"] == {"N12": [34.5, 37.25]}  # bottom = top of N11 (33.25 m) - base (-1.25 m)
