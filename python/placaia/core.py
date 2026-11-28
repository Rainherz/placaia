"""Thin wrappers over the Rust engine. All design numbers come from placa-core."""

from __future__ import annotations

import hashlib
import json
from collections import OrderedDict
from collections.abc import Callable, Sequence
from typing import Literal

from . import _core
from .criterio import DEFAULT_CRITERIO, check as _check_criterio
from .model import Wall

Sign = Literal["as_exported", "inverted"]

# Design memory. The engine is a pure function of its JSON arguments (and of the engine version, constant for
# the process), so a result is stored under the SHA-256 of the arguments and returned again, as a fresh parse,
# whenever the same section, material, forces and parameters come back: boundary / middle-layer / closer-bar
# retries and the final per-sign checks of a group repeat many calls verbatim. Bounded, FIFO eviction; it only
# ever skips recomputation, never changes a number, and has no persistence to invalidate.
_MEMO: OrderedDict[tuple, str] = OrderedDict()
_MEMO_MAX = 512


def _digest(*parts: str) -> str:
    h = hashlib.sha256()
    for p in parts:
        h.update(p.encode("utf-8"))
        h.update(b"\x00")
    return h.hexdigest()


def _remember(key: tuple, value: str) -> None:
    _MEMO[key] = value
    while len(_MEMO) > _MEMO_MAX:
        _MEMO.popitem(last=False)


def _memoised(name: str, args: Sequence[str], compute: Callable[[], str]) -> dict:
    key = (name, _digest(*args))
    hit = _MEMO.get(key)
    if hit is None:
        hit = compute()
        _remember(key, hit)
    return json.loads(hit)


def clear_memo() -> None:
    """Forget every memoised engine result (tests, memory pressure)."""
    _MEMO.clear()


def verify(wall: Wall, forces: list[dict], sign: Sign = "as_exported") -> dict:
    """Check every ETABS pier-force row against the strong- and weak-axis diagrams."""
    args = (json.dumps(wall.section()), json.dumps(wall.material), json.dumps(forces), sign)
    return _memoised("verify", args, lambda: _core.verify(*args))


def interaction(wall: Wall, axis: Literal["strong", "weak"] = "strong") -> dict:
    return json.loads(_core.interaction(json.dumps(wall.section()), json.dumps(wall.material), axis))


def capacity(wall: Wall, p: float, sign: float, axis: str = "strong", kind: str = "nominal") -> float:
    """Moment capacity (tonf·m) at axial load p (tonf, compression positive)."""
    return _core.capacity(json.dumps(wall.section()), json.dumps(wall.material), axis, p, sign, kind)


def design_shear(*, criterio: str = DEFAULT_CRITERIO, **inputs) -> dict:
    """In-plane shear design. `criterio` selects the engineer's rules or E.060; the result carries the
    engine's `advertencias` (pending points, E.060 differences) and the profile."""
    return json.loads(_core.design_shear(json.dumps(inputs), _check_criterio(criterio)))


def web_check(*, criterio: str = DEFAULT_CRITERIO, **inputs) -> dict:
    """Minimum distributed web steel (E.060 11.10.7 / 21.9.4, 11.10.10) of a wall web, from placa-core.
    Inputs: vu (tonf), acw (cm²), thickness (cm), material, and horizontal / vertical as
    {"bar_area": cm², "spacing": cm, "layers": n} (each optional). Returns the requirement and,
    per direction given, the required and provided ratio, the spacing limit and ok. Under the engineer's
    criterion the vertical ratio must reach 0.0025 and the E.060 horizontal minimum and spacing limit are
    reported in `advertencias` instead of failing the check."""
    return json.loads(_core.web_check(json.dumps(inputs), _check_criterio(criterio)))


def check_boundaries(wall: Wall, forces: list[dict], delta_u: float, hm: float, sign: Sign = "as_exported",
                     criterio: str = DEFAULT_CRITERIO) -> list[dict]:
    """Boundary-element check at both wall ends. delta_u in cm, hm in m. Each end carries the engine's
    `advertencias` of the criterion. The profile is part of the memo key."""
    args = (json.dumps(wall.section()), json.dumps(wall.material), json.dumps(forces), sign,
            json.dumps({"delta_u": delta_u, "hm": hm}), _check_criterio(criterio))
    return _memoised("check_boundaries", args, lambda: _core.check_boundaries(*args))


def design_confinement(*, criterio: str = DEFAULT_CRITERIO, **inputs) -> dict:
    return json.loads(_core.design_confinement(json.dumps(inputs), _check_criterio(criterio)))


def spectrum(z: float, u: float, s: float, tp: float, tl: float, r: float, g: float = 9.80665,
             t_max: float = 10.0, dt: float = 0.02, short_period: bool = False) -> dict:
    """E.030 design spectrum Sa(T) computed by placa-core (g = 9.80665 gives m/s²).
    short_period adds C = 1 + 7.5·T/Tp below 0.2·Tp, as in the office spectrum files."""
    data = {"z": z, "u": u, "s": s, "tp": tp, "tl": tl, "r": r, "g": g, "short_period": short_period}
    return json.loads(_core.spectrum(json.dumps(data), t_max, dt))


def dynamic_shear_check(v_static: float, v_dynamic: float, regular: bool) -> dict:
    """Minimum dynamic base shear (E.030-2018 art. 29.4) by placa-core: ratio Vd/Vs, required ratio
    (0.80 regular, 0.90 irregular), ok and scale_factor = max(1, required·Vs/Vd) for all dynamic
    results except displacements. Both shears in the same unit. Raises ValueError if not positive."""
    data = {"v_static": v_static, "v_dynamic": v_dynamic, "regular": regular}
    return json.loads(_core.dynamic_shear_check(json.dumps(data)))


def drift_check(elastic: float, factor: float, material: str = "concreto_armado") -> dict:
    """Story drift check (E.030-2018 arts. 31 and 32) by placa-core: inelastic = factor x elastic drift against the
    limit of the material (concreto_armado 0.007). Returns inelastic, limit, ratio, ok and the articles
    (verified: false). The factor (e.g. 0.85*R) is the engineer's. Raises ValueError on invalid input."""
    data = {"elastic": elastic, "factor": factor, "material": material}
    return json.loads(_core.drift_check(json.dumps(data)))


def articles(module: str = "all") -> list[dict]:
    """Code articles applied by the engine (all, or one module such as "shear"), each with its verification state."""
    return json.loads(_core.articles(module))


def takeoff(*, criterio: str = DEFAULT_CRITERIO, **inputs) -> dict:
    """Steel take-off (kg) of a story group, computed by placa-core (see crates/placa-core/src/takeoff.rs)."""
    return json.loads(_core.takeoff(json.dumps(inputs), _check_criterio(criterio)))


def predim_nucleo(**inputs) -> dict:
    """The engineer's predimensioning sheet end to end (CRIT-01 / CRIT-02): end steel, web steel, neutral
    axis c, need and length of the boundary element, edge ratio. Computed by placa-core."""
    return json.loads(_core.predim_nucleo(json.dumps(inputs)))


def check_biaxial(wall: Wall, forces: list[dict], sign: Sign = "as_exported", angles: int = 72) -> dict:
    """Biaxial P-M2-M3 check by placa-core: demand/capacity along the demand direction at Pu."""
    return check_biaxial_signs(wall, forces, (sign,), angles)[sign]


def check_biaxial_signs(wall: Wall, forces: list[dict], signs: Sequence[Sign] = ("as_exported", "inverted"),
                        angles: int = 72) -> dict[str, dict]:
    """`check_biaxial` for several sign conventions with one engine call: the contour at each Pu does not depend
    on the sign, so it is built once. Each sign's result is the one a call for that sign alone gives and is
    memoised, so asking for the signs one at a time afterwards is free."""
    signs = tuple(dict.fromkeys(signs))
    sec, mat, rows = json.dumps(wall.section()), json.dumps(wall.material), json.dumps(forces)
    keys = {sg: ("check_biaxial", _digest(sec, mat, rows, sg, str(angles))) for sg in signs}
    found = {sg: _MEMO[keys[sg]] for sg in signs if keys[sg] in _MEMO}  # read before inserting: eviction is FIFO
    missing = [sg for sg in signs if sg not in found]
    if missing:
        out = json.loads(_core.check_biaxial_signs(sec, mat, rows, json.dumps(missing), angles))
        for sg, result in zip(missing, out):
            found[sg] = json.dumps(result)
            _remember(keys[sg], found[sg])
    return {sg: json.loads(found[sg]) for sg in signs}


def biaxial_first_failure(wall: Wall, forces: list[dict], signs: Sequence[Sign] = ("as_exported", "inverted"),
                          angles: int = 72) -> int | None:
    """Index in `forces` of the first row that fails the biaxial check under any of `signs`, or None when every row
    passes: the verdict of `check_biaxial` without computing the rows after the first failure. For screening many
    candidate sections; put the rows most likely to fail first."""
    return _core.biaxial_first_failure(
        json.dumps(wall.section()), json.dumps(wall.material), json.dumps(forces), json.dumps(list(signs)), angles)


def biaxial_first_failures(sections: Sequence[str], material: dict, forces: list[dict],
                           signs: Sequence[Sign] = ("as_exported", "inverted"), angles: int = 72) -> list[int | None]:
    """`biaxial_first_failure` for several sections (each given as its section JSON) against the same rows, in one
    parallel engine call: one entry per section, in order."""
    out = _core.biaxial_first_failures(
        "[" + ",".join(sections) + "]", json.dumps(material), json.dumps(forces), json.dumps(list(signs)), angles)
    return json.loads(out)


def beam_simple(length_m: float, w_kn_m: float, b_cm: float, h_cm: float, fc_mpa: float,
                elements: int = 8) -> dict:
    """Simply supported beam under a uniform total load (kN/m, self weight included), solved by
    placa-core with the stiffness method: reactions, Vmax, Mmax and their positions, midspan
    deflection (m) and the closed form beside it. Raises ValueError on invalid input."""
    data = {"length_m": length_m, "w_kn_m": w_kn_m, "elements": elements,
            "section": {"b_cm": b_cm, "h_cm": h_cm, "fc_mpa": fc_mpa}}
    return json.loads(_core.beam_simple(json.dumps(data)))
