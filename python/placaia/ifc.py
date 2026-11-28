"""IFC4 writer: the wall as an extruded solid plus one IfcReinforcingBar per longitudinal bar.
Opens in any IFC viewer and imports into Revit; no Autodesk install needed to produce it."""

from __future__ import annotations

from pathlib import Path

import ifcopenshell
import ifcopenshell.api.aggregate
import ifcopenshell.api.context
import ifcopenshell.api.geometry
import ifcopenshell.api.project
import ifcopenshell.api.pset
import ifcopenshell.api.root
import ifcopenshell.api.spatial
import ifcopenshell.api.unit

from .model import REBAR, Wall

CM = 0.01  # CSiCOL works in cm; the IFC file is in metres


def write_wall(wall: Wall, out: str | Path, name: str, height: float, storey: str = "Nivel 1") -> Path:
    """Write one storey-height segment of the wall (height in metres)."""
    f = ifcopenshell.api.project.create_file(version="IFC4")
    project = ifcopenshell.api.root.create_entity(f, ifc_class="IfcProject", name="PlacaIA")
    ifcopenshell.api.unit.assign_unit(f, units=[ifcopenshell.api.unit.add_si_unit(f, unit_type="LENGTHUNIT")])
    model = ifcopenshell.api.context.add_context(f, context_type="Model")
    body = ifcopenshell.api.context.add_context(
        f, context_type="Model", context_identifier="Body", target_view="MODEL_VIEW", parent=model
    )

    site = ifcopenshell.api.root.create_entity(f, ifc_class="IfcSite", name="Sitio")
    building = ifcopenshell.api.root.create_entity(f, ifc_class="IfcBuilding", name="Edificio")
    level = ifcopenshell.api.root.create_entity(f, ifc_class="IfcBuildingStorey", name=storey)
    ifcopenshell.api.aggregate.assign_object(f, products=[site], relating_object=project)
    ifcopenshell.api.aggregate.assign_object(f, products=[building], relating_object=site)
    ifcopenshell.api.aggregate.assign_object(f, products=[level], relating_object=building)

    element = ifcopenshell.api.root.create_entity(f, ifc_class="IfcWall", predefined_type="SHEAR", name=name)
    ifcopenshell.api.geometry.edit_object_placement(f, product=element)
    ifcopenshell.api.geometry.assign_representation(f, product=element, representation=_wall_body(f, body, wall, height))
    ifcopenshell.api.spatial.assign_container(f, products=[element], relating_structure=level)
    _pset(f, element, "Pset_WallCommon", {"LoadBearing": True, "IsExternal": False})
    _pset(f, element, "Pset_ConcreteElementGeneral", {"StrengthClass": f"f'c {wall.material['fc']:.0f} kg/cm2"})

    bars = []
    for i, b in enumerate(wall.bars, start=1):
        diameter = REBAR[b["designation"]][0] * CM if b["designation"] in REBAR else 2 * (b["area"] / 3.14159) ** 0.5 * CM
        bar = ifcopenshell.api.root.create_entity(f, ifc_class="IfcReinforcingBar", predefined_type="MAIN", name=f"{name}-L{i:03d}")
        bar.NominalDiameter = diameter
        bar.CrossSectionArea = b["area"] * CM * CM
        bar.BarLength = height
        bar.BarSurface = "TEXTURED"
        bar.SteelGrade = f"fy {wall.material['fy']:.0f} kg/cm2"
        ifcopenshell.api.geometry.edit_object_placement(f, product=bar)
        ifcopenshell.api.geometry.assign_representation(
            f, product=bar, representation=_bar_body(f, body, b["x"] * CM, b["y"] * CM, diameter / 2, height)
        )
        _pset(f, bar, "PlacaIA_Barra", {"Designacion": b["designation"]})
        bars.append(bar)
    ifcopenshell.api.aggregate.assign_object(f, products=bars, relating_object=element)

    out = Path(out)
    f.write(str(out))
    return out


def _wall_body(f, context, wall: Wall, height: float):
    pts = [f.createIfcCartesianPoint((x * CM, y * CM)) for x, y in wall.polygon]
    profile = f.createIfcArbitraryClosedProfileDef("AREA", None, f.createIfcPolyline(pts + pts[:1]))
    solid = f.createIfcExtrudedAreaSolid(
        profile, _origin(f), f.createIfcDirection((0.0, 0.0, 1.0)), height
    )
    return f.createIfcShapeRepresentation(context, "Body", "SweptSolid", [solid])


def _bar_body(f, context, x: float, y: float, radius: float, height: float):
    axis = f.createIfcPolyline([f.createIfcCartesianPoint((x, y, 0.0)), f.createIfcCartesianPoint((x, y, height))])
    solid = f.createIfcSweptDiskSolid(axis, radius, None, None, None)
    return f.createIfcShapeRepresentation(context, "Body", "AdvancedSweptSolid", [solid])


def _origin(f):
    return f.createIfcAxis2Placement3D(f.createIfcCartesianPoint((0.0, 0.0, 0.0)), None, None)


def _pset(f, product, name: str, props: dict) -> None:
    pset = ifcopenshell.api.pset.add_pset(f, product=product, name=name)
    ifcopenshell.api.pset.edit_pset(f, pset=pset, properties=props)
