"""Context geometry of the whole ETABS model (columns, beams, slabs, walls, stories), read-only, from a fake COM
model: units, section sizes, nominal fallbacks and the saved `modelo_etabs.json`."""

import json

import pytest

from placaia import etabs_context


class _Frames:
    def __init__(self, m):
        self.m = m

    def GetNameList(self):
        return [len(self.m.frames), tuple(self.m.frames), 0]

    def GetPoints(self, name):
        p1, p2, _ = self.m.frames[name]
        return [p1, p2, 0]

    def GetProperty(self, name):
        return [self.m.frames[name][2], "", 0]

    def GetLocalAxes(self, name):
        return [0.0, False, 0]


class _Areas:
    def __init__(self, m):
        self.m = m

    def GetNameList(self):
        return [len(self.m.areas), tuple(self.m.areas), 0]

    def GetPoints(self, name):
        pts = self.m.areas[name]["points"]
        return [len(pts), tuple(pts), 0]

    def GetProperty(self, name):
        return [self.m.areas[name]["prop"], 0]

    def GetPier(self, name):
        return [self.m.areas[name].get("pier", ""), 0]

    def GetLabelFromName(self, name):
        return [name, self.m.areas[name]["story"], 0]

    def GetOpening(self, name):
        return [self.m.areas[name].get("opening", False), 0]


class _Points:
    def __init__(self, m):
        self.m = m

    def GetCoordCartesian(self, name):
        return [*self.m.points[name], 0]


class _PropFrame:
    def __init__(self, m):
        self.m = m

    def GetRectangle(self, prop):
        if prop not in self.m.rects:
            return ["", "", 0.0, 0.0, 0, "", "", 1]
        t3, t2 = self.m.rects[prop]
        return ["", "C28", t3, t2, 0, "", "", 0]


class _PropArea:
    def __init__(self, m):
        self.m = m

    def GetWall(self, prop):
        return [1, 1, "C28", self.m.walls[prop], 0, "", "", 0] if prop in self.m.walls else [0, 0, "", 0.0, 0, "", "", 1]

    def GetSlab(self, prop):
        return [1, 1, "C28", self.m.slabs[prop], 0, "", "", 0] if prop in self.m.slabs else [0, 0, "", 0.0, 0, "", "", 1]

    def GetDeck(self, prop):
        return [0, 0, "", 0.0, 0, "", "", 1]


class _Story:
    def __init__(self, m):
        self.m = m

    def GetStories_2(self):
        return self.m.stories


class FakeEtabs:
    """The few ETABS API objects the context reader touches. Units 9 = N, mm (coordinates in mm)."""

    def __init__(self, units=9):
        self.units = units
        self.points = {}
        self.frames = {}  # name -> (p1, p2, prop)
        self.areas = {}  # name -> dict(points, prop, pier, story, opening)
        self.rects = {"C30x50": (500.0, 300.0), "V25x50": (500.0, 250.0)}  # prop -> (T3 depth, T2 width)
        self.walls = {"W25": 250.0}
        self.slabs = {"S20": 200.0}
        self.stories = [0.0, 2, ("N1", "N2"), (3000.0, 6000.0), (3000.0, 3000.0), (False, False), ("", ""), (False, False),
                        (0.0, 0.0), (0, 0), 0]
        self.Story, self.PointObj, self.FrameObj, self.AreaObj = _Story(self), _Points(self), _Frames(self), _Areas(self)
        self.PropFrame, self.PropArea = _PropFrame(self), _PropArea(self)

    def GetPresentUnits(self):
        return self.units

    def GetModelFilename(self, full):
        return "C:/m/edificio.EDB"


def make(units=9):
    m = FakeEtabs(units)
    m.points = {
        "a0": (0, 0, 0), "a1": (0, 0, 3000), "b0": (5000, 0, 0), "b1": (5000, 0, 3000), "d0": (0, 4000, 3000),
        "d1": (5000, 4000, 3000), "e0": (5000, 3000, 0), "e1": (5000, 3000, 3000), "f0": (0, 0, 0), "f1": (3000, 3000, 3000)}
    m.frames = {
        "C1": ("a0", "a1", "C30x50"),  # column 0.30 x 0.50
        "C2": ("b0", "b1", "CIRC1"),  # not a rectangle: nominal
        "B1": ("a1", "b1", "V25x50"),  # beam along x at z = 3 m
    }
    m.areas = {
        "F1": {"points": ["a1", "b1", "d1", "d0"], "prop": "S20", "story": "N1"},
        "OP1": {"points": ["a1", "b1", "d1", "d0"], "prop": "S20", "story": "N1", "opening": True},
        "W1": {"points": ["b0", "b1", "e1", "e0"], "prop": "W25", "story": "N1", "pier": "P1"},
        "W2": {"points": ["b0", "b1", "e1", "e0"], "prop": "WXX", "story": "N1", "pier": "None"},
        "RAMP": {"points": ["f0", "f1", "d1"], "prop": "S20", "story": "N1"},
    }
    return m


def test_reads_stories_columns_beams_slabs_and_walls_in_metres():
    doc = etabs_context.read(make())
    assert doc["format"] == "placaia-context/1" and doc["units"] == {"length": "m"}
    assert doc["model"].endswith("edificio.EDB")
    assert doc["stories"] == [{"name": "N1", "z_bottom": 0.0, "z_top": 3.0}, {"name": "N2", "z_bottom": 3.0, "z_top": 6.0}]
    c1 = next(c for c in doc["columns"] if c["name"] == "C1")
    assert (c1["x"], c1["y"], c1["z0"], c1["z1"]) == (0.0, 0.0, 0.0, 3.0)
    assert (c1["b"], c1["h"], c1["nominal"], c1["section"]) == (0.3, 0.5, False, "C30x50")
    beam = doc["beams"][0]
    assert beam["name"] == "B1" and beam["p1"] == [0.0, 0.0, 3.0] and beam["p2"] == [5.0, 0.0, 3.0]
    assert (beam["b"], beam["h"], beam["nominal"]) == (0.25, 0.5, False)
    slab = doc["slabs"][0]
    assert slab["story"] == "N1" and slab["z"] == 3.0 and slab["thickness"] == 0.2 and slab["nominal"] is False
    assert slab["polygon"] == [[0.0, 0.0], [5.0, 0.0], [5.0, 4.0], [0.0, 4.0]]
    w1 = next(w for w in doc["walls"] if w["name"] == "W1")
    assert (w1["pier"], w1["story"], w1["thickness"]) == ("P1", "N1", 0.25)
    assert sorted([w1["a"], w1["b"]]) == [[5.0, 0.0], [5.0, 3.0]] and (w1["z0"], w1["z1"]) == (0.0, 3.0)
    assert doc["bounds"]["min"][2] == 0.0 and doc["bounds"]["max"][2] == 3.0


def test_what_ETABS_cannot_give_gets_a_nominal_size_and_a_warning():
    doc = etabs_context.read(make())
    c2 = next(c for c in doc["columns"] if c["name"] == "C2")
    assert (c2["b"], c2["h"], c2["nominal"]) == (0.3, 0.3, True)
    w2 = next(w for w in doc["walls"] if w["name"] == "W2")
    assert w2["pier"] is None and w2["thickness"] == 0.2 and w2["nominal"] is True
    text = " | ".join(doc["warnings"])
    assert "1 columnas sin sección rectangular" in text and "1 muros sin espesor legible" in text


def test_openings_and_inclined_areas_are_not_drawn_and_the_latter_is_reported():
    doc = etabs_context.read(make())
    assert [s["name"] for s in doc["slabs"]] == ["F1"]  # OP1 is an opening
    assert all(w["name"] != "RAMP" for w in doc["walls"])
    assert any("RAMP" in w and "inclinadas" in w for w in doc["warnings"])


def test_units_come_from_the_present_units_of_the_model():
    m = make(units=6)  # kN, m: coordinates are already metres
    m.points = {k: (x / 1000, y / 1000, z / 1000) for k, (x, y, z) in m.points.items()}
    m.rects = {k: (t3 / 1000, t2 / 1000) for k, (t3, t2) in m.rects.items()}
    m.walls, m.slabs = {k: v / 1000 for k, v in m.walls.items()}, {k: v / 1000 for k, v in m.slabs.items()}
    m.stories = [0.0, 2, ("N1", "N2"), (3.0, 6.0), (3.0, 3.0), 0]
    doc = etabs_context.read(m)
    assert doc["stories"][1]["z_top"] == 6.0
    assert next(c for c in doc["columns"] if c["name"] == "C1")["h"] == 0.5
    assert doc["slabs"][0]["thickness"] == 0.2


def test_unknown_units_are_refused():
    with pytest.raises(ValueError, match="unidades"):
        etabs_context.read(make(units=99))


def test_an_empty_model_still_gives_a_document_with_a_warning():
    m = make()
    m.frames, m.areas = {}, {}
    doc = etabs_context.read(m)
    assert doc["columns"] == doc["beams"] == doc["slabs"] == doc["walls"] == []
    assert doc["bounds"] == {"min": [0.0, 0.0, 0.0], "max": [0.0, 0.0, 0.0]}
    assert any("no tiene columnas" in w for w in doc["warnings"])


def test_the_model_is_only_read_and_the_context_round_trips(tmp_path):
    # the fake has no setters (no Set*/Add* methods): any attempt to edit the model would raise AttributeError
    info = etabs_context.write_for(make(), tmp_path / "salida")
    path = tmp_path / "salida" / "modelo_etabs.json"
    assert info["path"] == str(path) and info["counts"]["columns"] == 2 and info["counts"]["slabs"] == 1
    assert json.loads(path.read_text(encoding="utf-8"))["format"] == "placaia-context/1"
    assert etabs_context.load(tmp_path / "salida")["stories"][0]["name"] == "N1"


def test_load_ignores_a_missing_or_foreign_file(tmp_path):
    assert etabs_context.load(tmp_path) is None
    (tmp_path / "modelo_etabs.json").write_text('{"format": "otro/1"}', encoding="utf-8")
    assert etabs_context.load(tmp_path) is None
    (tmp_path / "modelo_etabs.json").write_text("no json", encoding="utf-8")
    assert etabs_context.load(tmp_path) is None
