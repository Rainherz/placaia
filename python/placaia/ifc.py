"""IFC4 writer: the wall as an extruded solid plus one IfcReinforcingBar per longitudinal bar.
Opens in any IFC viewer and imports into Revit; no Autodesk install needed to produce it.

`write_wall` writes one wall from its local section; `write_building` writes the whole designed building
(IfcBuildingStorey, IfcWall per pier and story, IfcReinforcingBar) from geometry already in global metres.
Both share `add_wall`."""

from __future__ import annotations

import math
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
import numpy

from .model import REBAR, Wall

CM = 0.01  # CSiCOL works in cm; the IFC file is in metres


def write_wall(wall: Wall, out: str | Path, name: str, height: float, storey: str = "Nivel 1") -> Path:
    """Write one storey-height segment of the wall (height in metres)."""
    f, _, body, building = _new_file()
    level = _add_storey(f, building, storey)
    polygon = [(x * CM, y * CM) for x, y in wall.polygon]
    bars = [{"x": b["x"] * CM, "y": b["y"] * CM, "designation": b["designation"], "area": b["area"] * CM * CM,
             "diameter": _diameter(b) * CM} for b in wall.bars]
    add_wall(f, body, level, name, polygon, bars, z0=0.0, height=height, fc=wall.material["fc"], fy=wall.material["fy"])
    out = Path(out)
    f.write(str(out))
    return out


def write_building(storeys: list[dict], walls: list[dict], out: str | Path, description: str = "",
                   context: dict[str, list[dict]] | None = None) -> dict:
    """One IFC4 file for the whole building. `storeys` [{name, elevation}] and `walls` [{storey, name, polygon,
    bars, z0, height, fc, fy, psets}] are in global metres (see building_model); bars are
    [{x, y, diameter, area, designation}]. `context` (optional) adds the rest of the ETABS model as
    IfcColumn / IfcBeam / IfcSlab: {"columns": [{storey, name, x, y, z0, z1, b, h, angle_deg, props}],
    "beams": [{storey, name, p1, p2, b, h, props}], "slabs": [{storey, name, polygon, z, thickness, props}]}.
    Without it the file and the returned summary are exactly what they were before the context existed."""
    f, _, body, building = _new_file(description or None)
    levels = {s["name"]: _add_storey(f, building, s["name"], s["elevation"]) for s in storeys}
    n_bars = 0
    for w in walls:
        add_wall(f, body, levels[w["storey"]], w["name"], w["polygon"], w["bars"], w["z0"], w["height"],
                 w["fc"], w["fy"], w.get("psets"))
        n_bars += len(w["bars"])
    out = Path(out)
    info = {"path": str(out), "storeys": len(levels), "walls": len(walls), "bars": n_bars}
    if context is not None:
        for c in context.get("columns", []):
            _add_member(f, levels[c["storey"]], "IfcColumn", "COLUMN", c["name"], c.get("props"),
                        _column_body(f, body, c["x"], c["y"], c["z0"], c["z1"], c["b"], c["h"], c.get("angle_deg", 0.0)))
        for b in context.get("beams", []):
            _add_member(f, levels[b["storey"]], "IfcBeam", "BEAM", b["name"], b.get("props"),
                        _beam_body(f, body, b["p1"], b["p2"], b["b"], b["h"]))
        for s in context.get("slabs", []):
            _add_member(f, levels[s["storey"]], "IfcSlab", "FLOOR", s["name"], s.get("props"),
                        _wall_body(f, body, _ccw(s["polygon"]), s["z"] - s["thickness"], s["thickness"]))
        info |= {k: len(context.get(k, [])) for k in ("columns", "beams", "slabs")}
    out.parent.mkdir(parents=True, exist_ok=True)
    f.write(str(out))
    return info


def _add_member(f, level, ifc_class: str, predefined: str, name: str, props: dict | None, representation):
    element = ifcopenshell.api.root.create_entity(f, ifc_class=ifc_class, predefined_type=predefined, name=name)
    ifcopenshell.api.geometry.edit_object_placement(f, product=element)
    ifcopenshell.api.geometry.assign_representation(f, product=element, representation=representation)
    ifcopenshell.api.spatial.assign_container(f, products=[element], relating_structure=level)
    if props:
        _pset(f, element, "PlacaIA_Contexto", props)
    return element


def _ccw(polygon: list[tuple[float, float]]) -> list[tuple[float, float]]:
    area = sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(polygon, polygon[1:] + polygon[:1]))
    return [tuple(p) for p in (polygon[::-1] if area < 0 else polygon)]


def _column_body(f, context, x: float, y: float, z0: float, z1: float, b: float, h: float, angle_deg: float):
    """Rectangle b (along the local 2 axis, +X at angle 0) by h, extruded from z0 to z1 at (x, y)."""
    a = math.radians(angle_deg)
    place = f.createIfcAxis2Placement3D(
        f.createIfcCartesianPoint((x, y, z0)), f.createIfcDirection((0.0, 0.0, 1.0)),
        f.createIfcDirection((math.cos(a), math.sin(a), 0.0)))
    profile = f.createIfcRectangleProfileDef("AREA", None, f.createIfcAxis2Placement2D(f.createIfcCartesianPoint((0.0, 0.0)), None), b, h)
    solid = f.createIfcExtrudedAreaSolid(profile, place, f.createIfcDirection((0.0, 0.0, 1.0)), z1 - z0)
    return f.createIfcShapeRepresentation(context, "Body", "SweptSolid", [solid])


def _beam_body(f, context, p1: list[float], p2: list[float], b: float, h: float):
    """Rectangle b wide and h deep, extruded along the beam axis from p1 to p2; hangs below the line (top aligned)."""
    d = [p2[i] - p1[i] for i in range(3)]
    length = math.sqrt(sum(v * v for v in d))
    axis = [v / length for v in d]
    side = (-axis[1], axis[0], 0.0)
    norm = math.hypot(side[0], side[1])
    side = (side[0] / norm, side[1] / norm, 0.0) if norm > 1e-9 else (1.0, 0.0, 0.0)  # vertical axis: any horizontal
    place = f.createIfcAxis2Placement3D(
        f.createIfcCartesianPoint(tuple(p1)), f.createIfcDirection(tuple(axis)), f.createIfcDirection(side))
    # profile x = side (width b), y = axis x side = up; centre it so the top face is on the line
    profile = f.createIfcRectangleProfileDef(
        "AREA", None, f.createIfcAxis2Placement2D(f.createIfcCartesianPoint((0.0, -h / 2)), None), b, h)
    solid = f.createIfcExtrudedAreaSolid(profile, place, f.createIfcDirection((0.0, 0.0, 1.0)), length)
    return f.createIfcShapeRepresentation(context, "Body", "SweptSolid", [solid])


def add_wall(f, body, level, name: str, polygon: list[tuple[float, float]], bars: list[dict], z0: float,
             height: float, fc: float, fy: float, psets: dict[str, dict] | None = None):
    """One IfcWall (outline extruded from z0, `height` tall) with one IfcReinforcingBar per bar, in `level`.
    Everything in metres: polygon [(x, y)], bars [{x, y, diameter, area, designation}]."""
    element = ifcopenshell.api.root.create_entity(f, ifc_class="IfcWall", predefined_type="SHEAR", name=name)
    ifcopenshell.api.geometry.edit_object_placement(f, product=element)
    ifcopenshell.api.geometry.assign_representation(f, product=element, representation=_wall_body(f, body, polygon, z0, height))
    ifcopenshell.api.spatial.assign_container(f, products=[element], relating_structure=level)
    _pset(f, element, "Pset_WallCommon", {"LoadBearing": True, "IsExternal": False})
    _pset(f, element, "Pset_ConcreteElementGeneral", {"StrengthClass": f"f'c {fc:.0f} kg/cm2"})
    for pset, props in (psets or {}).items():
        _pset(f, element, pset, props)

    made = []
    for i, b in enumerate(bars, start=1):
        bar = ifcopenshell.api.root.create_entity(f, ifc_class="IfcReinforcingBar", predefined_type="MAIN", name=f"{name}-L{i:03d}")
        bar.NominalDiameter = b["diameter"]
        bar.CrossSectionArea = b["area"]
        bar.BarLength = height
        bar.BarSurface = "TEXTURED"
        bar.SteelGrade = f"fy {fy:.0f} kg/cm2"
        ifcopenshell.api.geometry.edit_object_placement(f, product=bar)
        ifcopenshell.api.geometry.assign_representation(
            f, product=bar, representation=_bar_body(f, body, b["x"], b["y"], b["diameter"] / 2, z0, z0 + height)
        )
        _pset(f, bar, "PlacaIA_Barra", {"Designacion": b["designation"]})
        made.append(bar)
    if made:
        ifcopenshell.api.aggregate.assign_object(f, products=made, relating_object=element)
    return element


def _diameter(bar: dict) -> float:
    """Bar diameter in cm: nominal when the designation is a known one, else from its area."""
    return REBAR[bar["designation"]][0] if bar["designation"] in REBAR else 2 * (bar["area"] / 3.14159) ** 0.5


def _new_file(description: str | None = None):
    """Empty IFC4 file (metres) with project, site, building and the Body context."""
    f = ifcopenshell.api.project.create_file(version="IFC4")
    project = ifcopenshell.api.root.create_entity(f, ifc_class="IfcProject", name="PlacaIA")
    if description:
        project.Description = description
    ifcopenshell.api.unit.assign_unit(f, units=[ifcopenshell.api.unit.add_si_unit(f, unit_type="LENGTHUNIT")])
    model = ifcopenshell.api.context.add_context(f, context_type="Model")
    body = ifcopenshell.api.context.add_context(
        f, context_type="Model", context_identifier="Body", target_view="MODEL_VIEW", parent=model
    )

    site = ifcopenshell.api.root.create_entity(f, ifc_class="IfcSite", name="Sitio")
    building = ifcopenshell.api.root.create_entity(f, ifc_class="IfcBuilding", name="Edificio")
    ifcopenshell.api.aggregate.assign_object(f, products=[site], relating_object=project)
    ifcopenshell.api.aggregate.assign_object(f, products=[building], relating_object=site)
    return f, project, body, building


def _add_storey(f, building, name: str, elevation: float = 0.0):
    level = ifcopenshell.api.root.create_entity(f, ifc_class="IfcBuildingStorey", name=name)
    ifcopenshell.api.aggregate.assign_object(f, products=[level], relating_object=building)
    level.Elevation = elevation
    if elevation:
        matrix = numpy.eye(4)
        matrix[2][3] = elevation
        ifcopenshell.api.geometry.edit_object_placement(f, product=level, matrix=matrix)
    return level


def _wall_body(f, context, polygon: list[tuple[float, float]], z0: float, height: float):
    pts = [f.createIfcCartesianPoint((x, y)) for x, y in polygon]
    profile = f.createIfcArbitraryClosedProfileDef("AREA", None, f.createIfcPolyline(pts + pts[:1]))
    solid = f.createIfcExtrudedAreaSolid(
        profile, _origin(f, z0), f.createIfcDirection((0.0, 0.0, 1.0)), height
    )
    return f.createIfcShapeRepresentation(context, "Body", "SweptSolid", [solid])


def _bar_body(f, context, x: float, y: float, radius: float, z0: float, z1: float):
    axis = f.createIfcPolyline([f.createIfcCartesianPoint((x, y, z0)), f.createIfcCartesianPoint((x, y, z1))])
    solid = f.createIfcSweptDiskSolid(axis, radius, None, None, None)
    return f.createIfcShapeRepresentation(context, "Body", "AdvancedSweptSolid", [solid])


def _origin(f, z: float = 0.0):
    return f.createIfcAxis2Placement3D(f.createIfcCartesianPoint((0.0, 0.0, z)), None, None)


def _pset(f, product, name: str, props: dict) -> None:
    pset = ifcopenshell.api.pset.add_pset(f, product=product, name=name)
    ifcopenshell.api.pset.edit_pset(f, pset=pset, properties=props)
