"""Reader for CSiCOL .CDB files (plain text, nested `TYPE = ... / END TYPE = ...` blocks)."""

from __future__ import annotations

import re
from pathlib import Path

from .model import Wall

# CSiCOL uses US bar numbers; the office drawings use inches.
DESIGNATION = {"#3": '3/8"', "#4": '1/2"', "#5": '5/8"', "#6": '3/4"', "#8": '1"', "#11": '1 3/8"'}

_OPEN = re.compile(r"^\s*TYPE\s*=\s*(\w+)", re.I)
_CLOSE = re.compile(r"^\s*END\s*TYPE\s*=\s*(\w+)", re.I)
_KV = re.compile(r"^\s*([A-Za-z][\w ]*?)\s*=\s*(.*?)\s*$")


def read_cdb(path: str | Path) -> Wall:
    """Read the first cross-section of a CSiCOL file: outline, material and bars."""
    lines = Path(path).read_text(encoding="latin-1").splitlines()
    start = next((i for i, l in enumerate(lines) if (m := _OPEN.match(l)) and m[1] == "XSectionComposite"), None)
    if start is None:
        raise ValueError("no XSectionComposite block in CDB file")

    material: dict[str, float] = {}
    polygon: list[tuple[float, float]] = []
    bars: list[dict] = []
    rebar: dict[str, str] | None = None
    depth = 0
    i = start
    while i < len(lines):
        line = lines[i]
        if (m := _CLOSE.match(line)):
            depth -= 1
            if m[1] == "Rebar" and rebar is not None:
                bars.append(_bar(rebar))
                rebar = None
            if depth == 0:
                break
        elif (m := _OPEN.match(line)):
            depth += 1
            if m[1] == "Rebar":
                rebar = {}
        elif (m := _KV.match(line)):
            key, value = m[1].strip(), m[2]
            if rebar is not None:
                rebar[key] = value
            elif key == "ConcreteFc" and "fc" not in material:
                material["fc"] = float(value)
            elif key == "SteelFy" and "fy" not in material:
                material["fy"] = float(value)
            elif key == "Points" and not polygon:
                n = int(value)
                polygon = [tuple(map(float, lines[i + 1 + k].split()[:2])) for k in range(n)]
                i += n
        i += 1

    if not polygon or not bars or {"fc", "fy"} - material.keys():
        raise ValueError("incomplete section in CDB file (outline, bars or material missing)")
    return Wall(rects=polygon_to_rects(polygon), bars=bars, material=material, polygon=polygon)


def _bar(block: dict[str, str]) -> dict:
    desig = block.get("Desig", "")
    return {
        "x": float(block["Xo"]),
        "y": float(block["Yo"]),
        "area": float(block["Area"]) * float(block.get("Area Factor", 1)),
        "designation": DESIGNATION.get(desig, desig),
    }


def polygon_to_rects(polygon: list[tuple[float, float]]) -> list[dict]:
    """Split an orthogonal polygon into horizontal strips (exact for rectilinear outlines)."""
    edges = list(zip(polygon, polygon[1:] + polygon[:1]))
    if any(a[0] != b[0] and a[1] != b[1] for a, b in edges):
        raise ValueError("only orthogonal outlines are supported")
    verticals = [(a[0], min(a[1], b[1]), max(a[1], b[1])) for a, b in edges if a[0] == b[0]]
    ys = sorted({p[1] for p in polygon})
    rects = []
    for y0, y1 in zip(ys, ys[1:]):
        mid = (y0 + y1) / 2
        xs = sorted(x for x, lo, hi in verticals if lo < mid < hi)
        for x0, x1 in zip(xs[::2], xs[1::2]):
            rects.append({"x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0})
    return rects
