"""Context geometry of the whole open ETABS model, read-only: columns, beams, slabs, walls and story levels in
metres, saved as `modelo_etabs.json` (placaia-context/1) next to the design output.

It only translates what ETABS holds (coordinates, section sizes, thicknesses) into one JSON document for the 3D
view and the optional IFC context. Nothing here is a design result: no capacity, ratio or steel quantity, and the
model is never edited. A section ETABS cannot give as a rectangle gets a nominal size and is flagged."""

from __future__ import annotations

import json
import math
from pathlib import Path

from . import etabs_section, etabs_sismo
from .etabs_live import UNITS

FORMAT = "placaia-context/1"
FILE = "modelo_etabs.json"
# Sizes (m) drawn when ETABS gives no rectangular section or thickness; every such element carries `nominal: true`.
NOMINAL = {"column": (0.30, 0.30), "beam": (0.25, 0.50), "slab": 0.20, "wall": 0.20}
FLAT_TOL_M = 0.005  # an area whose points differ less than this in z is a floor
VERTICAL_TOL_M = 0.001  # a frame whose ends differ less than this in plan is a column
MIN_WALL_HEIGHT_M = 0.1


def read(model) -> dict:
    """The context document of the open model. Raises ValueError for unknown ETABS units."""
    units = model.GetPresentUnits()
    if units not in UNITS:
        raise ValueError(f"unidades de ETABS desconocidas: {units}")
    to_m = UNITS[units][1] / 1000.0
    reader = _Reader(model, to_m)
    doc = {
        "format": FORMAT, "model": _name(model), "units": {"length": "m"}, "beam_alignment": "top",
        "stories": reader.stories(), "columns": [], "beams": [], "slabs": [], "walls": [],
    }
    reader.frames(doc)
    reader.areas(doc)
    doc["bounds"] = _bounds(doc)
    doc["warnings"] = reader.warnings(doc)
    return doc


def save(doc: dict, folder: str | Path) -> Path:
    """Write the document as `modelo_etabs.json` in `folder` (created when missing)."""
    path = Path(folder) / FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(doc, indent=1, ensure_ascii=False), encoding="utf-8")
    return path


def load(folder: str | Path) -> dict | None:
    """The saved document of a design folder, or None when it is missing or not a context document."""
    path = Path(folder) / FILE
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) and doc.get("format") == FORMAT else None


def read_sismo(model, doc: dict, *, drift_factor: float | None = None, material: str = etabs_sismo.DEFAULT_MATERIAL,
               cases: list[str] | None = None) -> None:
    """Add the seismic response (`doc["sismo"]`) of the analysed model to `doc`. Read-only; whatever ETABS cannot give
    becomes a warning of the document, never an error."""
    try:
        to_m = UNITS[model.GetPresentUnits()][1] / 1000.0
        sismo = etabs_sismo.read(model, to_m, [s["name"] for s in doc["stories"]], drift_factor=drift_factor,
                                 material=material, cases=cases)
    except Exception as e:  # noqa: BLE001 - a COM error of any kind must not lose the geometry
        doc["warnings"].append(f"no se pudo leer el sismo de ETABS: {e}")
        return
    if sismo is None:
        doc["warnings"].append("el modelo no tiene resultados de análisis: sin sismo en el 3D")
        return
    doc["sismo"] = sismo
    doc["warnings"].extend(w for w in sismo["warnings"] if w not in doc["warnings"])


def write_for(model, folder: str | Path, *, sismo: bool = True, drift_factor: float | None = None,
              material: str = etabs_sismo.DEFAULT_MATERIAL, cases: list[str] | None = None) -> dict:
    """Read the model and save its context in `folder`; returns what the CLI reports. With `sismo` (the default) the
    seismic response is read too; the drift factor falls back to the one the designs of `folder` used."""
    doc = read(model)
    if sismo:
        factor = drift_factor if drift_factor is not None else etabs_sismo.factor_from(folder)
        read_sismo(model, doc, drift_factor=factor, material=material, cases=cases)
    path = save(doc, folder)
    return {"format": FORMAT, "path": str(path), "counts": counts(doc), "warnings": doc["warnings"],
            "sismo": sismo_summary(doc)}


def sismo_summary(doc: dict) -> dict | None:
    """What the report says about the seismic part: how many cases, modes and checked drifts."""
    s = doc.get("sismo")
    if not s:
        return None
    d = s.get("derivas") or {}
    return {"cases": [c["name"] for c in s["cases"]], "modes": len(s["modes"]),
            "drift_checked": len(d.get("filas") or []), "drift_factor": (d.get("parametros") or {}).get("factor")}


def counts(doc: dict) -> dict[str, int]:
    return {k: len(doc.get(k) or []) for k in ("stories", "columns", "beams", "slabs", "walls")}


def _name(model) -> str:
    try:
        return model.GetModelFilename(True) or ""
    except Exception:  # a model without a name yet
        return ""


def _r(v: float) -> float:
    return round(v, 4)


class _Reader:
    def __init__(self, model, to_m: float):
        self.m, self.k = model, to_m
        self._points: dict[str, tuple[float, float, float]] = {}
        self._rect: dict[str, tuple[float, float] | None] = {}
        self._thick: dict[str, float | None] = {}
        self.ignored_areas: list[str] = []

    # ---- stories ----
    def stories(self) -> list[dict]:
        st = self.m.Story.GetStories_2()
        base, names, elev = st[0], list(st[2] or ()), list(st[3] or ())
        out, bottom = [], base
        for name, top in zip(names, elev):  # bottom-up, each with its top elevation
            out.append({"name": name, "z_bottom": _r(bottom * self.k), "z_top": _r(top * self.k)})
            bottom = top
        return out

    # ---- helpers over the COM objects ----
    def point(self, name: str) -> tuple[float, float, float]:
        if name not in self._points:
            x, y, z = self.m.PointObj.GetCoordCartesian(name)[:3]
            self._points[name] = (x * self.k, y * self.k, z * self.k)
        return self._points[name]

    def rectangle(self, prop: str) -> tuple[float, float] | None:
        """(width b along local 2, depth h along local 3) in metres, None when the section is not a rectangle."""
        if prop not in self._rect:
            size = None
            if prop and prop != "None":
                try:
                    r = self.m.PropFrame.GetRectangle(prop)
                    if r[-1] == 0 and r[2] > 0 and r[3] > 0:
                        size = (r[3] * self.k, r[2] * self.k)  # T2 = width, T3 = depth
                except Exception:  # an API without it, or a section that is not a rectangle
                    size = None
            self._rect[prop] = size
        return self._rect[prop]

    def thickness(self, prop: str) -> float | None:
        if prop not in self._thick:
            value = None
            for getter in ("GetWall", "GetSlab", "GetDeck"):
                try:
                    r = getattr(self.m.PropArea, getter)(prop)
                except Exception:
                    continue
                if r[-1] == 0 and r[3] > 0:
                    value = r[3] * self.k
                    break
            self._thick[prop] = value
        return self._thick[prop]

    # ---- frames ----
    def frames(self, doc: dict) -> None:
        frame = self.m.FrameObj
        for name in tuple(frame.GetNameList()[1] or ()):
            p1, p2 = frame.GetPoints(name)[:2]
            a, b = self.point(p1), self.point(p2)
            prop = frame.GetSection(name)[0]  # ETABS names it GetSection for frames (GetProperty for areas)
            size = self.rectangle(prop)
            hlen = math.hypot(b[0] - a[0], b[1] - a[1])
            if hlen < VERTICAL_TOL_M and abs(b[2] - a[2]) > VERTICAL_TOL_M:
                bw, bh = size or NOMINAL["column"]
                doc["columns"].append({
                    "name": name, "section": prop, "x": _r(a[0]), "y": _r(a[1]),
                    "z0": _r(min(a[2], b[2])), "z1": _r(max(a[2], b[2])), "b": _r(bw), "h": _r(bh),
                    "angle_deg": self._angle(name), "nominal": size is None})
            elif hlen >= VERTICAL_TOL_M:
                bw, bh = size or NOMINAL["beam"]
                doc["beams"].append({
                    "name": name, "section": prop, "p1": [_r(v) for v in a], "p2": [_r(v) for v in b],
                    "b": _r(bw), "h": _r(bh), "nominal": size is None})

    def _angle(self, name: str) -> float:
        try:
            return float(self.m.FrameObj.GetLocalAxes(name)[0])
        except Exception:  # the angle is cosmetic: columns are drawn axis-aligned without it
            return 0.0

    # ---- areas ----
    def areas(self, doc: dict) -> None:
        area = self.m.AreaObj
        for name in tuple(area.GetNameList()[1] or ()):
            if self._is_opening(name):
                continue
            pts = [self.point(q) for q in area.GetPoints(name)[1]]
            if len(pts) < 3:
                continue
            story = area.GetLabelFromName(name)[1]
            prop = area.GetProperty(name)[0]
            t = self.thickness(prop)
            zs = [p[2] for p in pts]
            if max(zs) - min(zs) <= FLAT_TOL_M:
                doc["slabs"].append({
                    "name": name, "story": story, "polygon": [[_r(p[0]), _r(p[1])] for p in pts], "z": _r(max(zs)),
                    "thickness": _r(t or NOMINAL["slab"]), "nominal": t is None})
                continue
            ends = etabs_section._plan_ends(sorted({(round(p[0] * 100, 1), round(p[1] * 100, 1)) for p in pts}))
            if ends is None or max(zs) - min(zs) < MIN_WALL_HEIGHT_M:
                self.ignored_areas.append(name)  # inclined or curved: not drawn
                continue
            pier = area.GetPier(name)[0]
            doc["walls"].append({
                "name": name, "pier": None if pier in ("", "None") else pier, "story": story,
                "a": [_r(ends[0][0] / 100), _r(ends[0][1] / 100)], "b": [_r(ends[1][0] / 100), _r(ends[1][1] / 100)],
                "z0": _r(min(zs)), "z1": _r(max(zs)), "thickness": _r(t or NOMINAL["wall"]), "nominal": t is None})

    def _is_opening(self, name: str) -> bool:
        getter = getattr(self.m.AreaObj, "GetOpening", None)
        if getter is None:
            return False
        try:
            return bool(getter(name)[0])
        except Exception:
            return False

    # ---- report ----
    def warnings(self, doc: dict) -> list[str]:
        out = []
        for key, label, size in (("columns", "columnas", NOMINAL["column"]), ("beams", "vigas", NOMINAL["beam"])):
            n = sum(e["nominal"] for e in doc[key])
            if n:
                out.append(f"{n} {label} sin sección rectangular: se dibujan de {size[0]:g} × {size[1]:g} m (tamaño nominal)")
        for key, label, size in (("slabs", "losas", NOMINAL["slab"]), ("walls", "muros", NOMINAL["wall"])):
            n = sum(e["nominal"] for e in doc[key])
            if n:
                out.append(f"{n} {label} sin espesor legible: se dibujan de {size:g} m (tamaño nominal)")
        if self.ignored_areas:
            out.append(f"{len(self.ignored_areas)} áreas inclinadas o curvas no se dibujan: {', '.join(self.ignored_areas[:5])}"
                       + ("…" if len(self.ignored_areas) > 5 else ""))
        if not any(doc[k] for k in ("columns", "beams", "slabs", "walls")):
            out.append("el modelo de ETABS no tiene columnas, vigas, losas ni muros")
        return out


def _bounds(doc: dict) -> dict:
    pts: list[tuple[float, float, float]] = []
    for c in doc["columns"]:
        pts += [(c["x"] - c["b"] / 2, c["y"] - c["h"] / 2, c["z0"]), (c["x"] + c["b"] / 2, c["y"] + c["h"] / 2, c["z1"])]
    for b in doc["beams"]:
        pts += [tuple(b["p1"]), tuple(b["p2"])]
    for s in doc["slabs"]:
        pts += [(x, y, s["z"]) for x, y in s["polygon"]]
    for w in doc["walls"]:
        pts += [(w["a"][0], w["a"][1], w["z0"]), (w["b"][0], w["b"][1], w["z1"])]
    if not pts:
        return {"min": [0.0, 0.0, 0.0], "max": [0.0, 0.0, 0.0]}
    return {"min": [_r(min(p[i] for p in pts)) for i in range(3)], "max": [_r(max(p[i] for p in pts)) for i in range(3)]}
