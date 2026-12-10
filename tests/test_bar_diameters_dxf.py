"""DXF detail: one layer and colour per bar diameter, and the length of every confinement core dimensioned."""

from __future__ import annotations

import ezdxf

from placaia import dxf
from placaia.model import Wall


def _wall() -> Wall:
    """30 x 300 cm wall: 1" bars at both ends, a 1/2" web bar, a core of 50 cm and one of 60 cm."""
    bars = [
        {"x": 6, "y": 6, "area": 5.1, "designation": '1"'}, {"x": 24, "y": 6, "area": 5.1, "designation": '1"'},
        {"x": 6, "y": 40, "area": 5.1, "designation": '1"'},
        {"x": 6, "y": 150, "area": 1.29, "designation": '1/2"'},
        {"x": 6, "y": 290, "area": 5.1, "designation": '1"'}, {"x": 24, "y": 260, "area": 1.99, "designation": '5/8"'},
    ]
    return Wall(rects=[{"x": 0, "y": 0, "w": 30, "h": 300}], bars=bars, material={"fc": 350, "fy": 4200},
                polygon=[(0, 0), (30, 0), (30, 300), (0, 300)],
                cores=[{"x": 0, "y": 0, "w": 30, "h": 50}, {"x": 0, "y": 240, "w": 30, "h": 60}])


def _doc(**kw):
    return dxf.build_section(_wall(), "P1", **kw)


def test_every_bar_diameter_goes_to_its_own_layer_and_colour():
    doc = _doc()
    msp = doc.modelspace()
    counts = {layer: len(msp.query(f'CIRCLE[layer=="{layer}"]')) for layer in ("ACERO_1", "ACERO_5-8", "ACERO_1-2")}
    assert counts == {"ACERO_1": 4, "ACERO_5-8": 1, "ACERO_1-2": 1}
    assert not msp.query('CIRCLE[layer=="ACERO"]')
    colours = [doc.layers.get(n).color for n in counts]
    assert len(set(colours)) == 3 and not {3, 4, 7} & set(colours)  # not the dimension, tie or concrete colours
    hatches = {h.dxf.layer: h.dxf.color for h in msp.query("HATCH")}
    assert hatches["ACERO_1"] == doc.layers.get("ACERO_1").color  # the filled bar wears the layer's colour


def test_layer_names_and_colours_follow_the_designation():
    assert dxf.bar_layer('5/8"') == "ACERO_5-8"
    assert dxf.bar_layer('1 3/8"') == "ACERO_1-3-8"
    assert dxf.bar_layer('1"') == "ACERO_1"
    colours = [dxf.bar_color(d) for d in ('3/8"', '1/2"', '5/8"', '3/4"', '1"', '1 3/8"')]
    assert len(set(colours)) == 6
    assert dxf.bar_color("Ø12") == 8  # unknown: grey


def _dim_texts(doc):
    msp = doc.modelspace()
    return sorted(m.text for d in msp.query("DIMENSION") for m in d.get_geometry_block().query("MTEXT"))


def test_each_confinement_core_is_dimensioned_with_its_length():
    doc = _doc()
    measured = sorted(round(d.get_measurement(), 2) for d in doc.modelspace().query("DIMENSION"))
    assert 50.0 in measured and 60.0 in measured
    assert "50" in _dim_texts(doc) and "60" in _dim_texts(doc)


def test_the_required_boundary_length_is_written_next_to_its_core():
    doc = _doc(required={"low": 45.0})
    texts = [t.dxf.text for t in doc.modelspace().query("TEXT")]
    assert sum("Lb req = 45 cm" in t for t in texts) == 1
    assert not any("Lb req" in t for t in [t.dxf.text for t in _doc().modelspace().query("TEXT")])


def test_a_wall_without_cores_gets_no_core_dimension():
    wall = _wall()
    wall.cores = []
    doc = dxf.build_section(wall, "P1")
    assert len(doc.modelspace().query("DIMENSION")) == 1 + len(wall.rects)  # overall length and the strip thickness


def test_the_file_round_trips(tmp_path):
    out = dxf.write_section(_wall(), tmp_path / "p.dxf", "P1", required={"high": 70.0})
    doc = ezdxf.readfile(out)
    assert "ACERO_1" in doc.layers
