"""Architecture of the Desafío 2 building as one zone model.

Reads the three machine-readable sources (CSV zones, JSON project data, DXF base plan, metres),
cross-checks them against each other and adds the room layout read from the floor plan of the
challenge PDF (page 4). Nothing here computes a design number: it only organises geometry.

The room layout is a reading of a schematic drawing (accuracy about +-0.1 m, see ROOM_PLAN_NOTE);
the sources the other layers rely on are the CSV/JSON/DXF zones. Every input file gets a SHA-256.
"""

from __future__ import annotations

import csv
import hashlib
import json
from dataclasses import dataclass, field
from pathlib import Path

DATOS_DIR = Path(__file__).resolve().parents[3] / "datos"
CSV_NAME = "03_Geometria_Arquitectonica.csv"
JSON_NAME = "08_Datos_del_Proyecto.json"
DXF_NAME = "07_Planta_Base.dxf"
PDF_NAME = "01_Datos_del_Desafio_2.pdf"

TOL = 1e-6
AREA_TOL_M2 = 0.01
ROOM_PLAN_NOTE = "01_Datos_del_Desafio_2.pdf, p. 4 (planta A-02/A-03), medido sobre el esquema, ±0.1 m"

PROTECTED_KINDS = ("dormitorio", "sala")  # rooms no structural element may cross
KIND_LABEL = {"dormitorio": "Dorm.", "sala": "Sala-comedor", "cocina": "Cocina", "bano": "Baño",
              "lavanderia": "Lav."}


@dataclass(frozen=True)
class Rect:
    xmin: float
    xmax: float
    ymin: float
    ymax: float

    @property
    def width(self) -> float:
        return self.xmax - self.xmin

    @property
    def height(self) -> float:
        return self.ymax - self.ymin

    @property
    def area(self) -> float:
        return self.width * self.height

    def overlaps(self, other: "Rect", tol: float = TOL) -> bool:
        """True when the interiors intersect (touching edges do not count)."""
        return (self.xmin < other.xmax - tol and other.xmin < self.xmax - tol
                and self.ymin < other.ymax - tol and other.ymin < self.ymax - tol)

    def inside(self, other: "Rect", tol: float = TOL) -> bool:
        return (self.xmin >= other.xmin - tol and self.xmax <= other.xmax + tol
                and self.ymin >= other.ymin - tol and self.ymax <= other.ymax + tol)

    def same(self, other: "Rect", tol: float = TOL) -> bool:
        return (abs(self.xmin - other.xmin) <= tol and abs(self.xmax - other.xmax) <= tol
                and abs(self.ymin - other.ymin) <= tol and abs(self.ymax - other.ymax) <= tol)

    def mirrored(self, width: float, length: float, flip_x: bool, flip_y: bool) -> "Rect":
        x0, x1, y0, y1 = self.xmin, self.xmax, self.ymin, self.ymax
        if flip_x:
            x0, x1 = width - x1, width - x0
        if flip_y:
            y0, y1 = length - y1, length - y0
        return Rect(x0, x1, y0, y1)

    def as_list(self) -> list[float]:
        return [self.xmin, self.xmax, self.ymin, self.ymax]


@dataclass(frozen=True)
class Zone:
    id: str
    level: int
    z_m: float
    kind: str
    rect: Rect
    stated_area_m2: float
    note: str


@dataclass(frozen=True)
class Room:
    id: str
    kind: str
    name: str
    apartment: str
    rects: tuple[Rect, ...]

    @property
    def area(self) -> float:
        return sum(r.area for r in self.rects)

    def interiors(self, band: float) -> list[Rect]:
        """Rectangles of the room shrunk by `band` on every side that is a real room boundary.
        Sides shared with another rectangle of the same room (L-shaped rooms) are not shrunk."""
        out = []
        for i, r in enumerate(self.rects):
            others = [o for j, o in enumerate(self.rects) if j != i]

            def shared(side: str) -> bool:
                for o in others:
                    if side == "xmin" and abs(o.xmax - r.xmin) <= TOL and o.ymin <= r.ymin + TOL and o.ymax >= r.ymax - TOL:
                        return True
                    if side == "xmax" and abs(o.xmin - r.xmax) <= TOL and o.ymin <= r.ymin + TOL and o.ymax >= r.ymax - TOL:
                        return True
                    if side == "ymin" and abs(o.ymax - r.ymin) <= TOL and o.xmin <= r.xmin + TOL and o.xmax >= r.xmax - TOL:
                        return True
                    if side == "ymax" and abs(o.ymin - r.ymax) <= TOL and o.xmin <= r.xmin + TOL and o.xmax >= r.xmax - TOL:
                        return True
                return False

            x0 = r.xmin + (0 if shared("xmin") else band)
            x1 = r.xmax - (0 if shared("xmax") else band)
            y0 = r.ymin + (0 if shared("ymin") else band)
            y1 = r.ymax - (0 if shared("ymax") else band)
            if x1 > x0 and y1 > y0:
                out.append(Rect(x0, x1, y0, y1))
        return out

    @property
    def bbox(self) -> Rect:
        return Rect(min(r.xmin for r in self.rects), max(r.xmax for r in self.rects),
                    min(r.ymin for r in self.rects), max(r.ymax for r in self.rects))


# Rooms of the south-west apartment in apartment-local metres (origin at its south-west corner),
# read from the plan (page 4). The other three apartments are mirror images about the building
# axes (the plan is symmetric). Each entry: (key, kind, name, rects).
_SW_ROOMS = (
    ("D1", "dormitorio", "Dorm. 1", [Rect(0.0, 2.9, 0.0, 4.0)]),
    ("D2", "dormitorio", "Dorm. 2", [Rect(2.9, 5.8, 0.0, 4.0)]),
    ("SA", "sala", "Sala-comedor", [Rect(0.0, 2.5, 4.0, 8.5), Rect(2.5, 5.8, 4.0, 8.5), Rect(2.5, 5.8, 8.5, 10.0)]),
    ("CO", "cocina", "Cocina", [Rect(0.0, 2.5, 8.5, 12.0)]),
    ("BA", "bano", "Baño", [Rect(2.5, 4.5, 10.0, 12.0)]),
    ("LA", "lavanderia", "Lav.", [Rect(4.5, 5.8, 10.0, 12.0)]),
)
# Entrance doors from the common strip into the living rooms (y ranges, same on both party walls;
# the plan is symmetric about y = 12). Estimated from the plan, see ROOM_PLAN_NOTE.
_DOOR_Y = ((7.05, 8.10), (15.90, 16.95))
_DOOR_HALF_WIDTH = 0.20


@dataclass
class Architecture:
    zones: list[Zone]
    json_data: dict
    dxf_layers: dict[str, list[Rect]]
    sha256: dict[str, str]
    sources: dict[str, str]
    rooms: list[Room]
    doors: list[Rect]
    discrepancies: list[str] = field(default_factory=list)

    # ---- derived geometry (level 1 is representative: the plan repeats on every level)
    def _level_zones(self, level: int = 1) -> list[Zone]:
        return [z for z in self.zones if z.level == level]

    def _by_kind(self, prefix: str, level: int = 1) -> list[Zone]:
        return [z for z in self._level_zones(level) if z.kind.startswith(prefix)]

    @property
    def apartments(self) -> list[Zone]:
        return self._by_kind("Departamento")

    @property
    def strip(self) -> Rect:
        return self._by_kind("Franja común")[0].rect

    @property
    def stair(self) -> Rect:
        return self._by_kind("Reserva escalera")[0].rect

    @property
    def elevator(self) -> Rect:
        return self._by_kind("Reserva ascensor")[0].rect

    @property
    def footprint(self) -> Rect:
        rects = [z.rect for z in self.apartments] + [self.strip]
        return Rect(min(r.xmin for r in rects), max(r.xmax for r in rects),
                    min(r.ymin for r in rects), max(r.ymax for r in rects))

    @property
    def passage(self) -> Rect:
        """Free 1.20 m passage: the part of the common strip not taken by the stair reserve."""
        s = self.strip
        return Rect(self.stair.xmax, s.xmax, s.ymin, s.ymax)

    @property
    def levels(self) -> list[dict]:
        zs = sorted({z.z_m for z in self.zones})
        niveles = sorted({z.level for z in self.zones})
        top = self.json_data["niveles_z_m"][-1]
        tops = zs[1:] + [top]
        return [{"name": f"N{n}", "level": n, "z_bottom_m": zb, "z_top_m": zt}
                for n, zb, zt in zip(niveles, zs, tops)]

    @property
    def story_height_m(self) -> float:
        lv = self.levels[0]
        return lv["z_top_m"] - lv["z_bottom_m"]

    @property
    def floor_area_m2(self) -> float:
        return self.footprint.area

    @property
    def openings(self) -> list[dict]:
        s, e = self.stair, self.elevator
        return [{"id": "ESC", "x0_m": s.xmin, "y0_m": s.ymin, "x1_m": s.xmax, "y1_m": s.ymax},
                {"id": "ASC", "x0_m": e.xmin, "y0_m": e.ymin, "x1_m": e.xmax, "y1_m": e.ymax}]

    @property
    def consistent(self) -> bool:
        return not self.discrepancies

    def protected_rooms(self) -> list[Room]:
        return [r for r in self.rooms if r.kind in PROTECTED_KINDS]


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _read_csv(path: Path) -> list[Zone]:
    zones = []
    with path.open(encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            zones.append(Zone(row["id"], int(row["nivel"]), float(row["z_m"]), row["tipo"],
                              Rect(float(row["xmin_m"]), float(row["xmax_m"]), float(row["ymin_m"]), float(row["ymax_m"])),
                              float(row["area_bruta_m2"]), row["nota"]))
    return zones


def _read_dxf(path: Path) -> tuple[dict[str, list[Rect]], list[str], int | None]:
    """Rectangles per layer. Each rectangle is drawn as four consecutive closed LINEs."""
    import ezdxf

    doc = ezdxf.readfile(str(path))
    problems: list[str] = []
    lines: dict[str, list[tuple[tuple[float, float], tuple[float, float]]]] = {}
    for e in doc.modelspace().query("LINE"):
        lines.setdefault(e.dxf.layer, []).append(((e.dxf.start.x, e.dxf.start.y), (e.dxf.end.x, e.dxf.end.y)))
    layers: dict[str, list[Rect]] = {}
    for layer, segs in lines.items():
        if len(segs) % 4:
            problems.append(f"DXF: la capa {layer} tiene {len(segs)} líneas, no múltiplo de 4 (rectángulos incompletos)")
            continue
        for i in range(0, len(segs), 4):
            quad = segs[i:i + 4]
            closed = all(abs(quad[k][1][0] - quad[(k + 1) % 4][0][0]) <= TOL
                         and abs(quad[k][1][1] - quad[(k + 1) % 4][0][1]) <= TOL for k in range(4))
            if not closed:
                problems.append(f"DXF: las líneas {i + 1}-{i + 4} de la capa {layer} no forman un rectángulo cerrado")
                continue
            xs = [p[0] for s in quad for p in s]
            ys = [p[1] for s in quad for p in s]
            layers.setdefault(layer, []).append(Rect(min(xs), max(xs), min(ys), max(ys)))
    return layers, problems, doc.header.get("$INSUNITS")


def _build_rooms(apartments: list[Zone], width: float, length: float) -> list[Room]:
    rooms = []
    for apt in sorted(apartments, key=lambda z: z.id):
        flip_x = apt.rect.xmin > TOL
        flip_y = apt.rect.ymin > TOL
        for key, kind, name, rects in _SW_ROOMS:
            mirrored = tuple(r.mirrored(width, length, flip_x, flip_y) for r in rects)
            rooms.append(Room(f"{apt.id}-{key}", kind, name, apt.id, mirrored))
    return rooms


def _build_doors(strip: Rect) -> list[Rect]:
    return [Rect(x - _DOOR_HALF_WIDTH, x + _DOOR_HALF_WIDTH, y0, y1)
            for x in (strip.xmin, strip.xmax) for (y0, y1) in _DOOR_Y]


def _crosscheck(zones: list[Zone], data: dict, layers: dict[str, list[Rect]], dxf_problems: list[str],
                insunits: int | None) -> list[str]:
    out = list(dxf_problems)
    # 1. stated gross areas against width x height (CSV)
    for z in zones:
        if abs(z.rect.area - z.stated_area_m2) > AREA_TOL_M2:
            out.append(f"CSV {z.id}: área indicada {z.stated_area_m2:.2f} m² ≠ {z.rect.area:.2f} m² de sus límites")
    # 2. CSV against JSON, zone by zone
    jz = {z["id"]: z for z in data.get("zonas", [])}
    csv_ids = {z.id for z in zones}
    for missing in sorted(csv_ids - set(jz)):
        out.append(f"JSON: falta la zona {missing} que aparece en el CSV")
    for extra in sorted(set(jz) - csv_ids):
        out.append(f"CSV: falta la zona {extra} que aparece en el JSON")
    for z in zones:
        j = jz.get(z.id)
        if not j:
            continue
        jr = Rect(j["xmin_m"], j["xmax_m"], j["ymin_m"], j["ymax_m"])
        if not jr.same(z.rect, 1e-9) or abs(j["z_m"] - z.z_m) > 1e-9 or abs(j["area_bruta_m2"] - z.stated_area_m2) > 1e-9:
            out.append(f"CSV y JSON difieren en la zona {z.id}")
    # 3. building extents and areas against the JSON header and the stated program
    lvl1 = [z for z in zones if z.level == 1]
    apts = [z for z in lvl1 if z.kind.startswith("Departamento")]
    strip = [z for z in lvl1 if z.kind.startswith("Franja")]
    if len(apts) != 4 or len(strip) != 1:
        out.append(f"CSV: se esperaban 4 departamentos y 1 franja común en el nivel 1, hay {len(apts)} y {len(strip)}")
        return out
    rects = [z.rect for z in apts + strip]
    fx = max(r.xmax for r in rects) - min(r.xmin for r in rects)
    fy = max(r.ymax for r in rects) - min(r.ymin for r in rects)
    w, ln = data["edificio_m"]
    if abs(fx - w) > TOL or abs(fy - ln) > TOL:
        out.append(f"Huella del CSV {fx:g}×{fy:g} m ≠ edificio_m del JSON {w:g}×{ln:g} m")
    floor = sum(z.rect.area for z in apts + strip)
    if abs(floor - w * ln) > AREA_TOL_M2:
        out.append(f"Departamentos + franja común suman {floor:.2f} m² ≠ huella {w * ln:.2f} m²")
    n_levels = len({z.level for z in zones})
    if len(data["niveles_z_m"]) != n_levels + 1:
        out.append(f"JSON: {len(data['niveles_z_m'])} cotas para {n_levels} niveles del CSV")
    if data.get("departamentos") != 4 * n_levels:
        out.append(f"JSON: departamentos={data.get('departamentos')} ≠ {4 * n_levels}")
    for z in zones:
        if z.rect.area > 0 and z.level - 1 < len(data["niveles_z_m"]) and abs(z.z_m - data["niveles_z_m"][z.level - 1]) > TOL:
            out.append(f"CSV {z.id}: cota z={z.z_m:g} ≠ niveles_z_m[{z.level - 1}] del JSON")
    # the plan repeats on every level
    for z in zones:
        base = next((b for b in lvl1 if b.kind == z.kind and (b.id.split("-", 1)[1] == z.id.split("-", 1)[1])), None)
        if base is None or not base.rect.same(z.rect):
            out.append(f"CSV {z.id}: la geometría no repite la del nivel 1")
    # 4. DXF against the CSV level-1 zones
    if insunits != 6:
        out.append(f"DXF: $INSUNITS={insunits}, se esperaba 6 (metros)")

    def match(layer: str, expected: list[Rect]):
        got = layers.get(layer, [])
        for e in expected:
            if not any(e.same(g, 1e-6) for g in got):
                out.append(f"DXF capa {layer}: no hay un rectángulo igual a {e.as_list()} del CSV")
        for g in got:
            if not any(e.same(g, 1e-6) for e in expected):
                out.append(f"DXF capa {layer}: el rectángulo {g.as_list()} no está en el CSV")

    match("ZONAS_BRUTAS", [z.rect for z in apts + strip])
    match("RESERVAS", [z.rect for z in lvl1 if z.kind.startswith("Reserva")])
    env = layers.get("ENVOLVENTE", [])
    foot = Rect(min(r.xmin for r in rects), max(r.xmax for r in rects), min(r.ymin for r in rects), max(r.ymax for r in rects))
    if len(env) != 1 or not env[0].same(foot):
        out.append("DXF capa ENVOLVENTE: no coincide con la huella del CSV")
    terr = layers.get("TERRENO", [])
    tw, th = data["terreno_m"]
    if len(terr) != 1 or abs(terr[0].width - tw) > TOL or abs(terr[0].height - th) > TOL:
        out.append(f"DXF capa TERRENO no es un rectángulo de {tw:g}×{th:g} m (terreno_m del JSON)")
    # 5. stair and elevator inside the common strip, passage width
    s = strip[0].rect
    for z in lvl1:
        if z.kind.startswith("Reserva") and not z.rect.inside(s):
            out.append(f"CSV {z.id}: la reserva no está dentro de la franja común")
    stair = next(z.rect for z in lvl1 if "escalera" in z.kind)
    passage = s.xmax - stair.xmax
    if abs(passage - 1.20) > 1e-6:
        out.append(f"Paso libre junto a la escalera {passage:.2f} m ≠ 1.20 m")
    return out


def load_architecture(datos_dir: str | Path = DATOS_DIR) -> Architecture:
    """Read CSV, JSON and DXF of `datos_dir`, cross-check them and add the plan's room layout."""
    d = Path(datos_dir)
    csv_p, json_p, dxf_p, pdf_p = d / CSV_NAME, d / JSON_NAME, d / DXF_NAME, d / PDF_NAME
    zones = _read_csv(csv_p)
    data = json.loads(json_p.read_text(encoding="utf-8"))
    layers, dxf_problems, insunits = _read_dxf(dxf_p)
    sha = {p.name: _sha256(p) for p in (csv_p, json_p, dxf_p) if p.exists()}
    if pdf_p.exists():
        sha[pdf_p.name] = _sha256(pdf_p)
    sources = {"csv": CSV_NAME, "json": JSON_NAME, "dxf": DXF_NAME, "plan": ROOM_PLAN_NOTE}
    discrepancies = _crosscheck(zones, data, layers, dxf_problems, insunits)
    arch = Architecture(zones, data, layers, sha, sources, [], [], discrepancies)
    if len(arch.apartments) == 4 and len(arch._by_kind("Franja común")) == 1:
        fp = arch.footprint
        arch.rooms = _build_rooms(arch.apartments, fp.xmax + fp.xmin, fp.ymax + fp.ymin)
        arch.doors = _build_doors(arch.strip)
        # rooms must tile each apartment (plan reading against the CSV gross areas)
        for apt in arch.apartments:
            area = sum(r.area for r in arch.rooms if r.apartment == apt.id)
            if abs(area - apt.rect.area) > AREA_TOL_M2:
                arch.discrepancies.append(
                    f"Plano p. 4: los ambientes de {apt.id} suman {area:.2f} m² ≠ {apt.rect.area:.2f} m² del CSV")
            if not all(rc.inside(apt.rect) for r in arch.rooms if r.apartment == apt.id for rc in r.rects):
                arch.discrepancies.append(f"Plano p. 4: hay ambientes de {apt.id} fuera de su departamento")
    return arch
