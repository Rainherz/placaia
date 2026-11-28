"""Thin wrappers over the Rust engine. All design numbers come from placa-core."""

from __future__ import annotations

import json
import math
from typing import Any, Literal

from . import _core
from .model import Wall

Sign = Literal["as_exported", "inverted"]


def _unbounded(v: float | None) -> float:
    """The engine's JSON carries an unbounded ratio (no capacity at that Pu) as null; read it as ∞."""
    return math.inf if v is None else v


def json_safe(obj: Any) -> Any:
    """Replace non-finite floats with None so the result is valid JSON (no Infinity / NaN)."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: json_safe(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [json_safe(v) for v in obj]
    return obj


def verify(wall: Wall, forces: list[dict], sign: Sign = "as_exported") -> dict:
    """Check every ETABS pier-force row against the strong- and weak-axis diagrams.
    Unbounded demand/capacity ratios come back as math.inf."""
    out = json.loads(_core.verify(json.dumps(wall.section()), json.dumps(wall.material), json.dumps(forces), sign))
    for c in out["checks"]:
        for axis in ("strong", "weak"):
            c[axis]["demand_capacity"] = _unbounded(c[axis]["demand_capacity"])
    out["max_demand_capacity"] = _unbounded(out["max_demand_capacity"])
    return out


def interaction(wall: Wall, axis: Literal["strong", "weak"] = "strong") -> dict:
    return json.loads(_core.interaction(json.dumps(wall.section()), json.dumps(wall.material), axis))


def capacity(wall: Wall, p: float, sign: float, axis: str = "strong", kind: str = "nominal") -> float:
    """Moment capacity (tonf·m) at axial load p (tonf, compression positive)."""
    return _core.capacity(json.dumps(wall.section()), json.dumps(wall.material), axis, p, sign, kind)


def design_shear(**inputs) -> dict:
    return json.loads(_core.design_shear(json.dumps(inputs)))


def web_check(**inputs) -> dict:
    """Minimum distributed web steel (E.060 11.10.7 / 21.9.4, 11.10.10) of a wall web, from placa-core.
    Inputs: vu (tonf), acw (cm²), thickness (cm), material, and horizontal / vertical as
    {"bar_area": cm², "spacing": cm, "layers": n} (each optional). Returns the requirement and,
    per direction given, the required and provided ratio, the spacing limit and ok."""
    return json.loads(_core.web_check(json.dumps(inputs)))


def check_boundaries(wall: Wall, forces: list[dict], delta_u: float, hm: float, sign: Sign = "as_exported") -> list[dict]:
    """Boundary-element check at both wall ends. delta_u in cm, hm in m."""
    out = _core.check_boundaries(
        json.dumps(wall.section()), json.dumps(wall.material), json.dumps(forces), sign,
        json.dumps({"delta_u": delta_u, "hm": hm}),
    )
    return json.loads(out)


def design_confinement(**inputs) -> dict:
    return json.loads(_core.design_confinement(json.dumps(inputs)))


def spectrum(z: float, u: float, s: float, tp: float, tl: float, r: float, g: float = 9.80665,
             t_max: float = 10.0, dt: float = 0.02, short_period: bool = False) -> dict:
    """E.030 design spectrum Sa(T) computed by placa-core (g = 9.80665 gives m/s²).
    short_period adds C = 1 + 7.5·T/Tp below 0.2·Tp, as in the office spectrum files."""
    data = {"z": z, "u": u, "s": s, "tp": tp, "tl": tl, "r": r, "g": g, "short_period": short_period}
    return json.loads(_core.spectrum(json.dumps(data), t_max, dt))


def articles(module: str = "all") -> list[dict]:
    """Code articles applied by the engine (all, or one module such as "shear"), each with its verification state."""
    return json.loads(_core.articles(module))


def takeoff(**inputs) -> dict:
    """Steel take-off (kg) of a story group, computed by placa-core (see crates/placa-core/src/takeoff.rs)."""
    return json.loads(_core.takeoff(json.dumps(inputs)))


def check_biaxial(wall: Wall, forces: list[dict], sign: Sign = "as_exported", angles: int = 72) -> dict:
    """Biaxial P-M2-M3 check by placa-core: demand/capacity along the demand direction at Pu."""
    out = json.loads(_core.check_biaxial(json.dumps(wall.section()), json.dumps(wall.material), json.dumps(forces), sign, angles))
    for c in out["checks"]:
        c["demand_capacity"] = _unbounded(c["demand_capacity"])
    out["max_demand_capacity"] = _unbounded(out["max_demand_capacity"])
    return out


def beam_simple(length_m: float, w_kn_m: float, b_cm: float, h_cm: float, fc_mpa: float,
                elements: int = 8) -> dict:
    """Simply supported beam under a uniform total load (kN/m, self weight included), solved by
    placa-core with the stiffness method: reactions, Vmax, Mmax and their positions, midspan
    deflection (m) and the closed form beside it. Raises ValueError on invalid input."""
    data = {"length_m": length_m, "w_kn_m": w_kn_m, "elements": elements,
            "section": {"b_cm": b_cm, "h_cm": h_cm, "fc_mpa": fc_mpa}}
    return json.loads(_core.beam_simple(json.dumps(data)))
