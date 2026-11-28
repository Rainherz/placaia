"""Thin wrappers over the Rust engine. All design numbers come from placa-core."""

from __future__ import annotations

import json
from typing import Literal

from . import _core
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


def design_shear(**inputs) -> dict:
    return json.loads(_core.design_shear(json.dumps(inputs)))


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
    out = _core.check_biaxial(json.dumps(wall.section()), json.dumps(wall.material), json.dumps(forces), sign, angles)
    return json.loads(out)
