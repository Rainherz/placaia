"""End-to-end tests on the office's real P1A files: CSiCOL .CDB + ETABS Pier Forces in Excel."""

from pathlib import Path

import ezdxf
import pytest

from placaia import core, csicol, dxf, etabs

SOURCE = Path(__file__).resolve().parents[1] / "fixtures" / "p1a" / "source"
CDB = SOURCE / "P1A.CDB"
XLSX = SOURCE / "diseno_P1A.xlsx"


@pytest.fixture(scope="module")
def wall():
    return csicol.read_cdb(CDB)


@pytest.fixture(scope="module")
def forces():
    return etabs.read_pier_forces(XLSX, pier="P1a")


def test_cdb_reads_section_material_and_bars(wall):
    assert wall.material == {"fc": 350.0, "fy": 4200.0}
    assert len(wall.bars) == 115
    assert sum(b["area"] for b in wall.bars) == pytest.approx(351.9, abs=0.1)
    assert sum(r["w"] * r["h"] for r in wall.rects) == pytest.approx(20175.6, abs=0.1)
    assert wall.polygon[0] == (67.52, 0.0)
    assert {b["designation"] for b in wall.bars} == {'1/2"', '3/4"', '1"'}


def test_polygon_to_rects_rejects_non_orthogonal():
    with pytest.raises(ValueError, match="orthogonal"):
        csicol.polygon_to_rects([(0, 0), (10, 0), (5, 8)])


def test_etabs_reader_finds_the_pier_forces_table(forces):
    assert len(forces) == 90
    first = forces[0]
    assert (first["story"], first["pier"], first["combo"], first["location"]) == ("N5", "P1a", "Comb1", "Top")
    assert first["p"] == pytest.approx(-328.885)
    assert first["m3"] == pytest.approx(14.65)
    assert {f["story"] for f in forces} == {"N1", "N2", "N3", "N4", "N5"}


def test_etabs_reader_reads_csv(tmp_path):
    csv = tmp_path / "pier.csv"
    csv.write_text(
        "TABLE: Pier Forces\nStory,Pier,Load Case/Combo,Location,P,V2,V3,T,M2,M3\n"
        ",,,,tonf,tonf,tonf,tonf-m,tonf-m,tonf-m\nN1,P1a,Comb1,Bottom,-500,10,2,1,3,40\n",
        encoding="utf-8",
    )
    rows = etabs.read_pier_forces(csv)
    assert rows == [
        {"story": "N1", "pier": "P1a", "combo": "Comb1", "location": "Bottom",
         "p": -500.0, "v2": 10.0, "v3": 2.0, "t": 1.0, "m2": 3.0, "m3": 40.0}
    ]


def test_verify_reproduces_the_sign_finding(wall, forces):
    as_exported = core.verify(wall, forces, sign="as_exported")
    assert as_exported["failures"] == 2
    assert not as_exported["passes"]
    inverted = core.verify(wall, forces, sign="inverted")
    assert inverted["failures"] == 0
    assert inverted["max_demand_capacity"] < 0.85


def test_dxf_has_outline_bars_and_schedule(wall, tmp_path):
    out = tmp_path / "P1A.dxf"
    dxf.write_section(wall, out, name="P1A")
    doc = ezdxf.readfile(out)
    msp = doc.modelspace()
    outline = [e for e in msp.query("LWPOLYLINE") if e.dxf.layer == "CONCRETO"]
    assert len(outline) == 1 and outline[0].closed
    assert len(msp.query("CIRCLE")) == 115
    by_layer = {n: len(msp.query(f'CIRCLE[layer=="{n}"]')) for n in ("ACERO_1", "ACERO_3-4", "ACERO_1-2")}
    assert by_layer == {"ACERO_1": 40, "ACERO_3-4": 33, "ACERO_1-2": 42}  # one layer per diameter
    texts = " ".join(t.dxf.text for t in msp.query("TEXT"))
    assert "P1A" in texts and '40 Ø1"' in texts and '33 Ø3/4"' in texts and '42 Ø1/2"' in texts
    dims = msp.query("DIMENSION")
    measured = sorted(round(d.get_measurement(), 2) for d in dims)
    assert measured == [30.0, 67.52, 70.0, 595.0]
    shown = sorted(m.text for d in dims for m in d.get_geometry_block().query("MTEXT"))
    assert shown == ["30", "595", "67.52", "70"]  # displayed text, not just geometry
