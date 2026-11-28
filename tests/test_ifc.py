"""IFC export: wall solid plus one IfcReinforcingBar per longitudinal bar (IFC4, metres)."""

import logging
from pathlib import Path

import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.util.element
import ifcopenshell.util.shape
import ifcopenshell.validate
import pytest

from placaia import csicol, ifc

CDB = Path(__file__).resolve().parents[1] / "fixtures" / "p1a" / "source" / "P1A.CDB"
HEIGHT = 3.0


@pytest.fixture(scope="module")
def model(tmp_path_factory):
    out = tmp_path_factory.mktemp("ifc") / "P1A.ifc"
    ifc.write_wall(csicol.read_cdb(CDB), out, name="P1A", height=HEIGHT, storey="N1")
    return ifcopenshell.open(out)


def _validation_errors(f) -> list[str]:
    log = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(f, log, express_rules=True)  # includes WHERE rules (e.g. lengths > 0)
    return [s.get("message", "") for s in log.statements]


def test_schema_is_valid(model):
    assert _validation_errors(model) == []


def test_validator_actually_catches_errors(model, tmp_path):
    path = tmp_path / "broken.ifc"
    model.write(str(path))
    broken = ifcopenshell.open(str(path))
    broken.by_type("IfcReinforcingBar")[0].NominalDiameter = -1.0
    assert _validation_errors(broken)


def test_wall_and_bars_exist_in_storey(model):
    walls = model.by_type("IfcWall")
    assert len(walls) == 1 and walls[0].Name == "P1A"
    bars = model.by_type("IfcReinforcingBar")
    assert len(bars) == 115
    assert ifcopenshell.util.element.get_container(walls[0]).Name == "N1"
    assert all(ifcopenshell.util.element.get_aggregate(b) == walls[0] for b in bars)


def test_bar_properties_in_metres(model):
    bars = model.by_type("IfcReinforcingBar")
    assert sum(b.CrossSectionArea for b in bars) == pytest.approx(351.9e-4, abs=1e-6)
    assert {round(b.NominalDiameter, 4) for b in bars} == {0.0127, 0.0191, 0.0254}
    assert all(b.BarLength == pytest.approx(HEIGHT) for b in bars)
    assert all(b.PredefinedType == "MAIN" for b in bars)


def test_geometry_volumes(model):
    settings = ifcopenshell.geom.settings()
    wall = ifcopenshell.geom.create_shape(settings, model.by_type("IfcWall")[0])
    assert ifcopenshell.util.shape.get_volume(wall.geometry) == pytest.approx(2.01756 * HEIGHT, rel=1e-3)
    bar = next(b for b in model.by_type("IfcReinforcingBar") if round(b.NominalDiameter, 4) == 0.0254)
    shape = ifcopenshell.geom.create_shape(settings, bar)
    assert ifcopenshell.util.shape.get_volume(shape.geometry) == pytest.approx(5.10e-4 * HEIGHT, rel=0.03)
