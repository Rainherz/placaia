"""SVG plan preview of the structural proposal (rooms, axes, walls, columns, beams, openings).

Pure drawing: it reads the architecture model and the proposal dictionary and writes one SVG of the
typical floor, for the presentation. Labels are in Spanish; metres on the plan, `SCALE` px per m.
"""

from __future__ import annotations

from pathlib import Path
from xml.sax.saxutils import escape

from .architecture import KIND_LABEL, Architecture
from .structuring import element_rect

SCALE = 40.0
MARGIN = 70.0
ROOM_FILL = {"dormitorio": "#dbe9f6", "sala": "#f7efd6", "cocina": "#f6dede", "bano": "#d9efe6", "lavanderia": "#e7e0f3"}
STRIP_FILL = "#e8ecef"
WALL_FILL = "#222831"
COLUMN_FILL = "#c0392b"
BEAM_STROKE = "#2e86c1"


def write_plan_svg(arch: Architecture, proposal: dict, out: str | Path, title: str | None = None) -> Path:
    fp = arch.footprint
    w_px = fp.width * SCALE + 2 * MARGIN + 200
    h_px = fp.height * SCALE + 2 * MARGIN + 40

    def X(x: float) -> float:
        return MARGIN + (x - fp.xmin) * SCALE

    def Y(y: float) -> float:
        return MARGIN + (fp.ymax - y) * SCALE

    def rect(r, fill: str, stroke: str = "none", sw: float = 1.0, extra: str = "") -> str:
        return (f'<rect x="{X(r.xmin):.1f}" y="{Y(r.ymax):.1f}" width="{r.width * SCALE:.1f}" '
                f'height="{r.height * SCALE:.1f}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}" {extra}/>')

    def text(x: float, y: float, s: str, size: float = 11, anchor: str = "middle", fill: str = "#222", weight: str = "normal") -> str:
        return (f'<text x="{x:.1f}" y="{y:.1f}" font-family="Arial, sans-serif" font-size="{size}" '
                f'text-anchor="{anchor}" fill="{fill}" font-weight="{weight}">{escape(s)}</text>')

    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{w_px:.0f}" height="{h_px:.0f}" '
             f'viewBox="0 0 {w_px:.0f} {h_px:.0f}">',
             f'<rect x="0" y="0" width="{w_px:.0f}" height="{h_px:.0f}" fill="#ffffff"/>']
    heading = title or "Planta típica: propuesta estructural (borrador para aprobación del ingeniero)"
    parts.append(text(MARGIN, 28, heading, 15, "start", weight="bold"))
    parts.append(rect(arch.strip, STRIP_FILL, "#9aa5ad", 1))
    for room in arch.rooms:
        for r in room.rects:
            parts.append(rect(r, ROOM_FILL[room.kind], "none"))
        parts.append("")
    for room in arch.rooms:
        for r in room.rects:
            parts.append(rect(r, "none", "#8a96a0", 0.8))
    for room in arch.rooms:
        big = max(room.rects, key=lambda q: q.area)
        label = KIND_LABEL[room.kind] if room.kind != "dormitorio" else room.name
        parts.append(text(X((big.xmin + big.xmax) / 2), Y((big.ymin + big.ymax) / 2) + 4, label, 10, fill="#555"))
    passage = arch.passage
    parts.append(rect(passage, "#7fb77e", "#2e7d32", 1, 'fill-opacity="0.25" stroke-dasharray="5 3"'))
    parts.append(f'<text transform="translate({X((passage.xmin + passage.xmax) / 2) + 4:.1f},{Y(arch.footprint.ymax / 2) - 60:.1f}) rotate(-90)" '
                 f'font-family="Arial, sans-serif" font-size="10" fill="#1b5e20" text-anchor="middle">Paso libre 1.20 m</text>')
    for r, label in ((arch.stair, "Escalera"), (arch.elevator, "Ascensor")):
        parts.append(rect(r, "#ffffff", "#444", 1.2, 'fill-opacity="0.6" stroke-dasharray="3 2"'))
        parts.append(text(X((r.xmin + r.xmax) / 2), Y((r.ymin + r.ymax) / 2) + 4, label, 10, fill="#333"))
    # axes
    for g in proposal["grids"]["x"]:
        parts.append(f'<line x1="{X(g["x_m"]):.1f}" y1="{MARGIN - 18:.1f}" x2="{X(g["x_m"]):.1f}" y2="{Y(fp.ymin) + 18:.1f}" '
                     'stroke="#b03a2e" stroke-width="0.7" stroke-dasharray="8 3 2 3"/>')
        parts.append(text(X(g["x_m"]), MARGIN - 22, g["label"], 12, fill="#b03a2e", weight="bold"))
        parts.append(text(X(g["x_m"]), Y(fp.ymin) + 32, f'{g["x_m"]:g}', 9, fill="#b03a2e"))
    for g in proposal["grids"]["y"]:
        parts.append(f'<line x1="{MARGIN - 18:.1f}" y1="{Y(g["y_m"]):.1f}" x2="{X(fp.xmax) + 18:.1f}" y2="{Y(g["y_m"]):.1f}" '
                     'stroke="#b03a2e" stroke-width="0.7" stroke-dasharray="8 3 2 3"/>')
        parts.append(text(MARGIN - 26, Y(g["y_m"]) + 4, g["label"], 12, fill="#b03a2e", weight="bold"))
        parts.append(text(X(fp.xmax) + 36, Y(g["y_m"]) + 4, f'{g["y_m"]:g}', 9, "start", fill="#b03a2e"))
    # elements: beams under, walls and columns over
    for b in proposal["beams"]:
        r = element_rect("beam", b)
        parts.append(rect(r, BEAM_STROKE, "none", 1, 'fill-opacity="0.35"'))
    for wl in proposal["walls"]:
        r = element_rect("wall", wl)
        parts.append(rect(r, WALL_FILL, "none", 1))
        parts.append(text(X((r.xmin + r.xmax) / 2) + (0 if r.width > r.height else 10), Y((r.ymin + r.ymax) / 2) + (-3 if r.width > r.height else 3),
                          wl["id"], 7, "middle" if r.width > r.height else "start", fill="#7a1f1f"))
    for c in proposal["columns"]:
        parts.append(rect(element_rect("column", c), COLUMN_FILL, "#7b241c", 0.8))
    parts.append(rect(fp, "none", "#000000", 1.6))
    # legend and density
    lx, ly = X(fp.xmax) + 70, MARGIN
    legend = [(WALL_FILL, "Placa (muro estructural)"), (COLUMN_FILL, "Columna"), (BEAM_STROKE, "Viga"),
              ("#7fb77e", "Paso libre 1.20 m")]
    for i, (col, name) in enumerate(legend):
        parts.append(f'<rect x="{lx:.1f}" y="{ly + i * 20:.1f}" width="14" height="14" fill="{col}"/>')
        parts.append(text(lx + 20, ly + i * 20 + 11, name, 11, "start"))
    d = proposal["checks"]["wall_density"]
    sl = proposal["slabs"]["t_m"]
    notes = [f'Densidad de muros X: {d["x"]["ratio"] * 100:.2f} %', f'Densidad de muros Y: {d["y"]["ratio"] * 100:.2f} %',
             f"Losa maciza {sl:.2f} m", f'{len(proposal["walls"])} placas, {len(proposal["columns"])} columnas',
             f'{len(proposal["beams"])} vigas', "Propuesta: la aprueba el ingeniero"]
    for i, n in enumerate(notes):
        parts.append(text(lx, ly + 110 + i * 16, n, 10.5, "start", fill="#333"))
    parts.append(text(MARGIN, h_px - 10, "Medidas en metros. Norte arriba. Origen en la esquina suroeste.", 10, "start", fill="#666"))
    parts.append("</svg>")
    out = Path(out)
    out.write_text("\n".join(p for p in parts if p), encoding="utf-8")
    return out
