"""Live AutoCAD adapter (Windows, AutoCAD 2025+ running). It only translates the engine's detail.

The detail is the same one `dxf.build_section` writes (centimetres). `plan` turns it into plain
drawing operations, scaled and moved to the insertion point; `draw` replays them through COM in
the active drawing, inside one undo group, on PLACAIA-* layers and with the user's dimstyle.
"""

from __future__ import annotations

import math

from . import dxf

LAYER_PREFIX = "PLACAIA-"


def plan(doc, origin: tuple[float, float], scale: float) -> list[dict]:
    """Drawing operations for an ezdxf detail, in drawing units: p' = origin + scale * p."""
    ox, oy = origin
    at = lambda p: (ox + scale * p[0], oy + scale * p[1])  # noqa: E731
    ops: list[dict] = []
    for e in doc.modelspace():
        layer = LAYER_PREFIX + e.dxf.layer
        t = e.dxftype()
        if t == "LWPOLYLINE":
            ops.append({"op": "polyline", "layer": layer, "points": [at(p) for p in e.get_points("xy")],
                        "closed": bool(e.closed)})
        elif t == "CIRCLE":
            ops.append({"op": "circle", "layer": layer, "center": at(e.dxf.center), "radius": scale * e.dxf.radius})
        elif t == "HATCH":
            for path in e.paths:
                for edge in getattr(path, "edges", ()):
                    if edge.EDGE_TYPE == "ArcEdge" and abs(edge.end_angle - edge.start_angle) >= 359.9:
                        ops.append({"op": "fill_circle", "layer": layer, "center": at(edge.center),
                                    "radius": scale * edge.radius})
        elif t == "DIMENSION":
            ops.append({"op": "dim", "layer": layer, "p1": at(e.dxf.defpoint2), "p2": at(e.dxf.defpoint3),
                        "line": at(e.dxf.defpoint), "angle": math.radians(e.dxf.get("angle", 0.0))})
        elif t == "TEXT":
            ops.append({"op": "text", "layer": layer, "text": e.dxf.text, "at": at(e.dxf.insert),
                        "height": scale * e.dxf.height})
    return ops


def connect():
    """Attach to the running AutoCAD and return its active document."""
    import win32com.client

    try:
        app = win32com.client.GetActiveObject("AutoCAD.Application")
    except Exception as e:  # pywintypes.com_error
        raise RuntimeError("AutoCAD no está abierto o no tiene un dibujo activo") from e
    try:
        return app.ActiveDocument
    except Exception:  # AutoCAD is on its start tab: open a new blank drawing to draw in
        try:
            return app.Documents.Add()
        except Exception as e:
            raise RuntimeError("AutoCAD no está abierto o no tiene un dibujo activo") from e


def free_origin(acad_doc, margin: float) -> tuple[float, float]:
    """A point to the right of everything already drawn, so the detail never overlaps the sheet."""
    lo, hi = acad_doc.GetVariable("EXTMIN"), acad_doc.GetVariable("EXTMAX")
    return (hi[0] + margin, lo[1]) if hi[0] > lo[0] else (0.0, 0.0)


def draw(acad_doc, ops: list[dict], dimstyle: str | None = None) -> dict:
    """Replay `ops` in the drawing as one undo step. Returns the handles created per kind."""
    import pythoncom
    from win32com.client import VARIANT

    pts = lambda *xy: VARIANT(pythoncom.VT_ARRAY | pythoncom.VT_R8, [float(v) for v in xy])  # noqa: E731
    p3 = lambda p: pts(p[0], p[1], 0.0)  # noqa: E731
    msp = acad_doc.ModelSpace
    colors = {**dxf.LAYERS, **{dxf.bar_layer(d): c for d, c in dxf.BAR_COLORS.items()}}
    for name in {o["layer"] for o in ops}:
        layer = acad_doc.Layers.Add(name)
        layer.Color = colors.get(name.removeprefix(LAYER_PREFIX), dxf.OTHER_BAR_COLOR if name.removeprefix(LAYER_PREFIX).startswith("ACERO_") else 7)
    if dimstyle:
        acad_doc.DimStyles.Item(dimstyle)  # raises if the template has no such style

    made: dict[str, list[str]] = {}
    acad_doc.StartUndoMark()
    try:
        for o in ops:
            k = o["op"]
            if k == "polyline":
                ent = msp.AddLightWeightPolyline(pts(*(c for p in o["points"] for c in p)))
                ent.Closed = o["closed"]
            elif k == "circle":
                ent = msp.AddCircle(p3(o["center"]), o["radius"])
            elif k == "fill_circle":
                ring = msp.AddCircle(p3(o["center"]), o["radius"])
                ent = msp.AddHatch(1, "SOLID", True)  # 1 = acHatchPatternTypePreDefined
                ent.AppendOuterLoop(VARIANT(pythoncom.VT_ARRAY | pythoncom.VT_DISPATCH, [ring]))
                ent.Evaluate()
                ring.Delete()
            elif k == "dim":
                ent = msp.AddDimRotated(p3(o["p1"]), p3(o["p2"]), p3(o["line"]), o["angle"])
                if dimstyle:
                    ent.StyleName = dimstyle
            elif k == "text":
                ent = msp.AddText(o["text"], p3(o["at"]), o["height"])
            else:
                continue
            ent.Layer = o["layer"]
            made.setdefault(k, []).append(ent.Handle)
    finally:
        acad_doc.EndUndoMark()
    acad_doc.Regen(1)  # acAllViewports
    return {k: len(v) for k, v in made.items()} | {"handles": [h for v in made.values() for h in v]}
