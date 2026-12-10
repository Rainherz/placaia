"""DXF writer for the wall reinforcement detail. Opens in AutoCAD, LibreCAD or any DXF viewer."""

from __future__ import annotations

from collections import Counter
from pathlib import Path

import ezdxf
from ezdxf.enums import TextEntityAlignment

from . import criterio as crit
from .model import REBAR, Wall

TEXT_H = 6.0  # cm in model space; ~2.5 mm when plotted at 1:25
LAYERS = {"CONCRETO": 7, "ESTRIBOS": 4, "COTAS": 3, "TEXTO": 7}
# AutoCAD colour (ACI) per commercial diameter, in the order of the app's palette (blue, yellow, orange,
# magenta, red, violet): distinct from the concrete (7), tie (4) and dimension (3) colours. The Rust writer
# (placa-io `dxf.rs`) uses the same ones.
BAR_COLORS = {'3/8"': 5, '1/2"': 2, '5/8"': 30, '3/4"': 6, '1"': 1, '1 3/8"': 190}
OTHER_BAR_COLOR = 8  # grey, for a designation without an assigned colour
ORDINAL = {1: "er", 2: "do", 3: "er", 4: "to", 5: "to", 6: "to", 7: "mo", 8: "vo", 9: "no", 10: "mo"}


def bar_layer(designation: str) -> str:
    """Layer of the bars of one diameter: ACERO_5-8 for 5/8", ACERO_1 for 1", ACERO_1-3-8 for 1 3/8"."""
    return "ACERO_" + designation.strip().rstrip('"').replace("/", "-").replace(" ", "-")


def bar_color(designation: str) -> int:
    return BAR_COLORS.get(designation.strip(), OTHER_BAR_COLOR)


def write_section(wall: Wall, out: str | Path, name: str, title: str | None = None, ties: dict | list | None = None,
                  required: dict | None = None) -> Path:
    """Write the section detail (see `build_section`) to a DXF file."""
    out = Path(out)
    build_section(wall, name, title=title, ties=ties, required=required).saveas(out)
    return out


def level_title(name: str, stories: list[str]) -> str:
    """'PLACA P1 (1er @ 6to NIVEL)' from story names like N1..N6 (as in the office drawings)."""
    import re

    nums = sorted(int(m.group(1)) for s in stories if (m := re.search(r"(\d+)$", s.strip())))  # N3, Story3, Piso 3
    if not nums:
        return f"PLACA {name}"
    nivel = lambda n: f"{n}{ORDINAL.get(n, 'vo')}"  # noqa: E731  11vo, 12vo, ...
    span = nivel(nums[0]) if nums[0] == nums[-1] else f"{nivel(nums[0])} @ {nivel(nums[-1])}"
    return f"PLACA {name} ({span} NIVEL)"


def build_section(wall: Wall, name: str, title: str | None = None, ties: dict | list | None = None,
                  offset: tuple[float, float] = (0.0, 0.0), doc=None, required: dict | None = None):
    """Draw the section in plan (wall length along X, cm), with bars, confined cores, callouts,
    dimensions and a bar schedule. `ties` = {"bar": '3/8"', "spacing": cm} labels the core ties;
    the spacing comes from the engine (design_confinement), never from the drawing.
    `offset` moves the whole detail (cm) and `doc` adds it to an existing drawing, so several details
    can share one sheet side by side. Bars go on one layer per diameter (`bar_layer`), each with its colour, and
    every confined core is dimensioned along the wall with its length in cm; `required` = {"low": cm, "high": cm}
    adds the boundary length the E.060 check asks for ('Lb req') next to the core at that end."""
    if doc is None:
        doc = ezdxf.new("R2010", setup=True)
        doc.header["$INSUNITS"] = 5  # centimetres
    for layer, color in LAYERS.items():
        if layer not in doc.layers:
            doc.layers.add(layer, color=color)
    for d in sorted({b["designation"] for b in wall.bars}):
        if bar_layer(d) not in doc.layers:
            doc.layers.add(bar_layer(d), color=bar_color(d))
    msp = doc.modelspace()
    dx, dy = offset

    width = max(x for x, _ in wall.polygon)
    # Rotate the CSiCOL frame by -90° so the wall lies horizontally: (x, y) -> (y, width - x).
    to_plan = lambda x, y: (y + dx, width - x + dy)  # noqa: E731

    msp.add_lwpolyline([to_plan(x, y) for x, y in wall.polygon], close=True, dxfattribs={"layer": "CONCRETO"})

    for b in wall.bars:
        centre = to_plan(b["x"], b["y"])
        radius = REBAR.get(b["designation"], (2 * (b["area"] / 3.1416) ** 0.5, b["area"]))[0] / 2
        layer = bar_layer(b["designation"])
        msp.add_circle(centre, radius, dxfattribs={"layer": layer})
        hatch = msp.add_hatch(color=bar_color(b["designation"]), dxfattribs={"layer": layer})
        hatch.paths.add_edge_path().add_arc(centre, radius, 0, 360)

    _cores(msp, wall, to_plan, ties)
    _dimensions(msp, wall, to_plan, dx)
    _core_dimensions(msp, wall, to_plan, required or {})
    _schedule(msp, wall, title or f"PLACA {name}", origin=(dx, dy - 90.0))
    return doc


def _cores(msp, wall: Wall, to_plan, ties: dict | None) -> None:
    """One closed tie per confined core, inside its bars, and a callout such as
    '16Ø1" + []Ø3/8" @ .10' (bar count taken from the bars inside the core). A core whose wall end needs
    no special boundary element is labelled '(estribos ord.)' with its ordinary tie (hoop only), or
    '(sin confinamiento)' and no tie when only the web's horizontal bars apply."""
    for k, c in enumerate(wall.cores):
        t = ties[k] if isinstance(ties, list) else ties  # one tie per core, or the same for all
        tie_d = REBAR[t["bar"]][0] if t else REBAR['3/8"'][0]
        kind = (t or {}).get("detail", "special")
        x0, y0, x1, y1 = c["x"], c["y"], c["x"] + c["w"], c["y"] + c["h"]
        inside = [b for b in wall.bars if x0 <= b["x"] <= x1 and y0 <= b["y"] <= y1]
        if not inside:
            continue
        r_bar = max(REBAR.get(b["designation"], (0.0, 0.0))[0] for b in inside) / 2
        gap = min(min(b["x"] - x0, x1 - b["x"], b["y"] - y0, y1 - b["y"]) for b in inside)
        inset = max(gap - r_bar - tie_d / 2, 0.5)
        corners = [(x0 + inset, y0 + inset), (x1 - inset, y0 + inset), (x1 - inset, y1 - inset), (x0 + inset, y1 - inset)]
        if kind != "none":
            msp.add_lwpolyline([to_plan(*p) for p in corners], close=True, dxfattribs={"layer": "ESTRIBOS"})
        for a, b in (t or {}).get("crossties", []):  # one-leg crossties between the two layers
            msp.add_lwpolyline([to_plan(*a), to_plan(*b)], close=False, dxfattribs={"layer": "ESTRIBOS"})
        counts = Counter(b["designation"] for b in inside)
        label = " + ".join(f"{n}Ø{d}" for d, n in sorted(counts.items(), key=lambda kv: -REBAR.get(kv[0], (0, 0))[0]))
        if kind == "none":
            label += " (sin confinamiento)"
        elif t and wall.criterio == "ingeniero":
            # The engineer's notation (CRIT-03-§3): 1 []Ø3/8"@.10, crossties as extra legs, no spaces around @.
            n_cross = len(t.get("crossties", []))
            label += f" + 1 []Ø{t['bar']}" + (f" + {n_cross}Ø{t['bar']}" if n_cross else "")
            label += f"@{crit.tie_label(t['spacing'])}"
            if kind == "ordinary":
                label += " (estribos ord.)"
        elif t:
            n_cross = len(t.get("crossties", []))
            label += f" + []Ø{t['bar']}" + (f" + {n_cross} tr Ø{t['bar']}" if n_cross else "")
            label += f" @ {t['spacing'] / 100:.2f}".replace("0.", ".", 1)
            if kind == "ordinary":
                label += " (estribos ord.)"
        px = [to_plan(*p) for p in corners]
        cx = sum(p[0] for p in px) / 4
        top = max(p[1] for p in px)
        msp.add_text(label, height=TEXT_H * 0.8, dxfattribs={"layer": "TEXTO"}).set_placement(
            (cx, top + 8 + (k % 2) * TEXT_H * 1.2), align=TextEntityAlignment.BOTTOM_CENTER
        )


def _dimensions(msp, wall: Wall, to_plan, dx: float = 0.0) -> None:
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
        s0, s1 = r["y"] + dx, r["y"] + r["h"] + dx  # strip extent along plan X
        at = x0 - gap if s0 <= x0 else x1 + gap if s1 >= x1 else (s0 + s1) / 2
        xe = s0 if s0 <= x0 else s1 if s1 >= x1 else at  # extension lines start at the wall edge
        ay, by = to_plan(r["x"], r["y"])[1], to_plan(r["x"] + r["w"], r["y"])[1]
        msp.add_linear_dim(
            base=(at, 0), p1=(xe, ay), p2=(xe, by), angle=90, dimstyle="EZDXF", override=style, dxfattribs=attrs
        ).render()


def _core_dimensions(msp, wall: Wall, to_plan, required: dict) -> None:
    """Length of each confined core along the wall, above it, in cm, plus the length the boundary check
    requires at that end when it is known. The low end is the core nearer the origin of the wall's length."""
    if not wall.cores:
        return
    attrs = {"layer": "COTAS"}
    style = {"dimtxt": TEXT_H, "dimlfac": 1.0, "dimasz": TEXT_H * 0.6, "dimexo": 2.0, "dimexe": 2.0, "dimgap": 1.5, "dimdec": 2, "dimzin": 8}
    top = max(to_plan(x, y)[1] for x, y in wall.polygon)
    mid = sum(y for _, y in wall.polygon) / len(wall.polygon)
    for c in wall.cores:
        a, b = c["y"], c["y"] + c["h"]
        (xa, _), (xb, _) = to_plan(0, a), to_plan(0, b)
        msp.add_linear_dim(base=(0, top + 30), p1=(xa, top), p2=(xb, top), dimstyle="EZDXF", override=style,
                           dxfattribs=attrs).render()
        need = required.get("low" if (a + b) / 2 < mid else "high")
        if need is not None:
            msp.add_text(f"Lb req = {need:.0f} cm", height=TEXT_H * 0.8, dxfattribs=attrs).set_placement(
                ((xa + xb) / 2, top + 30 + TEXT_H * 2.4), align=TextEntityAlignment.BOTTOM_CENTER)


def _schedule(msp, wall: Wall, title: str, origin: tuple[float, float]) -> None:
    x, y = origin
    rho = wall.steel_area / wall.concrete_area
    lines = [
        (title, TEXT_H * 1.6),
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
