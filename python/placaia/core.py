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
