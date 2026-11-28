"""Read-only suggestions derived from the model open in ETABS, so the desktop app can pre-fill its
design form: which load combinations to design with, which cases are seismic, the walls and the
stories each one spans.

These are hints, never decisions. R and the design-displacement factor cannot be derived from the
model, the engineer confirms everything, and nothing here is written back to ETABS. Each section is
read on its own and degrades to a warning, so one unreadable corner of the model never hides the rest.
"""

from __future__ import annotations

import os
import re

from .etabs_live import G_MM_S2, UNITS

# eLoadCaseType
CASE_STATIC, CASE_RESPONSE_SPECTRUM = 1, 4
# eComboType
COMBO_ENVELOPE = 1
# eLoadPatternType
GRAVITY_PATTERNS = {1, 2, 3, 4, 7, 11, 13}  # dead, super dead, live, reduced live, snow, roof live, pattern live
QUAKE_PATTERNS = {5}
WIND_PATTERNS = {6, 19}
# Factors below this are service-level (D + L); strength combinations amplify gravity (1.4D + 1.7L, 1.2D + 1.6L).
STRENGTH_FACTOR = 1.2

_ENVELOPE_NAME = re.compile(r"(?i)(?:^|[^a-z])env")
_DIRECTIONS = {"U1": "X", "U2": "Y", "U3": "Z"}
_MAX_DEPTH = 12


USER_RS_TABLE = "Functions - Response Spectrum - User Defined"


def suggest(model) -> dict:
    """Combination, seismic-case and pier suggestions for the open model (never raises)."""
    warnings: list[str] = []
    kinds = _CaseKinds(model)
    combos = _guard(warnings, "No se pudieron leer las combinaciones de carga.", lambda: _combos(model, kinds), [])
    seismic = _guard(warnings, "No se pudieron leer los casos de carga: escribe los casos sísmicos a mano.",
                     lambda: _seismic_cases(model), [])
    piers = _guard(warnings, "No se pudo leer el rango de pisos de las placas.", lambda: _piers(model), [])
    if kinds.failed:
        warnings.append("No se pudo leer el tipo de algunos casos de carga: sus combinaciones no se marcan solas.")
    return {"combos": combos, "seismic_cases": seismic, "piers": piers,
            "out_dir": _out_dir(model), "warnings": warnings}


def _guard(warnings: list[str], message: str, work, fallback):
    try:
        return work()
    except Exception:  # noqa: BLE001 - best-effort hints: any COM or shape error becomes a warning
        warnings.append(message)
        return fallback


# ---------- load combinations ----------


class _CaseKinds:
    """spectrum | quake | wind | gravity | other | unknown (unreadable) for each load case, read once."""

    def __init__(self, model):
        self.model, self.cache, self.failed = model, {}, False

    def __call__(self, name: str) -> str:
        if name not in self.cache:
            try:
                self.cache[name] = self._read(name)
            except Exception:  # noqa: BLE001 - see _guard
                self.failed = True
                self.cache[name] = "unknown"
        return self.cache[name]

    def _read(self, name: str) -> str:
        case_type = _out(self.model.LoadCases.GetTypeOAPI(name))[0]
        if case_type == CASE_RESPONSE_SPECTRUM:
            return "spectrum"
        if case_type != CASE_STATIC:
            return "other"
        loads = _out(self.model.LoadCases.StaticLinear.GetLoads(name))
        patterns = {self.model.LoadPatterns.GetLoadType(p)[0] for p in loads[2]}
        if patterns & QUAKE_PATTERNS:
            return "quake"
        if patterns & WIND_PATTERNS:
            return "wind"
        return "gravity" if patterns and patterns <= GRAVITY_PATTERNS else "other"


def _combos(model, kinds: _CaseKinds) -> list[dict]:
    names = _names(model.RespCombo.GetNameList())
    return [_judge(model, kinds, n) for n in names]


def _judge(model, kinds: _CaseKinds, name: str) -> dict:
    def result(kind: str, selected: bool, reason: str) -> dict:
        return {"name": name, "selected": selected, "kind": kind, "reason": reason}

    if _ENVELOPE_NAME.search(name) or _combo_type(model, name) == COMBO_ENVELOPE:
        return result("envelope", False, "Envolvente: repite las combinaciones que agrupa.")
    try:
        factors = _leaf_factors(model, name)
    except Exception:  # noqa: BLE001 - see _guard
        return result("other", False, "No se pudo leer qué casos combina: márcala a mano si corresponde.")
    leaf = {case: kinds(case) for case in factors}
    seismic = [c for c, k in leaf.items() if k in ("spectrum", "quake")]
    if seismic:
        many = len(seismic) > 1
        return result("seismic", True, f"Incluye {'los casos sísmicos' if many else 'el caso sísmico'} {', '.join(seismic[:3])}.")
    if "unknown" in leaf.values():
        return result("other", False, "No se pudo leer el tipo de sus casos: márcala a mano si corresponde.")
    if "wind" in leaf.values():
        return result("other", False, "Incluye viento y no sismo: marca solo las que rigen el diseño.")
    if leaf and all(k == "gravity" for k in leaf.values()):
        known = [f for f in factors.values() if f is not None]
        if len(known) < len(factors):
            return result("gravity", True, "Gravedad: no se pudieron leer los factores, confirma que es de resistencia.")
        top = round(max(known), 3)
        if top >= STRENGTH_FACTOR:
            return result("gravity", True, f"Gravedad mayorada (factor máximo {top:g}).")
        return result("service", False, "Servicio (factores de 1 o menos): no es de resistencia.")
    return result("other", False, "No incluye sismo ni es de gravedad.")


def _combo_type(model, name: str) -> int | None:
    try:
        return _out(model.RespCombo.GetTypeOAPI(name))[0]
    except Exception:  # noqa: BLE001 - the name heuristic still applies
        return None


def _leaf_factors(model, name: str, factor: float | None = 1.0, trail: tuple = ()) -> dict[str, float | None]:
    """Load cases a combination ends up using, with the largest absolute factor on each path (None when
    the API does not return scale factors). Nested combinations are expanded."""
    if name in trail or len(trail) > _MAX_DEPTH:
        return {}
    kinds, items, scales = _case_list(model, name)
    out: dict[str, float | None] = {}
    for i, item in enumerate(items):
        f = None if factor is None or scales is None else abs(factor * scales[i])
        found = _leaf_factors(model, item, f, (*trail, name)) if kinds[i] == 1 else {item: f}
        for case, value in found.items():
            if case not in out:
                out[case] = value
            else:  # reached by several paths: keep the largest factor, unknown if any path is unknown
                out[case] = None if value is None or out[case] is None else max(out[case], value)
    return out


def _case_list(model, name: str) -> tuple[tuple, tuple, tuple | None]:
    """(item kinds: 0 case / 1 combination, item names, scale factors or None), whatever the signature."""
    last = None
    for call in ("GetCaseList", "GetCaseList_1"):
        try:
            res = _out(getattr(model.RespCombo, call)(name))
        except (AttributeError, OSError) as e:
            last = e
            continue
        ints = next((x for x in res[1:] if _seq(x) and all(isinstance(v, int) for v in x)), None)
        strs = next((x for x in res[1:] if _seq(x) and all(isinstance(v, str) for v in x)), ())
        flts = next((x for x in res[1:] if _seq(x) and x and all(isinstance(v, float) for v in x)), None)
        if not strs and res[0]:
            raise ValueError(f"ETABS no devolvió los casos de {name}")
        return (tuple(ints) if ints is not None else (0,) * len(strs)), tuple(strs), tuple(flts) if flts else None
    raise last or ValueError(f"ETABS no lista los casos de {name}")


# ---------- seismic cases ----------


def _seismic_cases(model) -> list[dict]:
    out = []
    for name in _names(model.LoadCases.GetNameList()):
        if _out(model.LoadCases.GetTypeOAPI(name))[0] == CASE_RESPONSE_SPECTRUM:
            out.append(_spectrum_case(model, name))
    return out


def _spectrum_case(model, name: str) -> dict:
    case = {"name": name, "direction": None, "spectrum": None}
    rs = model.LoadCases.ResponseSpectrum
    for call in ("GetLoads", "GetCase"):  # GetLoads is what ETABS 23 exposes through comtypes
        try:
            res = _out(getattr(rs, call)(name))
            loads, funcs, scales = res[1], res[2], res[3]
            break
        except Exception:  # noqa: BLE001 - try the next signature
            continue
    else:
        return case
    case["direction"] = _DIRECTIONS.get(str(loads[0]).upper())
    case["spectrum"] = _plateau(model, funcs[0], float(scales[0]))
    return case


def _plateau(model, function: str, scale: float) -> dict:
    """Peak of a user-defined spectrum and the same value in g once the case's scale factor is applied,
    so the engineer can compare it with ZUCS/R. Code-defined spectra are named but not read."""
    info = {"function": function, "peak": None, "scale_factor": scale, "plateau_g": None}
    peak = _user_function_peak(model, function)
    if peak is None:
        return info
    info["peak"] = peak
    units = model.GetPresentUnits()
    if units in UNITS:
        info["plateau_g"] = peak * scale / (G_MM_S2 / UNITS[units][1])
    return info


def _user_function_peak(model, function: str) -> float | None:
    """Largest ordinate of a user response-spectrum function: from the editable-table view ETABS
    always has (decimal comma or point), else through FuncRS.GetUser."""
    try:
        r = model.DatabaseTables.GetTableForDisplayArray(USER_RS_TABLE, [], "All")
        fields, n, data = list(r[2]), r[3], r[4]
        if n and "Name" in fields and "Value" in fields:
            w, i_n, i_v = len(fields), fields.index("Name"), fields.index("Value")
            vals = [float(str(data[k * w + i_v]).replace(",", ".")) for k in range(n)
                    if data[k * w + i_n] == function and data[k * w + i_v] not in (None, "")]
            if vals:
                return max(vals)
    except Exception:  # noqa: BLE001 - fall back to the API
        pass
    try:
        return max(float(v) for v in _out(model.Func.FuncRS.GetUser(function))[2])
    except Exception:  # noqa: BLE001 - code-defined spectrum: named, not read
        return None


# ---------- piers ----------


def _piers(model) -> list[dict]:
    t = model.DatabaseTables.GetTableForDisplayArray("Pier Section Properties", [], "All")
    fields, width = list(t[2]), len(t[2])
    i_story, i_pier = fields.index("Story"), fields.index("Pier")
    seen: dict[str, set[str]] = {}
    for i in range(t[3]):
        row = t[4][i * width:(i + 1) * width]
        seen.setdefault(row[i_pier], set()).add(row[i_story])
    order = {s: k for k, s in enumerate(_stories_bottom_up(model))}
    labelled = [p for p in _names(model.PierLabel.GetNameList()) if p in seen] or list(seen)
    piers = []
    for p in labelled:
        stories = sorted(seen[p], key=lambda s: order.get(s, len(order)))
        piers.append({"pier": p, "from_story": stories[0], "to_story": stories[-1], "stories": len(stories)})
    return piers


def _stories_bottom_up(model) -> list[str]:
    try:
        st = _out(model.Story.GetStories_2())
        return [n for _, n in sorted(zip(st[3], st[2]))]
    except Exception:  # noqa: BLE001 - ETABS lists story names top-down
        return list(reversed(_names(model.Story.GetNameList())))


def _out_dir(model) -> str | None:
    try:
        folder = os.path.dirname(str(model.GetModelFilename(True)))
    except Exception:  # noqa: BLE001 - see _guard
        return None
    return os.path.join(folder, "PlacaIA") if folder else None


# ---------- COM helpers ----------


def _out(ret) -> list:
    """comtypes returns [by-ref outputs..., return code]: check the code and give back the outputs."""
    if not isinstance(ret, (list, tuple)):
        raise ValueError("respuesta inesperada de ETABS")
    if ret[-1] != 0:
        raise RuntimeError(f"ETABS devolvió el código {ret[-1]}")
    return list(ret[:-1])


def _seq(x) -> bool:
    return isinstance(x, (list, tuple))


def _names(ret) -> tuple:
    return tuple(ret[1] or ()) if ret[0] else ()
