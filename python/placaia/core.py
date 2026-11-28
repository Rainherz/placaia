"""Thin wrappers over the Rust engine. All design numbers come from placa-core."""

from __future__ import annotations

import json
from typing import Literal

from . import _core
from .criterio import DEFAULT_CRITERIO, check as _check_criterio
from .model import Wall

Sign = Literal["as_exported", "inverted"]


def verify(wall: Wall, forces: list[dict], sign: Sign = "as_exported") -> dict:
    """Check every ETABS pier-force row against the strong- and weak-axis diagrams."""
    out = _core.verify(json.dumps(wall.section()), json.dumps(wall.material), json.dumps(forces), sign)
    return json.loads(out)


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
    `advertencias` of the criterion."""
    out = _core.check_boundaries(
        json.dumps(wall.section()), json.dumps(wall.material), json.dumps(forces), sign,
        json.dumps({"delta_u": delta_u, "hm": hm}), _check_criterio(criterio),
    )
    return json.loads(out)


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
    out = _core.check_biaxial(json.dumps(wall.section()), json.dumps(wall.material), json.dumps(forces), sign, angles)
    return json.loads(out)


def beam_simple(length_m: float, w_kn_m: float, b_cm: float, h_cm: float, fc_mpa: float,
                elements: int = 8) -> dict:
    """Simply supported beam under a uniform total load (kN/m, self weight included), solved by
    placa-core with the stiffness method: reactions, Vmax, Mmax and their positions, midspan
    deflection (m) and the closed form beside it. Raises ValueError on invalid input."""
    data = {"length_m": length_m, "w_kn_m": w_kn_m, "elements": elements,
            "section": {"b_cm": b_cm, "h_cm": h_cm, "fc_mpa": fc_mpa}}
    return json.loads(_core.beam_simple(json.dumps(data)))
