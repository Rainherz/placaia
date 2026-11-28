"""Deterministic, rule-based structural proposal for the Desafío 2 building (not an LLM).

`propose(arch)` turns the architecture (zones + rooms, see `architecture.py`) into a
`placaia-proposal/1` dictionary (docs/propuesta-estructural.md). It only PROPOSES: the engineer
reviews and approves it before an ETABS model or drawings are generated.

Rules of the layout (each one is justified in the `reason` of the elements and in `assumptions`):
  * Members sit on room boundaries and facades. Facade and common-strip members lie inside the
    gross rectangle of the apartments, with their outer face flush with the architectural
    boundary (axis offset d = half the widest member), so the footprint, the 1.20 m free passage
    and the stair / elevator reserves stay clear.
  * Shear walls (placas) go only on walls assumed blind: bedroom dividers, the party wall between
    the north and south apartments, kitchen and wet-core partitions, the stair side and a
    C-shaped elevator core. They never cross a bedroom, a living room or an entrance door.
  * Columns stand at beam intersections and beam ends where no wall is present; beams run on the
    same boundaries between columns and walls and never cross the free passage.
  * Every design number (slab thickness, beam depth, wall thickness, column section, wall
    density) comes from placa-core through `placaia._core` (see ENGINE_SHAPES); this module only
    gathers geometry, tributary areas and loads from the architecture.

ENGINE_SHAPES documents the JSON each binding must accept and return (matches the serde types of
crates/placa-core/src/predim.rs). The bindings are imported lazily so tests can monkeypatch them.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from .architecture import Architecture, Rect

CONTRACT = "placaia-proposal/1"
STEP_M = 0.05  # raster step for tributary areas
WALL_MARGIN_M = 0.05  # added to the engine minimum wall thickness (assumption)
BEAM_B0_M = 0.25  # first guess of the beam width, replaced by the engine result
DOOR_CLEARANCE_M = 0.10  # wall stays this far from the estimated door edges
TARGET_DENSITY = 0.01  # default wall density target per direction (orientative, not normative)

ENGINE_SHAPES = {
    "predim_slab": {
        "in": {"ln_m": 5.75, "support": "one_way | two_way_edge | two_way_continuous", "min_t_m": 0.12},
        "out": {"divisor": 30.0, "t_raw_m": 0.1917, "t_m": 0.20, "articles": ["{code, description, verified, reference}"]},
    },
    "predim_beam": {
        "in": {"ln_m": 4.25, "support": "simple | continuous", "min_b_m": 0.25},
        "out": {"divisor": 12.0, "h_raw_m": 0.354, "h_m": 0.40, "b_m": 0.25, "b_over_h": 0.625, "articles": ["..."]},
    },
    "predim_wall": {
        "in": {"hn_m": 2.8, "min_t_m": 0.15},
        "out": {"t_min_m": 0.15, "t_m": 0.15, "governing": "absolute | height", "articles": ["..."]},
    },
    "wall_density": {
        "in": {"floor_area_m2": 360.0, "walls": [{"length_m": 5.675, "t_m": 0.2}], "target_ratio": 0.01},
        "out": {"area_m2": 5.12, "ratio": 0.0142, "target_ratio": 0.01, "meets": True, "articles": ["..."]},
    },
    "predim_column": {
        "in": {"trib_area_m2": 12.0, "n_stories": 4, "slab_t_m": 0.2, "gamma_kn_m3": 24.0, "sdl_kn_m2": 2.25,
               "live_kn_m2": 2.0, "live_roof_kn_m2": 1.0, "fc_mpa": 28.0,
               "factor": 0.45, "b_min_m": 0.25, "dead_allowance": 1.10, "aspect": 1.0},
        "out": {"p_kn": 450.0, "ag_required_m2": 0.036, "b_m": 0.25, "h_m": 0.25, "ag_provided_m2": 0.0625,
                "articles": ["..."]},
    },
}


def _engine(name: str, payload: dict) -> dict:
    """Call a placa-core binding with JSON in / JSON out. Imported lazily."""
    from placaia import _core

    fn = getattr(_core, name, None)
    if fn is None:
        raise RuntimeError(
            f"El motor placa-core todavía no expone `placaia._core.{name}`: falta el binding. "
            f"Forma esperada: {json.dumps(ENGINE_SHAPES[name], ensure_ascii=False)}")
    return json.loads(fn(json.dumps(payload)))


def _r(x: float) -> float:
    return round(float(x) + 0.0, 4)


# ---------------------------------------------------------------- element geometry
def element_rect(kind: str, el: dict) -> Rect:
    """Plan footprint of a proposal element (wall / beam: axis segment times thickness)."""
    if kind == "column":
        return Rect(el["x_m"] - el["b_m"] / 2, el["x_m"] + el["b_m"] / 2,
                    el["y_m"] - el["h_m"] / 2, el["y_m"] + el["h_m"] / 2)
    t = el["t_m"] if kind == "wall" else el["b_m"]
    x0, x1 = sorted((el["x1_m"], el["x2_m"]))
    y0, y1 = sorted((el["y1_m"], el["y2_m"]))
    if abs(el["y1_m"] - el["y2_m"]) < 1e-9:
        return Rect(x0, x1, y0 - t / 2, y0 + t / 2)
    return Rect(x0 - t / 2, x0 + t / 2, y0, y1)


# ---------------------------------------------------------------- layout
@dataclass
class _Line:
    orient: str  # "x": runs along x at y = c; "y": runs along y at x = c
    c: float
    a: float
    b: float
    tag: str

    def key(self):
        return (self.orient, round(self.c, 6), self.tag)

    def rect(self, t: float) -> Rect:
        if self.orient == "x":
            return Rect(self.a, self.b, self.c - t / 2, self.c + t / 2)
        return Rect(self.c - t / 2, self.c + t / 2, self.a, self.b)

    def point(self, s: float, c: float | None = None) -> tuple[float, float]:
        c = self.c if c is None else c
        return (s, c) if self.orient == "x" else (c, s)

    @property
    def length(self) -> float:
        return self.b - self.a


def _mirror(line: _Line, width: float, length: float, fx: bool, fy: bool) -> _Line:
    if line.orient == "x":
        c = length - line.c if fy else line.c
        a, b = (width - line.b, width - line.a) if fx else (line.a, line.b)
    else:
        c = width - line.c if fx else line.c
        a, b = (length - line.b, length - line.a) if fy else (line.a, line.b)
    return _Line(line.orient, c, a, b, line.tag)


def _merge(lines: list[_Line]) -> list[_Line]:
    out: list[_Line] = []
    for ln in sorted(lines, key=lambda q: (q.orient, round(q.c, 6), q.tag, q.a, q.b)):
        prev = out[-1] if out else None
        if prev and prev.key() == ln.key() and ln.a <= prev.b + 1e-6:
            prev.b = max(prev.b, ln.b)
        else:
            out.append(_Line(ln.orient, ln.c, ln.a, ln.b, ln.tag))
    return out


def _quadrants(lines: list[_Line], width: float, length: float) -> list[_Line]:
    out = []
    for fx in (False, True):
        for fy in (False, True):
            out += [_mirror(q, width, length, fx, fy) for q in lines]
    return _merge(out)


def _plan_parameters(arch: Architecture) -> dict:
    fp, strip = arch.footprint, arch.strip
    sw = next(z for z in arch.apartments if z.rect.xmin <= fp.xmin + 1e-9 and z.rect.ymin <= fp.ymin + 1e-9)

    def room(key: str) -> Rect:
        return next(r for r in arch.rooms if r.id == f"{sw.id}-{key}").rects[0]

    d1, kitchen, bath = room("D1"), room("CO"), room("BA")
    door_top = max(d.ymax for d in arch.doors if d.ymax < sw.rect.ymax)
    return {
        "fp": fp, "strip": strip, "width": fp.xmax + fp.xmin, "length": fp.ymax + fp.ymin,
        "x_div": d1.xmax, "y_bed": d1.ymax, "x_k": kitchen.xmax, "y_k": kitchen.ymin,
        "y_w": bath.ymin, "y_mid": sw.rect.ymax, "y_a": door_top + DOOR_CLEARANCE_M,
    }


def _build_layout(arch: Architecture, d: float, t: float):
    """Walls and beam lines (axis segments, member axes already offset by `d`) of the proposal."""
    p = _plan_parameters(arch)
    fp, strip, W, L = p["fp"], p["strip"], p["width"], p["length"]
    xw, xp1, ys = fp.xmin + d, strip.xmin - d, fp.ymin + d
    e = arch.elevator
    sw_walls = [
        _Line("y", p["x_div"], fp.ymin, p["y_bed"], "divisor"),
        _Line("x", p["y_k"], fp.xmin, p["x_k"], "cocina"),
        _Line("y", p["x_k"], p["y_w"], p["y_mid"], "humedo"),
        _Line("x", p["y_mid"], fp.xmin, xp1, "medianero"),
        _Line("y", xp1, p["y_a"], p["y_mid"], "escalera"),
    ]
    sw_beams = [
        _Line("y", xw, ys, p["y_mid"], "viga"),
        _Line("y", xp1, ys, p["y_mid"], "viga"),
        _Line("x", ys, xw, xp1, "viga"),
        _Line("x", p["y_bed"], xw, xp1, "viga"),
        _Line("y", p["x_k"], p["y_k"], p["y_w"], "viga"),
        _Line("x", p["y_w"], p["x_k"], xp1, "viga"),
    ]
    walls = _quadrants(sw_walls, W, L)
    beams = _quadrants(sw_beams, W, L)
    # C-shaped elevator core (open to the east, towards the passage): the walls hug the reserve
    ys_core, yn_core = e.ymin - t / 2, e.ymax + t / 2
    walls += [
        _Line("x", ys_core, xp1, e.xmax, "ascensor"),
        _Line("x", yn_core, xp1, e.xmax, "ascensor"),
        _Line("y", xp1, ys_core, yn_core, "ascensor"),
    ]
    walls.sort(key=lambda q: (q.orient, round(q.c, 6), q.a))
    beams.sort(key=lambda q: (q.orient, round(q.c, 6), q.a))
    return walls, beams, p


def _supports(line: _Line, beams: list[_Line], walls: list[_Line], t: float):
    """Support points along a beam line: its ends, crossings with other beam lines and with walls,
    and the ends of walls lying on the same axis. Returns (sorted points, collinear wall spans)."""
    tol = 1e-6
    pts = {round(line.a, 6), round(line.b, 6)}
    covered = []
    for o in beams:
        if o.orient != line.orient and line.a - tol <= o.c <= line.b + tol and o.a - tol <= line.c <= o.b + tol:
            pts.add(round(o.c, 6))
    for w in walls:
        if w.orient != line.orient:
            if line.a - tol <= w.c <= line.b + tol and w.a - t / 2 - tol <= line.c <= w.b + t / 2 + tol:
                pts.add(round(w.c, 6))
        elif abs(w.c - line.c) <= tol:
            for s in (w.a, w.b):
                if line.a + tol < s < line.b - tol:
                    pts.add(round(s, 6))
            covered.append((w.a, w.b))
    return sorted(pts), covered


def _split_beams(beam_lines: list[_Line], walls: list[_Line], t: float) -> list[tuple[_Line, float, float]]:
    pieces = []
    for ln in beam_lines:
        pts, covered = _supports(ln, beam_lines, walls, t)
        for s0, s1 in zip(pts, pts[1:]):
            if s1 - s0 < 1e-6:
                continue
            mid = (s0 + s1) / 2
            if any(a - 1e-6 <= mid <= b + 1e-6 for a, b in covered):
                continue
            pieces.append((ln, s0, s1))
    return pieces


def _column_points(beam_lines: list[_Line], wall_rects: list[Rect]) -> list[tuple[float, float]]:
    cand = set()
    for ln in beam_lines:
        for s in (ln.a, ln.b):
            cand.add(tuple(round(v, 6) for v in ln.point(s)))
    for h in (q for q in beam_lines if q.orient == "x"):
        for v in (q for q in beam_lines if q.orient == "y"):
            if h.a - 1e-6 <= v.c <= h.b + 1e-6 and v.a - 1e-6 <= h.c <= v.b + 1e-6:
                cand.add((round(v.c, 6), round(h.c, 6)))

    def in_wall(x, y):
        return any(r.xmin - 1e-6 <= x <= r.xmax + 1e-6 and r.ymin - 1e-6 <= y <= r.ymax + 1e-6 for r in wall_rects)

    return sorted(pt for pt in cand if not in_wall(*pt))


# ---------------------------------------------------------------- tributary areas
def _tributary_areas(arch: Architecture, columns: list[tuple[float, float]], walls: list[_Line]) -> list[float]:
    """Area of the floor closest to each column (Voronoi on the raster) among all vertical
    supports (columns as points, walls as axis segments); stair and elevator openings excluded."""
    import numpy as np

    fp = arch.footprint
    xs = np.arange(fp.xmin + STEP_M / 2, fp.xmax, STEP_M)
    ys = np.arange(fp.ymin + STEP_M / 2, fp.ymax, STEP_M)
    gx, gy = np.meshgrid(xs, ys)
    live = np.ones_like(gx, dtype=bool)
    for op in (arch.stair, arch.elevator):
        live &= ~((gx > op.xmin) & (gx < op.xmax) & (gy > op.ymin) & (gy < op.ymax))
    dists = []
    for cx, cy in columns:
        dists.append(np.hypot(gx - cx, gy - cy))
    for w in walls:
        if w.orient == "x":
            nearest = np.clip(gx, w.a, w.b)
            dists.append(np.hypot(gx - nearest, gy - w.c))
        else:
            nearest = np.clip(gy, w.a, w.b)
            dists.append(np.hypot(gx - w.c, gy - nearest))
    owner = np.argmin(np.stack(dists), axis=0)
    owner = np.where(live, owner, -1)
    return [float((owner == i).sum()) * STEP_M * STEP_M for i in range(len(columns))]


# ---------------------------------------------------------------- panels and slab
def _cut(c: float, side: str, axis: str, b: float, arch: Architecture) -> float:
    """Part of the beam width b that lies inside a panel whose `side` edge is at c."""
    fp, strip = arch.footprint, arch.strip
    if axis == "y":
        return b if (side == "lo" and abs(c - fp.ymin) < 1e-9) or (side == "hi" and abs(c - fp.ymax) < 1e-9) else b / 2
    if side == "lo":
        if abs(c - fp.xmin) < 1e-9 or abs(c - strip.xmax) < 1e-9:
            return b
        return 0.0 if abs(c - strip.xmin) < 1e-9 else b / 2
    if abs(c - fp.xmax) < 1e-9 or abs(c - strip.xmin) < 1e-9:
        return b
    return 0.0 if abs(c - strip.xmax) < 1e-9 else b / 2


def _panels(arch: Architecture, b: float) -> list[tuple[float, str]]:
    """(ln, support) of every slab panel: each room's bounding box and the common strip. Two-way
    panels (long/short <= 2) use their longest clear span; the others are one-way on the short one."""
    out = set()
    boxes = [r.bbox for r in arch.rooms] + [arch.strip]
    for bx in boxes:
        lx = bx.width - _cut(bx.xmin, "lo", "x", b, arch) - _cut(bx.xmax, "hi", "x", b, arch)
        ly = bx.height - _cut(bx.ymin, "lo", "y", b, arch) - _cut(bx.ymax, "hi", "y", b, arch)
        long_, short = max(lx, ly), min(lx, ly)
        if long_ / short <= 2.0:
            out.add((round(long_, 6), "two_way_edge"))
        else:
            out.add((round(short, 6), "one_way"))
    return sorted(out)


# ---------------------------------------------------------------- proposal
def _materials(data: dict) -> tuple[dict, dict]:
    val = {(m["material"], m["propiedad"]): m["valor"] for m in data["materiales"]}
    concrete = {"fc_MPa": val[("Concreto", "f_c")], "E_MPa": val[("Concreto", "E")],
                "gamma_kN_m3": val[("Concreto", "Peso específico")], "poisson": val[("Concreto", "Poisson")]}
    steel = {"fy_MPa": val[("Acero", "fy")], "E_MPa": val[("Acero", "E")]}
    return concrete, steel


def _loads(data: dict) -> dict:
    v = {c["concepto"]: c["valor"] for c in data["cargas"]}
    return {"dead_kN_m2": {"acabados": v["Acabados"], "tabiqueria": v["Tabiquería equivalente"],
                           "instalaciones": v["Instalaciones"]},
            "live_kN_m2": {"tipico": v["Uso residencial"], "cubierta": v["Cubierta no transitable"]}}


def _piers(wall_rects: list[Rect], orients: list[str]) -> list[str]:
    n = len(wall_rects)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(n):
        for j in range(i + 1, n):
            if wall_rects[i].overlaps(wall_rects[j], -1e-6):
                parent[find(j)] = find(i)
    groups: dict[int, list[int]] = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(i)
    names = [""] * n
    counters = {"PX": 0, "PY": 0, "PM": 0}
    for root in sorted(groups, key=lambda r: min(groups[r])):
        kinds = {orients[i] for i in groups[root]}
        prefix = "PX" if kinds == {"x"} else "PY" if kinds == {"y"} else "PM"
        counters[prefix] += 1
        for i in groups[root]:
            names[i] = f"{prefix}{counters[prefix]}"
    return names


WALL_REASON = {
    "divisor": "muro ciego entre Dorm. 1 y Dorm. 2 (eje x={c:.2f} m, y {a:.2f}-{b:.2f} m): sin vanos, rigidiza en Y el extremo del edificio",
    "cocina": "tabique de cocina hacia la sala (eje y={c:.2f} m, x {a:.2f}-{b:.2f} m): se supone ciego; coordinar con arquitectura",
    "humedo": "muro del núcleo húmedo entre cocina y baño (eje x={c:.2f} m, y {a:.2f}-{b:.2f} m), cruza el medianero y forma una T",
    "medianero": "muro medianero entre departamentos norte y sur (eje y={c:.2f} m, x {a:.2f}-{b:.2f} m): cocina con cocina y baño con baño, sin puertas",
    "escalera": "muro lateral de la escalera y medianero con cocina/baño (eje x={c:.2f} m, y {a:.2f}-{b:.2f} m), fuera de las puertas de acceso",
    "ascensor": "muro del núcleo del ascensor en C, cara a ras de la reserva (eje {ax}={c:.2f} m, {span} {a:.2f}-{b:.2f} m)",
}


def propose(arch: Architecture, target_density: float = TARGET_DENSITY, project: str | None = None) -> dict:
    """Build the proposal. The engine bindings listed in ENGINE_SHAPES must be importable."""
    data = arch.json_data
    concrete, steel = _materials(data)
    loads = _loads(data)
    stories = [{"name": lv["name"], "z_bottom_m": lv["z_bottom_m"], "z_top_m": lv["z_top_m"]} for lv in arch.levels]
    names = [s["name"] for s in stories]
    n_st = len(names)
    sdl = sum(loads["dead_kN_m2"].values())
    live, live_roof = loads["live_kN_m2"]["tipico"], loads["live_kN_m2"]["cubierta"]
    articles: dict[str, dict] = {}

    def run(name: str, payload: dict) -> dict:
        res = _engine(name, payload)
        for a in res.get("articles", []):
            articles[a["code"]] = a
        return res

    b_beam, d = BEAM_B0_M, BEAM_B0_M / 2
    for _ in range(4):
        # slab: governing panel
        slab_res = [(ln, sup, run("predim_slab", {"ln_m": ln, "support": sup})) for ln, sup in _panels(arch, b_beam)]
        gov = max(slab_res, key=lambda s: (s[2]["t_m"], s[0]))
        t_slab = gov[2]["t_m"]
        # walls
        hn = arch.story_height_m - t_slab
        wall_res = run("predim_wall", {"hn_m": hn})
        t_wall = round(wall_res["t_m"] + WALL_MARGIN_M, 6)
        walls, beam_lines, p = _build_layout(arch, d, t_wall)
        pieces = _split_beams(beam_lines, walls, t_wall)
        # beams: governing clear span
        ln_beam = max(s1 - s0 for _, s0, s1 in pieces) - 2 * d
        beam_res = run("predim_beam", {"ln_m": ln_beam, "support": "continuous"})
        wall_rects = [w.rect(t_wall) for w in walls]
        cols = _column_points(beam_lines, wall_rects)
        trib = _tributary_areas(arch, cols, walls)
        col_res = [run("predim_column", {
            "trib_area_m2": max(a, 0.01), "n_stories": n_st, "slab_t_m": t_slab, "gamma_kn_m3": concrete["gamma_kN_m3"],
            "sdl_kn_m2": sdl, "live_kn_m2": live, "live_roof_kn_m2": live_roof, "fc_mpa": concrete["fc_MPa"]})
            for a in trib]
        d_new = round(max([beam_res["b_m"], t_wall] + [c["b_m"] for c in col_res] + [c["h_m"] for c in col_res]) / 2, 6)
        if abs(d_new - d) < 1e-9:
            break
        b_beam, d = beam_res["b_m"], d_new
    else:
        raise RuntimeError("el desfase de ejes no converge")

    # ---- elements
    piers = _piers(wall_rects, [w.orient for w in walls])
    wall_out = []
    for i, (w, pier) in enumerate(zip(walls, piers), start=1):
        x1, y1 = w.point(w.a)
        x2, y2 = w.point(w.b)
        reason = WALL_REASON[w.tag].format(c=w.c, a=w.a, b=w.b, ax="y" if w.orient == "x" else "x",
                                           span="x" if w.orient == "x" else "y")
        wall_out.append({"id": f"PL-{i:02d}", "pier": pier, "x1_m": _r(x1), "y1_m": _r(y1), "x2_m": _r(x2),
                         "y2_m": _r(y2), "t_m": _r(t_wall), "stories": list(names),
                         "reason": reason[0].upper() + reason[1:]})
    col_out = []
    for i, ((x, y), a, res) in enumerate(zip(cols, trib, col_res), start=1):
        col_out.append({"id": f"C-{i:02d}", "x_m": _r(x), "y_m": _r(y), "b_m": _r(res["b_m"]), "h_m": _r(res["h_m"]),
                        "stories": list(names),
                        "reason": (f"Columna de gravedad en el cruce de vigas (x={x:.3f} m, y={y:.3f} m) donde no hay muro; "
                                   f"área tributaria {a:.1f} m², P de servicio {res['p_kn']:.0f} kN (placa-core)")})
    beam_out = []
    for i, (ln, s0, s1) in enumerate(pieces, start=1):
        x1, y1 = ln.point(s0)
        x2, y2 = ln.point(s1)
        axis = f"y={ln.c:.3f} m" if ln.orient == "x" else f"x={ln.c:.3f} m"
        beam_out.append({"id": f"V-{i:02d}", "x1_m": _r(x1), "y1_m": _r(y1), "x2_m": _r(x2), "y2_m": _r(y2),
                         "b_m": _r(beam_res["b_m"]), "h_m": _r(beam_res["h_m"]), "stories": list(names),
                         "reason": (f"Viga peraltada sobre un límite de ambientes (eje {axis}, tramo de {s1 - s0:.2f} m) "
                                    "entre columnas y placas; arriostra la losa y no cruza el paso libre")})

    # ---- wall density per direction (engine)
    fp_area = arch.floor_area_m2
    density = {}
    for key, orient in (("x", "x"), ("y", "y")):
        segs = [{"length_m": w.length, "t_m": t_wall} for w in walls if w.orient == orient]
        res = run("wall_density", {"floor_area_m2": fp_area, "walls": segs, "target_ratio": target_density})
        density[key] = {"area_m2": res["area_m2"], "ratio": res["ratio"], "target_ratio": res["target_ratio"],
                        "meets": res["meets"], "length_m": _r(sum(s["length_m"] for s in segs)), "walls": len(segs)}

    fp, strip = arch.footprint, arch.strip
    xs = [fp.xmin, p["x_div"], strip.xmin, strip.xmax, p["width"] - p["x_div"], fp.xmax]
    ys_ = [fp.ymin, p["y_bed"], p["y_k"], p["y_mid"], p["length"] - p["y_k"], p["length"] - p["y_bed"], fp.ymax]
    x_list = [{"label": chr(ord("A") + i), "x_m": _r(v)} for i, v in enumerate(xs)]
    y_list = [{"label": str(i + 1), "y_m": _r(v)} for i, v in enumerate(ys_)]
    ln_slab, sup_slab = gov[0], gov[1]
    return {
        "format": CONTRACT,
        "project": project or "Desafío 2 — multifamiliar 4 pisos",
        "source": {"architecture": [arch.sources["csv"], arch.sources["json"]], "sha256": dict(arch.sha256)},
        "stories": stories,
        "grids": {"x": x_list, "y": y_list},
        "materials": {"concrete": concrete, "steel": steel},
        "walls": wall_out,
        "columns": col_out,
        "beams": beam_out,
        "slabs": {"type": "maciza", "t_m": _r(t_slab),
                  "reason": (f"Losa maciza de {t_slab:.2f} m: panel gobernante de ln={ln_slab:.2f} m ({sup_slab}) "
                             "calculado por placa-core; una sola en toda la planta, con vanos de escalera y ascensor")},
        "openings": arch.openings,
        "loads": loads,
        "seismic": {"norm": "E030_2018", "Z": None, "U": None, "S": None, "Tp": None, "TL": None, "R": None,
                    "note": "parámetros a confirmar por el ingeniero"},
        "checks": {"wall_density": density,
                   "articles": [articles[k] for k in sorted(articles)],
                   "architecture": {"consistent": arch.consistent, "discrepancies": list(arch.discrepancies)}},
        "assumptions": _assumptions(arch, p, d, t_slab, t_wall, wall_res, beam_res, gov, density, target_density),
    }


def _assumptions(arch, p, d, t_slab, t_wall, wall_res, beam_res, gov, density, target) -> list[str]:
    plan = arch.sources["plan"]
    pdf = "01_Datos_del_Desafio_2.pdf"
    return [
        f"Edificio de {arch.footprint.width:g}×{arch.footprint.height:g} m, {len(arch.levels)} pisos de {arch.story_height_m:g} m; "
        f"vigas y losa al nivel superior de cada piso, base empotrada, sin sótanos [Fuente: {arch.sources['csv']}, {arch.sources['json']}]",
        "Sistema resistente: muros estructurales (placas) en ambas direcciones más columnas y vigas que sostienen la gravedad; "
        f"la participación de cada subsistema en el cortante basal la define el ingeniero tras el análisis [Fuente: criterio de estructuración PlacaIA; E.030-2018 art. 16, por contrastar]",
        f"Ejes de elementos de borde desfasados d={d:.3f} m hacia el interior del límite arquitectónico (cara a ras): mantiene la huella, "
        f"el paso libre de 1.20 m y las reservas libres; las grillas A-F y 1-7 son los límites de ambientes [Fuente: {pdf} p. 4 y p. 6; 08_Datos_del_Proyecto.json, muros_m]",
        f"Distribución de ambientes leída del plano de la planta, no de datos numéricos: dormitorios en los extremos norte y sur, sala-comedor, "
        f"cocina, baño y lavandería hacia el centro [Fuente: {plan}]",
        "Puertas de acceso a los departamentos estimadas en y=7.05-8.10 m y 15.90-16.95 m sobre los medianeros con la franja común; "
        f"ningún muro las cruza [Fuente: {plan}]",
        "Se suponen ciegos (sin puertas ni ventanas) el divisorio entre dormitorios, el tabique de cocina hacia la sala, el muro cocina-baño, "
        f"el medianero norte-sur y el lado de la escalera; arquitectura debe confirmarlo [Fuente: {pdf} p. 4: los tabiques no definen elementos resistentes]",
        "Núcleo del ascensor en C con la puerta hacia el este (paso libre); el ascensor existe solo al noroeste, por lo que hay excentricidad "
        f"en planta que el modelo debe revisar [Fuente: {pdf} p. 4]",
        "Escalera: la reserva 5.8-8.0 × 9-15 m queda como vano de losa; sus tramos no se modelan; el paso libre de 1.20 m queda a su costado "
        f"[Fuente: {arch.sources['csv']}, reservas ESC y ASC]",
        "Ninguna viga ni columna cruza el paso libre; el diafragma entre los dos lados del edificio lo forma la losa de la franja común, "
        f"que junto a la escalera queda reducida a 1.20 m: el ingeniero verifica el diafragma [Fuente: {pdf} p. 4 (paso libre) y 06_Datos]",
        f"Losa maciza de {t_slab:.2f} m: panel gobernante ln={gov[0]:.2f} m ({gov[1]}), regla ln/30 en dos direcciones; criterio práctico "
        "[Fuente: placa-core predim_slab, E060_2009.9.6.3, verified=false]",
        f"Vigas {beam_res['b_m']:.2f}×{beam_res['h_m']:.2f} m en todo el edificio, h≈ln/12 (continuas) con la luz libre mayor "
        "[Fuente: placa-core predim_beam, E060_2009.9.6.2 y 21.5.1, verified=false]",
        f"Columnas por área tributaria (Voronoi sobre la planta entre columnas y muros) con Ag ≥ P/(0.45 f'c) y lado mínimo 0.25 m; "
        "la sección real la fija el análisis sísmico [Fuente: placa-core predim_column, E060_2009.10.3.6, verified=false]",
        f"Espesor de placa {t_wall:.2f} m = mínimo del motor {wall_res['t_m']:.2f} m (≥0.15 m y ≥hn/25) más {WALL_MARGIN_M:.2f} m de holgura constructiva "
        "[Fuente: placa-core predim_wall, E060_2009.21.9.3, verified=false; la holgura es supuesto del equipo]",
        f"Densidad de muros Σ(t·L)/A: X={density['x']['ratio'] * 100:.2f} %, Y={density['y']['ratio'] * 100:.2f} % frente a un objetivo "
        f"orientativo de {target * 100:.1f} % por dirección, no normativo [Fuente: placa-core wall_density, E030_2018.16, verified=false]",
        "Cargas: acabados 1.00, tabiquería equivalente 1.00, instalaciones 0.25 kN/m² permanentes; sobrecarga 2.00 kN/m² (uso, circulación y escaleras) y "
        f"1.00 kN/m² en cubierta; el peso propio lo calcula el modelo sin duplicarlo [Fuente: 08_Datos_del_Proyecto.json, cargas; {pdf} p. 7]",
        "Parámetros sísmicos (Z, U, S, Tp, TL, R), combinaciones y suelo (S2, 200 kPa supuestos) quedan sin asignar: los confirma el ingeniero "
        f"[Fuente: E.030-2018; {pdf} p. 7]",
        "Todos los artículos aplicados constan con verified=false (no contrastados línea a línea con el texto oficial) y toda dimensión es una propuesta "
        f"que el ingeniero revisa y aprueba (nombre y CIP) antes del modelo o los planos [Fuente: AGENTS.md, reglas 4, 5 y 7; {pdf} p. 2]",
    ]


# ---------------------------------------------------------------- Excel template
def _split_assumption(text: str) -> tuple[str, str]:
    head, _, tail = text.rpartition(" [Fuente: ")
    return (head, tail.rstrip("]")) if head else (text, "")


def _system_summary(proposal: dict) -> tuple[str, str]:
    d = proposal["checks"]["wall_density"]
    wall_t = proposal["walls"][0]["t_m"]
    col = proposal["columns"][0]
    beam = proposal["beams"][0]
    return (f"Muros estructurales de {wall_t:.2f} m en X ({len([1 for w in proposal['walls'] if abs(w['y1_m'] - w['y2_m']) < 1e-9])}) "
            f"y en Y ({len([1 for w in proposal['walls'] if abs(w['x1_m'] - w['x2_m']) < 1e-9])}); densidad X={d['x']['ratio'] * 100:.2f} % y "
            f"Y={d['y']['ratio'] * 100:.2f} %; {len(proposal['columns'])} columnas {col['b_m']:.2f}×{col['h_m']:.2f} m; vigas "
            f"{beam['b_m']:.2f}×{beam['h_m']:.2f} m; losa maciza {proposal['slabs']['t_m']:.2f} m.",
            "Propuesta determinista PlacaIA (placaia-proposal/1); dimensiones de placa-core (artículos verified=false)")


def _row_values(kind: str, el: dict, story: dict) -> list:
    zb, zt = story["z_bottom_m"], story["z_top_m"]
    if kind == "wall":
        return [f"{el['id']}-{story['name']}", story["name"], "Placa (muro estructural)", el["x1_m"], el["y1_m"], zb,
                el["x2_m"], el["y2_m"], zt, f"t = {el['t_m']:.2f} m", el["reason"]]
    if kind == "column":
        return [f"{el['id']}-{story['name']}", story["name"], "Columna", el["x_m"], el["y_m"], zb,
                el["x_m"], el["y_m"], zt, f"{el['b_m']:.2f} × {el['h_m']:.2f} m", el["reason"]]
    return [f"{el['id']}-{story['name']}", story["name"], "Viga", el["x1_m"], el["y1_m"], zt,
            el["x2_m"], el["y2_m"], zt, f"{el['b_m']:.2f} × {el['h_m']:.2f} m", el["reason"]]


def fill_template(template: str | Path, out: str | Path, proposal: dict) -> Path:
    """Fill sheets "Elementos" (one row per element per story) and "Supuestos" of the team template.
    The template file is not modified; the filled copy is written to `out`."""
    import copy

    import openpyxl

    wb = openpyxl.load_workbook(template)
    ws = wb["Elementos"]
    rows = []
    for kind, key in (("wall", "walls"), ("column", "columns"), ("beam", "beams")):
        for el in proposal[key]:
            for story in proposal["stories"]:
                if story["name"] in el["stories"]:
                    rows.append(_row_values(kind, el, story))
    fp_x = [g["x_m"] for g in proposal["grids"]["x"]]
    fp_y = [g["y_m"] for g in proposal["grids"]["y"]]
    for story in proposal["stories"]:
        s = proposal["slabs"]
        rows.append([f"LS-{story['name']}", story["name"], "Losa maciza", min(fp_x), min(fp_y), story["z_top_m"],
                     max(fp_x), max(fp_y), story["z_top_m"], f"e = {s['t_m']:.2f} m", s["reason"]])
    ref_style = [copy.copy(c._style) for c in ws[2]]
    for i, values in enumerate(rows):
        r = 2 + i
        for j, v in enumerate(values):
            cell = ws.cell(row=r, column=j + 1, value=v)
            if j < len(ref_style):
                cell._style = copy.copy(ref_style[j])

    sup = wb["Supuestos"]
    system, system_src = _system_summary(proposal)
    fixed = {
        "Sistema resistente": (system, system_src),
        "Cargas y combinaciones": (
            "Permanentes 1.00 + 1.00 + 0.25 kN/m² y sobrecarga 2.00 kN/m² (cubierta 1.00); peso propio calculado por el modelo; "
            "combinaciones y parámetros sísmicos los define el ingeniero.",
            "08_Datos_del_Proyecto.json (cargas); 01_Datos_del_Desafio_2.pdf p. 7"),
        "Modelo analítico": (
            "Modelo de ETABS generado desde la propuesta: muros como shell, columnas y vigas como frames, losa con vanos, diafragma rígido por piso, base empotrada.",
            "docs/propuesta-estructural.md"),
        "Limitaciones": (
            "Caso académico, no apto para ejecución. Propuesta preliminar que el ingeniero debe aprobar (nombre y CIP); artículos con verified=false; "
            "ambientes leídos de un esquema (±0.1 m).",
            "01_Datos_del_Desafio_2.pdf pp. 2 y 7; AGENTS.md"),
    }
    next_row = 2
    for row in sup.iter_rows(min_row=2):
        topic = row[0].value
        if topic in fixed:
            row[1].value, row[2].value = fixed[topic]
        if topic:
            next_row = max(next_row, row[0].row + 1)
    ref = [copy.copy(c._style) for c in sup[2]]
    for n, text in enumerate(proposal["assumptions"], start=1):
        body, source = _split_assumption(text)
        for j, v in enumerate((f"Supuesto {n}", body, source)):
            cell = sup.cell(row=next_row, column=j + 1, value=v)
            cell._style = copy.copy(ref[j])
        next_row += 1
    out = Path(out)
    wb.save(out)
    return out
