"""Design-criterion profile for the Python adapters.

Two profiles exist: `"ingeniero"` (the engineer's criterion of Proyecto_BIM, the product default) and
`"e060"` (the behaviour of the engine before the criterion existed, kept so nothing is lost). Every
number and every rule of the engineer's profile lives in placa-core (`criterio.rs`); this module only
reads the engine's parameters, picks the bar-area table, scales the forces of a redundant wall through
the engine, and shapes the traceability block that results carry: which criteria were applied, which
points the source leaves open, and the warnings the engine raised.
"""

from __future__ import annotations

import json
from functools import lru_cache
from typing import Literal

from . import _core
from .model import REBAR

Criterio = Literal["ingeniero", "e060"]
CRITERIOS: tuple[str, ...] = ("ingeniero", "e060")
DEFAULT_CRITERIO: Criterio = "ingeniero"

# What the engine did before the criterion existed (never touched by the engineer's profile).
E060_COVER_CM = 6.0
E060_WEB_SPACINGS = [10, 12.5, 15, 17.5, 20, 25]

REDUNDANT_ID = "CRIT-00-§6.redundante"  # listed as applied only when the wall is redundant
LABELS = {"ingeniero": "Criterio del ingeniero (Proyecto_BIM)", "e060": "E.060"}


def check(criterio: str) -> str:
    """The profile name, or ValueError when it is not one of the two."""
    if criterio not in CRITERIOS:
        raise ValueError(f"criterio desconocido {criterio!r}: usa 'ingeniero' o 'e060'")
    return criterio


@lru_cache(maxsize=1)
def params() -> dict:
    """Parameters of the engineer's criterion, read from placa-core (cover, spacing list, bar tables...)."""
    return json.loads(_core.criterio_params())


def cover(criterio: str) -> float:
    """Concrete face to bar centre (cm): 5 for the engineer's criterion (CRIT-00-§5), 6 as before for E.060."""
    return params()["recubrimiento_cm"] if check(criterio) == "ingeniero" else E060_COVER_CM


def spacing_list(criterio: str) -> list[float]:
    """Standard bar spacings (cm) a web may use: the engineer's 7.5-25 list, or the grid used before."""
    return list(params()["espaciamientos_cm"]) if check(criterio) == "ingeniero" else list(E060_WEB_SPACINGS)


def min_shear_spacing(criterio: str) -> float:
    """Smallest horizontal-bar spacing (cm) a story's shear design may end at before the bar is upsized:
    the smallest value of the engineer's list, or the 10 cm the office practice used under E.060."""
    return params()["espaciamientos_cm"][0] if check(criterio) == "ingeniero" else 10.0


@lru_cache(maxsize=2)
def _bar_tables() -> dict[str, dict]:
    return {b["designation"]: b for b in params()["barras"]}


def bar_area(designation: str, criterio: str, etapa: Literal["predim", "final"] = "final") -> float:
    """Area (cm²) of a bar. E.060: the catalogue of `model.REBAR`. Engineer: the rounded table of the
    predimensioning sheet or π·d²/4 of the final check, for the bars the engineer's table lists (a bar
    outside it, such as 1 3/8", keeps its catalogue area and is reported by `outside_table`)."""
    if designation not in REBAR:
        raise ValueError(f"unknown bar diameter {designation}")
    if check(criterio) == "ingeniero" and designation in _bar_tables():
        return _bar_tables()[designation][etapa]
    return REBAR[designation][1]


def bar_diameter(designation: str, criterio: str) -> float:
    """Nominal diameter (cm): the engineer's table (5/8" = 1.5875) or the catalogue's."""
    if designation not in REBAR:
        raise ValueError(f"unknown bar diameter {designation}")
    if check(criterio) == "ingeniero" and designation in _bar_tables():
        return _bar_tables()[designation]["diameter"]
    return REBAR[designation][0]


def outside_table(designations, criterio: str) -> list[str]:
    """Bars used that the engineer's table does not list (only meaningful for the engineer's profile)."""
    if check(criterio) != "ingeniero":
        return []
    return sorted({d for d in designations if d in REBAR and d not in _bar_tables()})


def apply_redundancy(rows: list[dict], redundante: bool) -> list[dict]:
    """Forces of a redundant wall multiplied by 1.25 (CRIT-00-§6) by the engine; unchanged otherwise."""
    if not redundante:
        return rows
    return json.loads(_core.apply_redundancy(json.dumps(rows), True))


def spacing_label(spacing_cm: float, kind: Literal["web", "tie"] = "web") -> str:
    """Spacing as the engineer's drawings write it (0.175 for web bars, .10 for ties; CRIT-03-§3)."""
    return _core.spacing_label(float(spacing_cm), kind)


def tie_label(spacing_cm: float) -> str:
    return spacing_label(spacing_cm, "tie")


def _entry(c: dict) -> dict:
    return {"id": c["id"], "descripcion": c["descripcion"], "formula": c["formula"], "fuente": c["fuente"],
            "estado": c["estado"], "implementado": c["implementado"], "verificado": c["verificado"],
            "referencia": c["referencia"]}


def applied(modules, criterio: str) -> list[dict]:
    """Criteria the engine applies under the profile (empty for E.060). Each item of `modules` is an
    engine module name (all its applied criteria) or one criterion id such as "CRIT-00-§4.areas"."""
    out: list[dict] = []
    if check(criterio) != "ingeniero":
        return out
    by_id = {c["id"]: c for c in registry()}
    for m in modules:
        if m.startswith("CRIT-"):
            if m in by_id and by_id[m]["implementado"]:
                out.append(by_id[m])
        else:
            out += [_entry(c) for c in json.loads(_core.criterio_for_module(m, "ingeniero"))]
    seen: set[str] = set()
    return [c for c in out if not (c["id"] in seen or seen.add(c["id"]))]


def pending(modules, criterio: str) -> list[dict]:
    """Criteria of `modules` that stay open in the source: the engine did not decide them."""
    out: list[dict] = []
    for m in modules:
        out += [_entry(c) for c in json.loads(_core.criterio_pendientes(m, check(criterio)))]
    return out


def registry() -> list[dict]:
    """Every criterion of the engineer's repository, applied or pending."""
    return [_entry(c) for c in json.loads(_core.criterio_registry())]


def merge_warnings(*groups) -> list[dict]:
    """Warnings of several engine calls: one per (criterion, kind, article), in first-seen order, with
    the number of distinct cases (`casos`) so a rule repeated in every wall reads as one line."""
    by_key: dict[tuple, dict] = {}
    for group in groups:
        for w in group or ():
            key = (w["criterio"], w["tipo"], w.get("articulo"))
            if key not in by_key:
                by_key[key] = {**w, "casos": 1, "_msgs": {w["mensaje"]}}
            elif w["mensaje"] not in by_key[key]["_msgs"]:
                by_key[key]["_msgs"].add(w["mensaje"])
                by_key[key]["casos"] += 1
    out = []
    for w in by_key.values():  # first-seen order; repeated cases summarised on the first message
        n = w.pop("_msgs") and w["casos"]
        if n > 1:
            w["mensaje"] = f"{w['mensaje']} (y {n - 1} casos similares más)"
        out.append(w)
    return out


def block(criterio: str, modules=(), warnings=(), redundante: bool = False, extra=()) -> dict:
    """Traceability block of a result: profile, criteria applied (ids with their source and status),
    points the source leaves open, and the warnings the engine raised. `extra` adds notes of the
    adapter itself (bars outside the table, for instance) in the engine's warning shape."""
    criterio = check(criterio)
    ids = [m for m in modules if not m.startswith("CRIT-")]
    return {"perfil": criterio, "etiqueta": LABELS[criterio], "redundante": bool(redundante),
            "criterios": [c for c in applied(modules, criterio) if redundante or c["id"] != REDUNDANT_ID],
            "pendientes": pending(ids, criterio), "advertencias": merge_warnings(warnings, extra)}


def warn(criterio_id: str, mensaje: str, tipo: str = "pendiente", articulo: str | None = None) -> dict:
    """A warning raised by the adapter, in the engine's shape."""
    return {"criterio": criterio_id, "tipo": tipo, "articulo": articulo, "mensaje": mensaje}


def table_warnings(designations, criterio: str) -> list[dict]:
    """Warning for bars outside the engineer's bar table (CRIT-00-§4.areas)."""
    out = outside_table(designations, criterio)
    if not out:
        return []
    return [warn("CRIT-00-§4.areas", f"La tabla del ingeniero no lista {', '.join(out)}: se usó el área del catálogo "
                 "de PlacaIA; el criterio no dice qué área usar.")]


def trace_entries(result: dict) -> list[dict]:
    """Criteria of a result in the shape of `runs` articles (code, description, verified, reference),
    so a run records them beside the E.060 articles it applied."""
    block_ = result.get("criterio")
    if not isinstance(block_, dict):
        return []
    return [{"code": c["id"], "description": c["descripcion"], "verified": c["verificado"], "reference": c["referencia"]}
            for c in block_.get("criterios", [])]
