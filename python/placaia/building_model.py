"""Visual model of everything designed: the sections of a `placaia building` / `design` output folder placed
in global coordinates (plan polygons, cores, longitudinal bars as vertical segments, story elevations) with the
status of each story group, as one JSON document for the app's 3D view and as one IFC4 file for Revit.

This module only places what the engine already designed: no capacity, ratio, spacing or steel weight is
computed here. Lengths in the model are metres (global plan x, y and elevation z)."""

from __future__ import annotations

import json
from pathlib import Path

from . import approvals, etabs_context, etabs_section, ifc

FORMAT = "placaia-model3d/1"
STATUSES = ("complete", "revisar", "aprobado")
CM = 0.01


def build(folder: str | Path, approvals_db: str | Path | None = None, story_height: float = 3.0) -> dict:
    """Assemble the building model from the design output `folder` (resultado_*.json plus the section files).
    `story_height` (m) is only used for results that predate the recorded story elevations."""
    folder = Path(folder)
    piers, skipped, model_name = _read_results(folder)
    warnings: list[str] = []
    levels: dict[str, tuple[float, float]] = {}  # global story elevations by name
    out_piers = []
    assumed = []
    for name, entry in piers.items():
        pier_levels, base = _pier_levels(entry, story_height)
        if entry.get("stories_m") is None:
            assumed.append(name)
        for story, (z0, z1) in pier_levels.items():
            z0, z1 = round(base + z0, 6), round(base + z1, 6)
            if story in levels and (abs(levels[story][0] - z0) > 1e-3 or abs(levels[story][1] - z1) > 1e-3):
                warnings.append(f"{name}: el piso {story} está a otra elevación que en otras placas; se usa la primera")
            levels.setdefault(story, (z0, z1))
        groups = [_group(folder, name, entry, g, pier_levels, base, approvals_db, warnings) for g in entry.get("groups", [])]
        out_piers.append({"pier": name, "status": _pier_status(groups), "hm_m": entry.get("hm_m"),
                          "delta_u_cm": entry.get("delta_u_cm"), "seismic_case": entry.get("seismic_case"),
                          "base_m": round(base, 6), "groups": groups})
    if assumed:
        warnings.append(f"sin alturas de entrepiso registradas en {', '.join(assumed)}: se supone {story_height:g} m por piso")
    stories = [{"name": n, "z_bottom": z0, "z_top": z1} for n, (z0, z1) in sorted(levels.items(), key=lambda kv: (kv[1], kv[0]))]
    context = etabs_context.load(folder)
    if context is None:
        file = folder / etabs_context.FILE
        warnings.append(f"{etabs_context.FILE} no es un documento de contexto válido: vuelve a cargar la geometría de ETABS"
                        if file.exists() else
                        f"sin geometría del modelo de ETABS ({etabs_context.FILE}): carga la geometría para ver el edificio completo")
    every = [g for p in out_piers for g in p["groups"]]
    return {"format": FORMAT, "model": model_name, "source_dir": str(folder), "units": {"length": "m"},
            "stories": stories, "piers": out_piers, "skipped": skipped, "warnings": warnings, "context": context,
            "bounds": _bounds(every, stories),
            "summary": {"groups": len(every), **{s: sum(g["status"] == s for g in every) for s in STATUSES}}}


def write_ifc(model: dict, out: str | Path, with_context: bool = False) -> dict:
    """One IFC4 file for the whole model: IfcBuildingStorey per story, IfcWall per pier and story, with its
    IfcReinforcingBar. Walls the engineer has not approved say so in the file. With `with_context` the columns,
    beams and slabs read from ETABS (the `context` of the model) are added as IfcColumn / IfcBeam / IfcSlab; without
    it the file is the same as before."""
    context = model.get("context")
    if with_context and not context:
        raise ValueError(f"no hay geometría de ETABS ({etabs_context.FILE}) para incluir en el IFC: cárgala primero")
    walls = []
    for p in model["piers"]:
        for g in p["groups"]:
            if g["polygon"] is None:
                continue
            props = {"Estado": g["status"], "Pier": p["pier"], "Grupo": g["title"], "Armado": g["layout_label"] or "",
                     "Estribos": _tie_label(g["ties"])}
            if g.get("approval"):
                props["AprobadoPor"] = str(g["approval"]["engineer"])
                props["CIP"] = str(g["approval"].get("cip") or "")
            for lv in g["story_levels"]:
                walls.append({
                    "storey": lv["name"], "name": f"{p['pier']}-{lv['name']}", "polygon": [tuple(q) for q in g["polygon"]],
                    "bars": [{k: b[k] for k in ("x", "y", "diameter", "area", "designation")} for b in g["bars"]],
                    "z0": lv["z_bottom"], "height": round(lv["z_top"] - lv["z_bottom"], 6),
                    "fc": g["fc_kg_cm2"], "fy": g["fy_kg_cm2"], "psets": {"PlacaIA_Grupo": {**props, "Pisos": lv["name"]}}})
    pending = any(g["status"] != "aprobado" for p in model["piers"] for g in p["groups"])
    description = ("SIN APROBAR: diseño propuesto por PlacaIA, la firma es del ingeniero. Estado de cada muro en PlacaIA_Grupo."
                   if pending else "Diseño de placas aprobado por el ingeniero.")
    storeys = [{"name": s["name"], "elevation": s["z_bottom"]} for s in model["stories"]]
    if not with_context:
        return ifc.write_building(storeys, walls, out, description)
    known = {s["name"] for s in storeys}
    storeys += [{"name": s["name"], "elevation": s["z_bottom"]} for s in context["stories"] if s["name"] not in known]
    storeys.sort(key=lambda s: (s["elevation"], s["name"]))
    return ifc.write_building(storeys, walls, out, description, _ifc_context(context, storeys))


def _ifc_context(context: dict, storeys: list[dict]) -> dict[str, list[dict]]:
    """The ETABS columns, beams and slabs with the storey that holds each (ETABS puts the beams and slabs of a story
    at its top level; a column belongs to the story that holds its middle)."""
    tops = sorted(((s["z_top"], s["name"]) for s in context["stories"]))
    if not tops:
        tops = [(0.0, storeys[0]["name"])]

    def holder(z: float) -> str:
        return next((n for t, n in tops if z <= t + 1e-3), tops[-1][1])  # first story whose top reaches z

    def props(e: dict) -> dict:
        out = {"Origen": "ETABS", "Seccion": e.get("section") or ""}
        if e.get("nominal"):
            out["Tamano"] = "nominal: ETABS no dio la sección o el espesor"
        return out

    return {
        "columns": [{**c, "storey": holder((c["z0"] + c["z1"]) / 2), "props": props(c)} for c in context["columns"]],
        "beams": [{**b, "storey": holder(max(b["p1"][2], b["p2"][2])), "props": props(b)} for b in context["beams"]],
        "slabs": [{**s, "storey": holder(s["z"]), "props": props(s)} for s in context["slabs"]],
    }


# ---------- reading the design output ----------

def _read_results(folder: Path) -> tuple[dict[str, dict], dict[str, str], str]:
    """Piers designed (name -> result entry), piers skipped and the model name, from resultado_*.json."""
    files = sorted(folder.glob("resultado_*.json"), key=lambda p: (p.name != "resultado_building.json", p.name))
    if not files:
        raise ValueError(f"no hay archivos resultado_*.json en {folder}: elige la carpeta de salida de un diseño")
    piers: dict[str, dict] = {}
    skipped: dict[str, str] = {}
    model = ""
    for f in files:
        doc = json.loads(f.read_text(encoding="utf-8"))
        if isinstance(doc.get("designed"), dict):  # placaia building
            piers.update(doc["designed"])
            skipped.update(doc.get("skipped") or {})
            model = model or doc.get("model", "")
        elif doc.get("pier") and "groups" in doc:  # placaia design --pier
            piers[doc["pier"]] = doc
    if not piers:
        raise ValueError(f"los archivos resultado_*.json de {folder} no traen placas diseñadas")
    return piers, skipped, model


def _pier_levels(entry: dict, default: float) -> tuple[dict[str, tuple[float, float]], float]:
    """Story bottoms and tops above the pier's base, and the base elevation (m)."""
    recorded = entry.get("stories_m")
    if recorded:
        return {s: (float(v[0]), float(v[1])) for s, v in recorded.items()}, float(entry.get("base_m") or 0.0)
    order = entry.get("stories") or [s for g in entry.get("groups", []) for s in g.get("stories", [])]
    return {s: (round(i * default, 6), round((i + 1) * default, 6)) for i, s in enumerate(dict.fromkeys(order))}, 0.0


def _resolve(folder: Path, pier: str, recorded: str | None, stories: list[str] | None = None) -> Path | None:
    """The section file as recorded, or in this folder when the output was moved. Designs made before
    the summary recorded it are found by the name design_pier gives them: <pier>/<pier>_<first>-<last>.json."""
    if not recorded:
        if not stories:
            return None
        stem = f"{pier}_{stories[0]}" if len(stories) == 1 else f"{pier}_{stories[0]}-{stories[-1]}"
        cand = [folder / pier / f"{stem}.json", folder / f"{stem}.json"]
        return next((c for c in cand if c.exists()), None)
    path = Path(recorded)
    if path.exists():
        return path
    for cand in (folder / pier / path.name, folder / path.name):
        if cand.exists():
            return cand
    return next(iter(folder.rglob(path.name)), None)


# ---------- one story group ----------

def _group(folder: Path, pier: str, entry: dict, g: dict, levels: dict, base: float, db, warnings: list[str]) -> dict:
    stories = list(g.get("stories", []))
    title = g.get("title") or (stories[0] if len(stories) == 1 else f"{stories[0]}-{stories[-1]}")
    layout = g.get("layout")
    section = _resolve(folder, pier, g.get("section"), stories) if g.get("found") else None
    out = {
        "id": f"{pier}:{title}", "pier": pier, "title": title, "stories": stories, "found": bool(g.get("found")),
        "reason": g.get("reason"), "status": "revisar", "approval": None,
        "layout": layout, "layout_label": _layout_label(layout), "ties": _ties(entry, g),
        "shear": [{**{k: s.get(k) for k in ("story", "bar", "spacing", "ok")}, **({"basement": True} if s.get("basement") else {})}
                  for s in g.get("shear", [])],
        "max_dc": _max_dc(g), "steel_kg": (g.get("steel") or {}).get("total_kg"),
        "boundary_needed_cm": g.get("boundary_needed_cm"), "hm_m": entry.get("hm_m"), "delta_u_cm": entry.get("delta_u_cm"),
        "section": str(section) if section else None, "dxf": g.get("dxf"), "memoria": g.get("memoria"),
        "polygon": None, "cores": [], "bars": [], "story_levels": [], "z_bottom": None, "z_top": None,
        "fc_kg_cm2": None, "fy_kg_cm2": None,
    }
    if not g.get("found"):
        return out
    if section is None:
        warnings.append(f"{pier} {title}: no se encontró el archivo de sección {g.get('section')}")
        return out
    missing = [s for s in stories if s not in levels]
    if missing:
        warnings.append(f"{pier} {title}: sin elevación para los pisos {', '.join(missing)}")
        return out
    story_levels = [{"name": s, "z_bottom": round(base + levels[s][0], 6), "z_top": round(base + levels[s][1], 6)}
                    for s in stories]
    z0, z1 = min(s["z_bottom"] for s in story_levels), max(s["z_top"] for s in story_levels)
    wall = etabs_section.load(section)
    placement = wall.placement
    if placement is None:
        source = json.loads(section.read_text(encoding="utf-8")).get("source", {})
        placement = {"axis_angle_deg": source.get("axis_angle", 0.0), "offset_cm": [0.0, 0.0]}
        warnings.append(f"{pier} {title}: la sección no trae su ubicación global; se coloca en el origen (vuelve a diseñar)")

    def plan(x: float, y: float) -> list[float]:
        px, py = etabs_section.to_plan((x, y), placement)
        return [round(px * CM, 6), round(py * CM, 6)]

    out.update({
        "polygon": _ccw([plan(x, y) for x, y in wall.polygon]),
        "cores": [[plan(c["x"], c["y"]), plan(c["x"] + c["w"], c["y"]), plan(c["x"] + c["w"], c["y"] + c["h"]),
                   plan(c["x"], c["y"] + c["h"])] for c in wall.cores],
        "bars": [{"x": px, "y": py, "z0": z0, "z1": z1, "designation": b["designation"],
                  "diameter": round(ifc._diameter(b) * CM, 6), "area": round(b["area"] * CM * CM, 8)}
                 for b in wall.bars for px, py in [plan(b["x"], b["y"])]],
        "story_levels": story_levels, "z_bottom": z0, "z_top": z1,
        "fc_kg_cm2": wall.material["fc"], "fy_kg_cm2": wall.material["fy"],
    })
    approval = approvals.find(approvals.sha256_file(section), db)
    if approval:
        out["status"], out["approval"] = "aprobado", approval
    elif g.get("flexure_ok") and g.get("biaxial_ok") and g.get("shear_ok") and not g.get("cores_failing_hx"):
        out["status"] = "complete"
    return out


def _ccw(poly: list[list[float]]) -> list[list[float]]:
    """Counter-clockwise outline: the section axes are mirrored with respect to plan, so the order flips."""
    area = sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(poly, poly[1:] + poly[:1]))
    return poly[::-1] if area < 0 else poly


def _pier_status(groups: list[dict]) -> str:
    states = {g["status"] for g in groups}
    if not states or "revisar" in states:
        return "revisar"
    return "aprobado" if states == {"aprobado"} else "complete"


def _layout_label(lay: dict | None) -> str | None:
    if not lay:
        return None
    return (f"núcleos {lay['core_bar']} @ {lay['core_spacing']:g} en {lay['core_length']:g} cm · "
            f"alma {lay['web_bar']} @ {lay['web_spacing']:g}")


def _ties(entry: dict, g: dict) -> dict | None:
    spacings = sorted({float(c["s"]) for c in g.get("core_details", []) if c.get("s")})
    bar = entry.get("tie_bar")
    if not spacings and not bar:
        return None
    return {"bar": bar, "core_spacings_cm": spacings, "min_spacing_cm": min(spacings) if spacings else None}


def _tie_label(ties: dict | None) -> str:
    if not ties or not ties["bar"]:
        return ""
    return f"{ties['bar']} @ {ties['min_spacing_cm']:g} cm (mín.)" if ties["min_spacing_cm"] else ties["bar"]


def _max_dc(g: dict) -> float | None:
    values = [v for key in ("max_demand_capacity", "biaxial_demand_capacity") for v in (g.get(key) or {}).values()]
    return max(values) if values else None


def _bounds(groups: list[dict], stories: list[dict]) -> dict:
    pts = [(x, y) for g in groups if g["polygon"] for x, y in g["polygon"]]
    zs = [s["z_bottom"] for s in stories] + [s["z_top"] for s in stories]
    if not pts or not zs:
        return {"min": [0.0, 0.0, 0.0], "max": [0.0, 0.0, 0.0]}
    return {"min": [min(p[0] for p in pts), min(p[1] for p in pts), min(zs)],
            "max": [max(p[0] for p in pts), max(p[1] for p in pts), max(zs)]}

