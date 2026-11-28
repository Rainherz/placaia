"""DXF writer for the wall reinforcement detail. Opens in AutoCAD, LibreCAD or any DXF viewer."""

from __future__ import annotations

from collections import Counter
from pathlib import Path

import ezdxf
from ezdxf.enums import TextEntityAlignment

from .model import REBAR, Wall

TEXT_H = 6.0  # cm in model space; ~2.5 mm when plotted at 1:25
LAYERS = {"CONCRETO": 7, "ACERO": 1, "COTAS": 3, "TEXTO": 7}


def write_section(wall: Wall, out: str | Path, name: str) -> Path:
    """Draw the section in plan (wall length along X), with bars, dimensions and a bar schedule."""
    doc = ezdxf.new("R2010", setup=True)
    doc.header["$INSUNITS"] = 5  # centimetres
    for layer, color in LAYERS.items():
        doc.layers.add(layer, color=color)
    msp = doc.modelspace()

    width = max(x for x, _ in wall.polygon)
    # Rotate the CSiCOL frame by -90° so the wall lies horizontally: (x, y) -> (y, width - x).
    to_plan = lambda x, y: (y, width - x)  # noqa: E731

    msp.add_lwpolyline([to_plan(x, y) for x, y in wall.polygon], close=True, dxfattribs={"layer": "CONCRETO"})

    for b in wall.bars:
        centre = to_plan(b["x"], b["y"])
        radius = REBAR.get(b["designation"], (2 * (b["area"] / 3.1416) ** 0.5, b["area"]))[0] / 2
        msp.add_circle(centre, radius, dxfattribs={"layer": "ACERO"})
        hatch = msp.add_hatch(color=1, dxfattribs={"layer": "ACERO"})
        hatch.paths.add_edge_path().add_arc(centre, radius, 0, 360)

    _dimensions(msp, wall, to_plan)
    _schedule(msp, wall, name, origin=(0.0, -90.0))

    out = Path(out)
    doc.saveas(out)
    return out


def _dimensions(msp, wall: Wall, to_plan) -> None:
    attrs = {"layer": "COTAS"}
    style = {"dimtxt": TEXT_H, "dimlfac": 1.0, "dimasz": TEXT_H * 0.6, "dimexo": 2.0, "dimexe": 2.0, "dimgap": 1.5, "dimdec": 2, "dimzin": 8}
    xs = [to_plan(x, y)[0] for x, y in wall.polygon]
    ys = [to_plan(x, y)[1] for x, y in wall.polygon]
    x0, x1, y0 = min(xs), max(xs), min(ys)
    msp.add_linear_dim(
        base=(0, y0 - 30), p1=(x0, y0), p2=(x1, y0), dimstyle="EZDXF", override=style, dxfattribs=attrs
    ).render()
    # One thickness dimension per strip (flanges and web); end strips are dimensioned outside the wall.
    gap = 25.0
    for r in wall.rects:
        s0, s1 = r["y"], r["y"] + r["h"]  # strip extent along plan X
        at = x0 - gap if s0 <= x0 else x1 + gap if s1 >= x1 else (s0 + s1) / 2
        xe = s0 if s0 <= x0 else s1 if s1 >= x1 else at  # extension lines start at the wall edge
        ay, by = to_plan(r["x"], r["y"])[1], to_plan(r["x"] + r["w"], r["y"])[1]
        msp.add_linear_dim(
            base=(at, 0), p1=(xe, ay), p2=(xe, by), angle=90, dimstyle="EZDXF", override=style, dxfattribs=attrs
        ).render()


def _schedule(msp, wall: Wall, name: str, origin: tuple[float, float]) -> None:
    x, y = origin
    rho = wall.steel_area / wall.concrete_area
    lines = [
        (f"PLACA {name}", TEXT_H * 1.6),
        (f"f'c = {wall.material['fc']:.0f} kg/cm²   fy = {wall.material['fy']:.0f} kg/cm²", TEXT_H),
    ]
    counts = Counter(b["designation"] for b in wall.bars)
    for desig, n in sorted(counts.items(), key=lambda kv: -REBAR.get(kv[0], (0, 0))[0]):
        lines.append((f"{n} Ø{desig}", TEXT_H))
    lines.append((f"As = {wall.steel_area:.1f} cm²   ρ = {rho * 100:.2f} %", TEXT_H))
    for text, h in lines:
        msp.add_text(text, height=h, dxfattribs={"layer": "TEXTO"}).set_placement(
            (x, y), align=TextEntityAlignment.LEFT
        )
        y -= h * 1.8
