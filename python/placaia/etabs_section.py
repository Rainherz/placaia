"""Wall cross-section built from the wall panels of an ETABS pier (no CSiCOL file needed).

Geometry comes from the model: each vertical wall panel is a centreline segment in plan with its
thickness. Segments are moved to the pier's local axes (section y along local 2, the wall length,
so ETABS M3 is the strong axis; x along local 3), widened by their thickness, extended at L/T
joints and merged into disjoint rectangles for the engine.

ETABS has no reinforcement for shell piers, so the bars come from a layout the engineer gives
(`Layout`): a confined core at every free end and joint, distributed bars elsewhere. This module
only places bars; capacities, ratios and checks stay in placa-core.
"""

from __future__ import annotations

import json
import math
from dataclasses import asdict, dataclass
from pathlib import Path

from . import criterio as crit
from .model import REBAR, Wall

KG_CM2_PER_MPA = 1 / 0.0980665
TOL = 1e-6
FORMAT = "placaia-section/1"


@dataclass(frozen=True)
class Segment:
    """Wall centreline in plan, end points a and b in cm, thickness t in cm."""

    a: tuple[float, float]
    b: tuple[float, float]
    t: float


@dataclass(frozen=True)
class Layout:
    """Engineer's reinforcement layout (bar designations as in REBAR, lengths in cm)."""

    core_bar: str
    core_length: float
    core_spacing: float
    web_bar: str
    web_spacing: float
    cover: float = 6.0  # concrete face to bar centre
    core_layers: int = 2  # 3 adds a middle layer of core bars (thick walls, hx across the wall)
    criterio: str = "e060"  # bar-area table: the engineer's final π·d²/4 or the catalogue of E.060

    def __post_init__(self):
        for d in (self.core_bar, self.web_bar):
            if d not in REBAR:
                raise ValueError(f"diámetro desconocido {d}; usa uno de {', '.join(REBAR)}")
        if min(self.core_length, self.core_spacing, self.web_spacing, self.cover) <= 0:
            raise ValueError("longitudes y espaciamientos deben ser positivos")
        if self.core_layers not in (2, 3):
            raise ValueError("los núcleos llevan 2 o 3 capas de barras")
        crit.check(self.criterio)


# ---------- geometry (pure) ----------

def to_local(segments: list[Segment], axis_angle_deg: float) -> list[Segment]:
    """Rotate plan segments into section coordinates: y = local 2 (length), x = local 3."""
    a = math.radians(axis_angle_deg)
    e2 = (math.cos(a), math.sin(a))
    e3 = (-math.sin(a), math.cos(a))  # local 3 = local 1 (up) x local 2
    f = lambda p: (_snap(p[0] * e3[0] + p[1] * e3[1]), _snap(p[0] * e2[0] + p[1] * e2[1]))  # noqa: E731
    return [Segment(f(s.a), f(s.b), s.t) for s in segments]


SNAP_CM = 0.1  # rotated coordinates are snapped to 1 mm, the precision of the model itself


def _snap(v: float) -> float:
    """Snap a rotated coordinate to the 1 mm grid, so a wall inclined in plan but aligned with
    its pier axis becomes exactly orthogonal in local axes (trigonometric noise removed)."""
    return _r(round(v / SNAP_CM) * SNAP_CM)


def merge(segments: list[Segment]) -> list[Segment]:
    """Join collinear, touching segments of the same thickness (ETABS meshes walls in panels)."""
    segs = sorted({_ordered(s) for s in segments}, key=lambda s: (_vertical(s), s.t, _line(s), _start(s)))
    if any(not _horizontal(s) and not _vertical(s) for s in segs):
        raise ValueError("el pier tiene muros no ortogonales; el motor solo admite secciones ortogonales")
    out: list[Segment] = []
    for s in segs:
        last = out[-1] if out else None
        same_line = last and last.t == s.t and _vertical(last) == _vertical(s) and abs(_line(last) - _line(s)) < TOL
        if same_line and _start(s) <= _end(last) + TOL:
            out[-1] = last if _end(last) >= _end(s) else Segment(last.a, s.b, s.t)
        else:
            out.append(s)
    return out


def rectangles(segments: list[Segment]) -> list[dict]:
    """Each segment widened by its thickness and extended at joints (rects may overlap)."""
    rects = []
    for s in segments:
        lo = _start(s) - _joint_extension(s, s.a, segments)
        hi = _end(s) + _joint_extension(s, s.b, segments)
        c, h = _line(s), s.t / 2
        x0, y0, x1, y1 = (lo, c - h, hi, c + h) if _horizontal(s) else (c - h, lo, c + h, hi)
        rects.append({"x0": x0, "y0": y0, "x1": x1, "y1": y1})
    return rects


def _cells(rects: list[dict]):
    """Grid of the union: sorted x and y breaks and the set of covered cells (i, j)."""
    xs = sorted({v for r in rects for v in (r["x0"], r["x1"])})
    ys = sorted({v for r in rects for v in (r["y0"], r["y1"])})
    inside = lambda x, y: any(r["x0"] < x < r["x1"] and r["y0"] < y < r["y1"] for r in rects)  # noqa: E731
    cells = {(i, j) for i in range(len(xs) - 1) for j in range(len(ys) - 1)
             if inside((xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2)}
    return xs, ys, cells


def disjoint(rects: list[dict]) -> list[dict]:
    """Union of rectangles as disjoint {x, y, w, h} rects, so no concrete is counted twice."""
    xs, ys, cells = _cells(rects)
    strips = []  # horizontal runs of covered cells: [y0, y1, x0, x1]
    for j in range(len(ys) - 1):
        i = 0
        while i < len(xs) - 1:
            if (i, j) in cells:
                k = i
                while (k + 1, j) in cells:
                    k += 1
                strips.append([ys[j], ys[j + 1], xs[i], xs[k + 1]])
                i = k + 1
            else:
                i += 1
    merged: list[list[float]] = []  # stack strips of equal x-extent that touch vertically
    for y0, y1, x0, x1 in sorted(strips, key=lambda s: (s[2], s[3], s[0])):
        top = merged[-1] if merged else None
        if top and top[2] == x0 and top[3] == x1 and abs(top[1] - y0) < TOL:
            top[1] = y1
        else:
            merged.append([y0, y1, x0, x1])
    merged.sort(key=lambda m: (m[0], m[2]))
    return [{"x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0} for y0, y1, x0, x1 in merged]


def outline(rects: list[dict]) -> list[tuple[float, float]]:
    """Outer boundary of the union, counter-clockwise (the largest loop if there are holes)."""
    xs, ys, cells = _cells([{"x0": r["x"], "y0": r["y"], "x1": r["x"] + r["w"], "y1": r["y"] + r["h"]}
                            for r in rects])
    nxt: dict[tuple, tuple] = {}
    for i, j in cells:
        x0, x1, y0, y1 = xs[i], xs[i + 1], ys[j], ys[j + 1]
        if (i, j - 1) not in cells:
            nxt[(x0, y0)] = (x1, y0)
        if (i + 1, j) not in cells:
            nxt[(x1, y0)] = (x1, y1)
        if (i, j + 1) not in cells:
            nxt[(x1, y1)] = (x0, y1)
        if (i - 1, j) not in cells:
            nxt[(x0, y1)] = (x0, y0)
    loops = []
    while nxt:
        start = min(nxt)
        loop, p = [start], nxt.pop(start)
        while p != start:
            loop.append(p)
            p = nxt.pop(p)
        loops.append(_simplify(loop))
    return max(loops, key=_area)


# ---------- reinforcement (pure) ----------

def place_bars(segments: list[Segment], layout: Layout) -> list[dict]:
    """Two layers per segment; core spacing within core_length of every free end and joint."""
    core_a = crit.bar_area(layout.core_bar, layout.criterio, "final")
    web_a = crit.bar_area(layout.web_bar, layout.criterio, "final")
    bars: list[dict] = []
    for s in segments:
        lo = _start(s) - _joint_extension(s, s.a, segments) + layout.cover
        hi = _end(s) + _joint_extension(s, s.b, segments) - layout.cover
        off = s.t / 2 - layout.cover
        if off < 0:
            raise ValueError(f"recubrimiento {layout.cover} cm mayor que medio espesor {s.t / 2} cm")
        if hi <= lo:
            continue
        core_lo = lo + layout.core_length - layout.cover
        core_hi = hi - layout.core_length + layout.cover
        for z in _stations(lo, hi, core_lo, core_hi, layout.core_spacing, layout.web_spacing):
            core = core_lo >= core_hi or z <= core_lo + TOL or z >= core_hi - TOL
            desig, area = (layout.core_bar, core_a) if core else (layout.web_bar, web_a)
            sides = (-off, off) if off > TOL else (0.0,)
            if core and layout.core_layers == 3 and off > TOL:
                sides = (-off, 0.0, off)  # middle layer of core bars
            for side in sides:
                x, y = (z, _line(s) + side) if _horizontal(s) else (_line(s) + side, z)
                bars.append({"x": _r(x), "y": _r(y), "area": area, "designation": desig, "_seg": id(s)})
    out = _dedupe(bars, tol=0.5 * min(layout.core_spacing, layout.web_spacing))
    for b in out:
        b.pop("_seg", None)
    return out


def core_zones(segments: list[Segment], layout: Layout) -> list[dict]:
    """Confined cores as {x, y, w, h} (cm): core_length from every wall end, or the whole wall
    when it is shorter than two cores. They overlap at joints, as the ties do."""
    zones = []
    for s in segments:
        lo = _start(s) - _joint_extension(s, s.a, segments)
        hi = _end(s) + _joint_extension(s, s.b, segments)
        spans = [(lo, hi)] if hi - lo <= 2 * layout.core_length else             [(lo, lo + layout.core_length), (hi - layout.core_length, hi)]
        c, h = _line(s), s.t / 2
        for a, b in spans:
            x0, y0, x1, y1 = (a, c - h, b, c + h) if _horizontal(s) else (c - h, a, c + h, b)
            zones.append({"x": _r(x0), "y": _r(y0), "w": _r(x1 - x0), "h": _r(y1 - y0)})
    return zones


def _stations(lo, hi, core_lo, core_hi, s_core, s_web) -> list[float]:
    if core_lo >= core_hi:  # short wall: confined over its whole length
        return _even(lo, hi, s_core)
    web = _even(core_lo, core_hi, s_web)[1:-1]
    return _even(lo, core_lo, s_core) + web + _even(core_hi, hi, s_core)


def _even(a: float, b: float, s: float) -> list[float]:
    """Stations from a to b, both included, at most s apart."""
    n = max(1, math.ceil((b - a) / s - TOL))
    return [a + (b - a) * k / n for k in range(n + 1)]


def _dedupe(bars: list[dict], tol: float) -> list[dict]:
    """Bars of joined walls that land on the same spot become one (the larger one is kept)."""
    out: list[dict] = []
    # Merge only bars of DIFFERENT walls meeting at a joint; the curtains of one wall stay apart however thin
    # the wall is. A bar can only meet a bar of another wall inside that wall's bounding box grown by `tol`, so
    # the neighbour search runs for those bars only; the others (and a lone wall) go straight through.
    boxes: dict = {}
    for b in bars:
        box = boxes.setdefault(b.get("_seg"), [b["x"], b["y"], b["x"], b["y"]])
        box[0], box[1] = min(box[0], b["x"]), min(box[1], b["y"])
        box[2], box[3] = max(box[2], b["x"]), max(box[3], b["y"])
    reach = tol + 1e-6
    joined = len(boxes) > 1
    cells: dict[tuple[int, int], list[dict]] = {}  # kept bars by tol-sized cell, only those that can meet another wall's
    floor, hypot = math.floor, math.hypot
    for b in sorted(bars, key=lambda b: (-b["area"], b["y"], b["x"])):
        bx, by, seg = b["x"], b["y"], b.get("_seg")
        if not joined or not any(
                other != seg and x0 - reach <= bx <= x1 + reach and y0 - reach <= by <= y1 + reach
                for other, (x0, y0, x1, y1) in boxes.items()):
            out.append(b)
            continue
        i, j = floor(bx / tol), floor(by / tol)
        clash = False
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                for o in cells.get((i + di, j + dj), ()):
                    if o.get("_seg") != seg and hypot(bx - o["x"], by - o["y"]) <= tol:
                        clash = True
                        break
                if clash:
                    break
            if clash:
                break
        if not clash:
            out.append(b)
            cells.setdefault((i, j), []).append(b)
    return sorted(out, key=lambda b: (b["y"], b["x"]))


# ---------- wall assembly and file ----------

def _normalised(segments_plan: list[Segment], axis_angle: float) -> tuple[list[Segment], float, float]:
    """Merged local segments moved so the outline's lower-left corner is the origin, and that corner's offset."""
    segs = merge(to_local(segments_plan, axis_angle))
    raw = rectangles(segs)
    x0, y0 = min(r["x0"] for r in raw), min(r["y0"] for r in raw)
    segs = [Segment((_r(s.a[0] - x0), _r(s.a[1] - y0)), (_r(s.b[0] - x0), _r(s.b[1] - y0)), s.t) for s in segs]
    return segs, x0, y0


def _web_list(segs: list[Segment]) -> list[dict]:
    return [{"t": s.t, "l": _r(_end(s) - _start(s) + _joint_extension(s, s.a, segs) + _joint_extension(s, s.b, segs))}
            for s in segs if _vertical(s)]


def wall_webs(segments_plan: list[Segment], axis_angle: float) -> list[dict]:
    """The walls along local 2 ({t, l}, cm) that `build_wall` records in `Wall.webs`, without placing any bar:
    they depend on the geometry only, so a check on the web steel can discard a layout before it is built."""
    return _web_list(_normalised(segments_plan, axis_angle)[0])


def build_wall(segments_plan: list[Segment], axis_angle: float, fc_mpa: float, fy_kg_cm2: float,
               layout: Layout) -> Wall:
    """Section in cm with its origin at the lower-left corner of the outline."""
    segs, x0, y0 = _normalised(segments_plan, axis_angle)
    rects = [{k: _r(v) for k, v in r.items()} for r in disjoint(rectangles(segs))]
    webs = {(_line(s), s.t) for s in segs if _vertical(s)}  # walls along local 2 resist V2
    return Wall(rects=rects, bars=place_bars(segs, layout), polygon=outline(rects), cores=core_zones(segs, layout),
                material={"fc": round(fc_mpa * KG_CM2_PER_MPA, 1), "fy": fy_kg_cm2},
                web=next(iter(webs))[1] if len(webs) == 1 else None, webs=_web_list(segs),
                placement={"axis_angle_deg": axis_angle, "offset_cm": [_r(x0), _r(y0)]}, criterio=layout.criterio)


def to_plan(point: tuple[float, float], placement: dict) -> tuple[float, float]:
    """Section point (x, y) in cm to global plan coordinates (cm): the inverse of `to_local` plus the
    section origin. `placement` is the one `build_wall` records."""
    a = math.radians(placement["axis_angle_deg"])
    lx, ly = point[0] + placement["offset_cm"][0], point[1] + placement["offset_cm"][1]
    return (_r(-lx * math.sin(a) + ly * math.cos(a)), _r(lx * math.cos(a) + ly * math.sin(a)))


def save(wall: Wall, out: str | Path, source: dict) -> Path:
    """Section file (JSON) that every engine tool reads like a .CDB; `source` records its origin."""
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    data = {"format": FORMAT, "source": source, "material": wall.material,
            "polygon": wall.polygon, "rects": wall.rects, "bars": wall.bars, "web": wall.web,
            "cores": wall.cores, "webs": wall.webs, "core_details": wall.core_details}
    if wall.criterio != "e060":  # sections of the previous behaviour keep their file layout unchanged
        data["criterio"] = wall.criterio
    if wall.placement:
        data["placement"] = wall.placement
    out.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
    return out


def load(path: str | Path) -> Wall:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if data.get("format") != FORMAT:
        raise ValueError(f"{Path(path).name} no es un archivo de sección de PlacaIA")
    return Wall(rects=data["rects"], bars=data["bars"], material=data["material"],
                polygon=[tuple(p) for p in data["polygon"]], web=data.get("web"), cores=data.get("cores", []),
                webs=data.get("webs", []), core_details=data.get("core_details", []), placement=data.get("placement"),
                criterio=data.get("criterio", "e060"))


def stories(path: str | Path) -> list[str]:
    """Stories a section file stands for (its group, or its single reference story)."""
    src = json.loads(Path(path).read_text(encoding="utf-8")).get("source", {})
    group = src.get("stories") or ([src["story"]] if "story" in src else None)
    if not group:
        raise ValueError(f"{Path(path).name} no dice para qué pisos vale")
    return list(group)


def require_same(segs, angle, fc, other: tuple, story: str, other_story: str) -> None:
    """Refuse a story group whose wall geometry, axis or concrete differ between floors."""
    o_segs, o_angle, o_fc = other
    same = (merge(to_local(segs, angle)) == merge(to_local(o_segs, o_angle))
            and abs(angle - o_angle) < TOL and abs(fc - o_fc) < 1e-6)
    if not same:
        raise ValueError(f"la geometría del pier en {other_story} difiere de {story}: arma otra sección para ese piso")


def attach_forces(path: str | Path, rows: list[dict], source: dict) -> Path:
    """Store the pier forces of the section's story group inside the section file, so one file
    holds everything the checks need (geometry, reinforcement, materials and demands)."""
    path = Path(path)
    data = json.loads(path.read_text(encoding="utf-8"))
    group = set(stories(path))
    data["forces"] = [r for r in rows if r["story"] in group]
    if not data["forces"]:
        raise ValueError(f"no hay fuerzas para los pisos {sorted(group)} de {path.name}")
    data["forces_source"] = source
    path.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
    return path


def layout_dict(layout: Layout) -> dict:
    d = asdict(layout)
    if d["criterio"] == "e060":  # layouts of the previous behaviour keep their exact shape
        del d["criterio"]
    return d


def source_layout(path: str | Path) -> Layout | None:
    """Layout recorded in a section file by `etabs_build_section`, or None (e.g. a CSiCOL import)."""
    src = json.loads(Path(path).read_text(encoding="utf-8")).get("source", {})
    lay = src.get("layout")
    if not lay:
        return None
    return Layout(lay["core_bar"], lay["core_length"], lay["core_spacing"], lay["web_bar"], lay["web_spacing"],
                  lay.get("cover", 6.0), lay.get("core_layers", 2), lay.get("criterio", "e060"))


def web_vertical_steel(webs: list[dict], layout: Layout) -> list[dict]:
    """Distributed vertical steel of each web ({t, l}, cm) as the layout places it: web bars at
    web_spacing between the cores, or, when the wall is no longer than two cores (`place_bars`
    confines it whole), the core bars at core_spacing. Two curtains, three in a 3-layer core.
    Only describes the bars; the ratio and its limit come from the engine (`web_check`)."""
    out = []
    for w in webs:
        whole_core = w["l"] <= 2 * layout.core_length + TOL
        bar, spacing = (layout.core_bar, layout.core_spacing) if whole_core else (layout.web_bar, layout.web_spacing)
        layers = layout.core_layers if whole_core else 2
        out.append({"t": w["t"], "l": w["l"], "bar": bar, "bar_area": crit.bar_area(bar, layout.criterio, "final"),
                    "spacing": spacing,
                    "layers": layers})
    return out


def attach_core_details(path: str | Path, details: list[dict]) -> Path:
    """Store the transverse detail of every core (special / ordinary / none, from the engine's
    boundary-element check) in the section file, so every drawing and take-off reads the same one."""
    path = Path(path)
    data = json.loads(path.read_text(encoding="utf-8"))
    if len(details) != len(data.get("cores", [])):
        raise ValueError(f"{len(details)} detalles para {len(data.get('cores', []))} núcleos en {path.name}")
    data["core_details"] = details
    path.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
    return path


# ---------- ETABS (COM, read-only) ----------

_INDEX: dict[tuple, dict[tuple[str, str], list[tuple[str, list[tuple[float, float, float]]]]]] = {}


def clear_cache() -> None:
    """Forget the cached area index (call after editing the model geometry in ETABS)."""
    _INDEX.clear()


def _area_index(model) -> dict[tuple[str, str], list[tuple[str, list[tuple[float, float, float]]]]]:
    """(pier, story) -> [(area, joint coordinates)] for every area object, read once per model.
    Keyed by model file and area names, so adding or deleting areas rebuilds it; properties are
    always read live, so reassigning a wall thickness never uses stale data."""
    names = tuple(model.AreaObj.GetNameList()[1] or ())
    key = (model.GetModelFilename(True), names)
    if key not in _INDEX:
        index: dict[tuple[str, str], list] = {}
        for a in names:
            p = model.AreaObj.GetPier(a)[0]
            if p in ("", "None"):
                continue
            story = model.AreaObj.GetLabelFromName(a)[1]
            pts = [tuple(model.PointObj.GetCoordCartesian(q)[:3]) for q in model.AreaObj.GetPoints(a)[1]]
            index.setdefault((p, story), []).append((a, pts))
        _INDEX.clear()
        _INDEX[key] = index
    return _INDEX[key]


def read_segments(model, pier: str, story: str) -> tuple[list[Segment], float, float]:
    """Wall panels of `pier` at `story` as plan segments (cm), the pier axis angle and f'c (MPa)."""
    from .etabs_live import UNITS, _num

    n_per, mm = UNITS[model.GetPresentUnits()]
    segs, materials, thick = [], set(), {}
    for a, pts in _area_index(model).get((pier, story), []):
        prop = model.AreaObj.GetProperty(a)[0]
        if prop not in thick:
            w = model.PropArea.GetWall(prop)
            if w[-1] != 0:
                raise ValueError(f"el área {a} ({prop}) no es un muro")
            thick[prop] = w[3] * mm / 10
            materials.add(w[2])
        plan = sorted({(_r(x * mm / 10), _r(y * mm / 10)) for x, y, _ in pts})
        ends = _plan_ends(plan)
        if ends is None:
            raise ValueError(f"el área {a} del pier {pier} no es un panel vertical")
        segs.append(Segment(ends[0], ends[1], thick[prop]))
    if not segs:
        raise ValueError(f"el pier {pier} no tiene muros en el piso {story}")
    if len(materials) != 1:
        raise ValueError(f"el pier {pier} mezcla materiales {sorted(materials)}")
    angle = _pier_axis_angle(model, pier, story)
    fc = model.PropMaterial.GetOConcrete_1(materials.pop())[0] * n_per / mm**2  # N/mm²
    return segs, angle, fc


def _plan_ends(plan: list[tuple[float, float]], tol_cm: float = 1.0) -> tuple | None:
    """Ends of a vertical panel seen in plan: its corners must lie on one line (within tol_cm).
    Trapezoidal panels (top edge a few cm shorter than the base) keep their full extent."""
    if len(plan) < 2:
        return None
    a, b = max(((p, q) for p in plan for q in plan), key=lambda pq: math.dist(*pq))
    length = math.dist(a, b)
    if length < 1e-6:
        return None
    for p in plan:  # distance of every corner to the line a-b
        if abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / length > tol_cm:
            return None
    return (a, b) if a <= b else (b, a)


def _pier_axis_angle(model, pier: str, story: str, attempts: int = 3) -> float:
    """Axis angle of the pier at the story from "Pier Section Properties". ETABS can hand back an
    empty table while it is busy (e.g. the model is being touched during a long run), so the read is
    retried before failing with a clear message instead of an opaque StopIteration."""
    from .etabs_live import _num

    for _ in range(attempts):
        t = model.DatabaseTables.GetTableForDisplayArray("Pier Section Properties", [], "All")
        f, d = list(t[2] or ()), t[4] or ()
        if f and "AxisAngle" in f:
            w = len(f)
            for i in range(t[3]):
                if d[i * w + f.index("Pier")] == pier and d[i * w + f.index("Story")] == story:
                    return _num(d[i * w + f.index("AxisAngle")])
    raise ValueError(f"ETABS no devolvió el pier {pier} en el piso {story} en la tabla Pier Section Properties "
                     "(¿se modificó o desbloqueó el modelo durante el diseño? vuelve a analizar y reintenta)")


# ---------- helpers ----------

def _r(v: float) -> float:
    return round(v, 6) + 0.0


def _ordered(s: Segment) -> Segment:
    return s if s.a <= s.b else Segment(s.b, s.a, s.t)


def _horizontal(s: Segment) -> bool:
    return abs(s.a[1] - s.b[1]) < TOL


def _vertical(s: Segment) -> bool:
    return abs(s.a[0] - s.b[0]) < TOL and not _horizontal(s)


def _line(s: Segment) -> float:
    return s.a[1] if _horizontal(s) else s.a[0]


def _start(s: Segment) -> float:
    return s.a[0] if _horizontal(s) else s.a[1]


def _end(s: Segment) -> float:
    return s.b[0] if _horizontal(s) else s.b[1]


def _on(p: tuple[float, float], s: Segment) -> bool:
    if _horizontal(s):
        return abs(p[1] - s.a[1]) < TOL and s.a[0] - TOL <= p[0] <= s.b[0] + TOL
    return abs(p[0] - s.a[0]) < TOL and s.a[1] - TOL <= p[1] <= s.b[1] + TOL


def _joint_extension(s: Segment, end: tuple[float, float], segments: list[Segment]) -> float:
    """Half the thickness of the thickest perpendicular wall through this end (0 at a free end)."""
    return max((o.t / 2 for o in segments if o != s and _vertical(o) != _vertical(s) and _on(end, o)),
               default=0.0)


def _simplify(loop: list[tuple[float, float]]) -> list[tuple[float, float]]:
    n = len(loop)
    keep = [loop[i] for i in range(n) if not _collinear(loop[i - 1], loop[i], loop[(i + 1) % n])]
    return [(_r(x), _r(y)) for x, y in keep]


def _collinear(a, b, c) -> bool:
    return abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) < TOL


def _area(loop) -> float:
    return abs(sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(loop, loop[1:] + loop[:1]))) / 2
