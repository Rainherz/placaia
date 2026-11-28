"""Plain data shared by the adapters. Units: cm and kg/cm²."""

from __future__ import annotations

from dataclasses import dataclass, field

# Nominal diameter (cm) and area (cm²) of Peruvian rebar, keyed by its inch designation.
REBAR = {
    '3/8"': (0.95, 0.71),
    '1/2"': (1.27, 1.29),
    '5/8"': (1.59, 1.99),
    '3/4"': (1.91, 2.84),
    '1"': (2.54, 5.10),
    '1 3/8"': (3.58, 10.06),
}


@dataclass
class Wall:
    """Wall cross-section: orthogonal outline split into rects, plus longitudinal bars."""

    rects: list[dict]
    bars: list[dict]
    material: dict
    polygon: list[tuple[float, float]] = field(default_factory=list)
    web: float | None = None  # in-plane shear web thickness (cm) when it is not the thinnest strip
    cores: list[dict] = field(default_factory=list)  # confined cores {x, y, w, h} (cm), for drawings
    webs: list[dict] = field(default_factory=list)  # walls along the length {t, l} (cm): in-plane shear area
    # Transverse detail per core, same order as `cores`: {"detail": "special" | "ordinary" | "none", ...} as the
    # engine decided it from the boundary-element check. Empty: every core is detailed as special.
    core_details: list[dict] = field(default_factory=list)
    # Where the local section sits in plan (ETABS pier axis angle and the section origin in pier-local
    # coordinates, cm); None for CSiCOL imports and older section files. Lets the 3D model place it.
    placement: dict | None = None
    # Design criterion the section was built under ("ingeniero" or "e060"): it sets the drawing notation.
    criterio: str = "e060"

    def section(self) -> dict:
        return {"rects": self.rects, "bars": self.bars}

    def with_diameters(self, replace: dict[str, str]) -> Wall:
        """Same layout with some bar diameters swapped, e.g. {'1"': '3/4"'}."""
        unknown = [d for d in replace.values() if d not in REBAR]
        if unknown:
            raise ValueError(f"unknown bar diameter(s): {', '.join(unknown)}; use one of {', '.join(REBAR)}")
        bars = []
        for b in self.bars:
            new = replace.get(b["designation"])
            bars.append({**b, "designation": new, "area": REBAR[new][1]} if new else dict(b))
        return Wall(rects=self.rects, bars=bars, material=self.material, polygon=self.polygon, web=self.web, cores=self.cores, webs=self.webs,
                    core_details=self.core_details, placement=self.placement, criterio=self.criterio)

    @property
    def steel_area(self) -> float:
        return sum(b["area"] for b in self.bars)

    @property
    def concrete_area(self) -> float:
        return sum(r["w"] * r["h"] for r in self.rects)
