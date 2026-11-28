"""P-M interaction diagrams as SVG: the engine's curves (nominal and φ) with every combination of
the group plotted on them. Pure drawing: the curve comes from placa-core (core.interaction) and the
demands are the ETABS rows embedded in the section file; nothing is computed here but the scaling
of coordinates onto the page.

    write_svg(section.json, out.svg, pier)      one diagram (strong axis, both moment signs)
    write_folder(design_dir)                    one SVG per designed group + index.html
"""

from __future__ import annotations

import html
import json
from pathlib import Path

from . import core

W, H, PAD = 720, 560, 64


def _forces(section: str, pier: str | None) -> list[dict]:
    from . import mcp_server as srv

    return srv._forces(section, pier)


def demand_points(rows: list[dict]) -> list[dict]:
    """ETABS rows (P negative in compression) as diagram points: Pu compression-positive, Mu = M3
    with the exported sign and its mirror, since the moment sign is the engineer's to confirm."""
    pts = []
    for f in rows:
        pu = -float(f["p"])
        for sign, mu in (("as_exported", float(f["m3"])), ("inverted", -float(f["m3"]))):
            pts.append({"pu": pu, "mu": mu, "sign": sign, "story": f.get("story"), "combo": f.get("combo"),
                        "location": f.get("location")})
    return pts


def svg(curve: dict, points: list[dict], title: str) -> str:
    design, nominal = curve["design"], curve["nominal"]
    ms = [m for m, _ in design + nominal] + [p["mu"] for p in points]
    ps = [p for _, p in design + nominal] + [p["pu"] for p in points]
    mx = max(abs(m) for m in ms) * 1.1 or 1.0
    pmin, pmax = min(ps + [0.0]), max(ps)
    span = (pmax - pmin) * 1.1 or 1.0
    pmin -= 0.05 * span

    def xy(m: float, p: float) -> tuple[float, float]:
        x = PAD + (m + mx) / (2 * mx) * (W - 2 * PAD)
        y = H - PAD - (p - pmin) / span * (H - 2 * PAD)
        return round(x, 2), round(y, 2)

    def path(pts: list[list[float]]) -> str:
        return " ".join(f"{'M' if i == 0 else 'L'}{x},{y}" for i, (x, y) in enumerate(xy(m, p) for m, p in pts)) + " Z"

    x0, y0 = xy(0, 0)
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" '
           'font-family="Segoe UI, Arial, sans-serif" font-size="12">',
           f'<rect width="{W}" height="{H}" fill="#fff"/>',
           f'<text x="{W / 2}" y="24" text-anchor="middle" font-size="15" font-weight="600">{html.escape(title)}</text>',
           f'<line x1="{PAD}" y1="{y0}" x2="{W - PAD}" y2="{y0}" stroke="#999"/>',
           f'<line x1="{x0}" y1="{PAD}" x2="{x0}" y2="{H - PAD}" stroke="#999"/>',
           f'<text x="{W - PAD}" y="{y0 - 6}" text-anchor="end" fill="#555">M3 (tonf·m)</text>',
           f'<text x="{x0 + 6}" y="{PAD - 8}" fill="#555">Pu (tonf, compresión +)</text>',
           f'<path d="{path(nominal)}" fill="none" stroke="#888" stroke-dasharray="6 4"/>',
           f'<path d="{path(design)}" fill="#1f6feb14" stroke="#1f6feb" stroke-width="2"/>']
    for p in points:
        x, y = xy(p["mu"], p["pu"])
        color = "#d1242f" if p["sign"] == "as_exported" else "#bf8700"
        tip = html.escape(f'{p["story"]} {p["combo"]} {p["location"]} · Pu {p["pu"]:.1f} t · Mu {p["mu"]:.1f} t·m ({p["sign"]})')
        out.append(f'<circle cx="{x}" cy="{y}" r="3" fill="{color}"><title>{tip}</title></circle>')
    ly = H - 22
    out += [f'<line x1="{PAD}" y1="{ly}" x2="{PAD + 24}" y2="{ly}" stroke="#1f6feb" stroke-width="2"/>',
            f'<text x="{PAD + 30}" y="{ly + 4}">φPn–φMn</text>',
            f'<line x1="{PAD + 110}" y1="{ly}" x2="{PAD + 134}" y2="{ly}" stroke="#888" stroke-dasharray="6 4"/>',
            f'<text x="{PAD + 140}" y="{ly + 4}">Pn–Mn</text>',
            f'<circle cx="{PAD + 210}" cy="{ly}" r="3" fill="#d1242f"/><text x="{PAD + 218}" y="{ly + 4}">Pu–Mu signo ETABS</text>',
            f'<circle cx="{PAD + 360}" cy="{ly}" r="3" fill="#bf8700"/><text x="{PAD + 368}" y="{ly + 4}">signo invertido</text>',
            "</svg>"]
    return "\n".join(out)


def write_svg(section: str, out: str, pier: str | None = None, title: str | None = None) -> dict:
    from . import mcp_server as srv

    wall = srv._wall(section)
    curve = core.interaction(wall, "strong")
    points = demand_points(_forces(section, pier))
    Path(out).write_text(svg(curve, points, title or Path(section).stem), encoding="utf-8")
    return {"path": str(out), "points": len(points), "phi_pn_max": curve["phi_pn_max"]}


def write_folder(design_dir: str) -> dict:
    """One diagram per designed group found in resultado_building.json / resultado_design.json."""
    root = Path(design_dir)
    res_file = next((root / n for n in ("resultado_building.json", "resultado_design.json") if (root / n).exists()), None)
    if res_file is None:
        raise ValueError(f"no hay resultado_building.json ni resultado_design.json en {root}")
    res = json.loads(res_file.read_text(encoding="utf-8"))
    piers = res["designed"] if "designed" in res else {res.get("pier", root.name): res}
    items = []
    for pier, info in piers.items():
        for g in info.get("groups", []):
            if not g.get("found"):
                continue
            stories = g.get("stories") or []
            stem = f"{pier}_{stories[0]}" if len(stories) == 1 else f"{pier}_{stories[0]}-{stories[-1]}"
            sec = next((p for p in (g.get("section"), root / pier / f"{stem}.json", root / f"{stem}.json")
                        if p and Path(p).exists()), None)
            if sec is None:
                continue
            out = Path(sec).with_name(f"diagrama_{stem}.svg")
            r = write_svg(str(sec), str(out), pier, g.get("title") or stem)
            items.append({"pier": pier, "title": g.get("title") or stem, **r})
    rows = "\n".join(f'<h2>{html.escape(i["title"])}</h2><img src="{Path(i["path"]).relative_to(root).as_posix()}">'
                     for i in items)
    index = root / "diagramas_interaccion.html"
    index.write_text(f'<!doctype html><meta charset="utf-8"><title>Diagramas de interacción</title>'
                     f'<body style="font-family:Segoe UI,Arial">{rows}</body>', encoding="utf-8")
    return {"index": str(index), "diagrams": items}
