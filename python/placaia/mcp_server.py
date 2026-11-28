"""MCP server: lets an LLM read the office files and run the deterministic engine.

The LLM proposes and explains; every number comes from placa-core. There is deliberately no
approval tool: approving a design is the engineer's decision, recorded outside this server.
Run with `placaia-mcp` (stdio).
"""

from __future__ import annotations

from collections import Counter
from functools import lru_cache
from pathlib import Path
from typing import Literal

from mcp.server.mcpserver import MCPServer

from . import core, csicol, dxf, etabs, ifc
from .model import REBAR, Wall

Sign = Literal["as_exported", "inverted"]

mcp = MCPServer(
    "placaia",
    instructions=(
        "Tools for checking reinforced-concrete shear walls under the Peruvian E.060 code. "
        "Never compute capacities yourself: call check_wall or design_shear. "
        "The ETABS-to-section moment sign must be confirmed by the engineer; report both if unsure. "
        "You can propose alternatives with replace_diameters, but only the engineer approves a design."
    ),
)


@lru_cache(maxsize=16)
def _wall(cdb_path: str) -> Wall:
    return csicol.read_cdb(cdb_path)


@lru_cache(maxsize=16)
def _forces(etabs_path: str, pier: str | None) -> tuple[dict, ...]:
    rows = etabs.read_pier_forces(etabs_path, pier=pier)
    if not rows:
        raise ValueError(f"no pier-force rows for pier {pier!r} in {Path(etabs_path).name}")
    return tuple(rows)


def _load(cdb_path: str, replace_diameters: dict[str, str] | None) -> Wall:
    wall = _wall(cdb_path)
    return wall.with_diameters(replace_diameters) if replace_diameters else wall


@mcp.tool()
def read_wall(cdb_path: str) -> dict:
    """Summarise a CSiCOL section (.CDB): bar count per diameter, steel area, ratio and materials."""
    w = _wall(cdb_path)
    return {
        "bars": dict(Counter(b["designation"] for b in w.bars)),
        "steel_area_cm2": round(w.steel_area, 2),
        "concrete_area_cm2": round(w.concrete_area, 2),
        "rho": w.steel_area / w.concrete_area,
        "fc_kg_cm2": w.material["fc"],
        "fy_kg_cm2": w.material["fy"],
        "available_diameters": list(REBAR),
    }


@mcp.tool()
def check_wall(
    cdb_path: str,
    etabs_path: str,
    pier: str | None = None,
    sign: Sign = "as_exported",
    replace_diameters: dict[str, str] | None = None,
) -> dict:
    """Check every ETABS pier-force combination against the E.060 P-M diagrams (both axes).
    replace_diameters swaps bar sizes to test an alternative, e.g. {'1"': '3/4"'}."""
    wall = _load(cdb_path, replace_diameters)
    forces = list(_forces(etabs_path, pier))
    r = core.verify(wall, forces, sign=sign)
    failures = []
    for c in r["checks"]:
        if not (c["strong"]["inside"] and c["weak"]["inside"]):
            f = c["force"]
            failures.append({
                "story": f["story"], "combo": f["combo"], "location": f["location"], "pu_t": round(c["pu"], 1),
                "dc_strong": round(c["strong"]["demand_capacity"], 3), "dc_weak": round(c["weak"]["demand_capacity"], 3),
            })
    return {
        "passes": r["passes"],
        "combinations": len(forces),
        "max_demand_capacity": r["max_demand_capacity"],
        "failures": failures,
        "steel_area_cm2": round(wall.steel_area, 2),
        "rho": wall.steel_area / wall.concrete_area,
        "sign": sign,
    }


@mcp.tool()
def design_shear(
    cdb_path: str,
    etabs_path: str,
    story: str,
    hm: float,
    pier: str | None = None,
    sign: Sign = "as_exported",
    r: float = 6.0,
    bar: str = '3/8"',
    layers: int = 2,
) -> dict:
    """In-plane shear design (E.060) for the combination with the largest |V2| in `story`.
    hm is the total wall height in metres and must come from the engineer's model."""
    wall = _wall(cdb_path)
    if bar not in REBAR:
        raise ValueError(f"unknown bar diameter {bar}")
    rows = [f for f in _forces(etabs_path, pier) if f["story"] == story]
    if not rows:
        raise ValueError(f"no combinations for story {story}")
    g = max(rows, key=lambda f: abs(f["v2"]))
    k = 1.0 if sign == "as_exported" else -1.0
    m3 = k * g["m3"]
    mn = core.capacity(wall, -g["p"], 1.0 if m3 >= 0 else -1.0, axis="strong", kind="nominal")
    ys = [y for _, y in wall.polygon]  # CSiCOL y runs along the wall length
    web = min(rect["w"] for rect in wall.rects)  # thinnest strip = web thickness
    result = core.design_shear(
        vua=abs(g["v2"]), mua=abs(m3), mn=mn, r=r, hm=hm, lm=(max(ys) - min(ys)) / 100, thickness=web,
        material=wall.material, bar_area=REBAR[bar][1], layers=layers,
    )
    return {**result, "mn": mn, "governing": {k_: g[k_] for k_ in ("story", "combo", "location", "v2", "m3", "p")}}


@mcp.tool()
def check_boundary_elements(
    cdb_path: str,
    etabs_path: str,
    story: str,
    delta_u: float,
    hm: float,
    pier: str | None = None,
    sign: Sign = "as_exported",
    location: str = "Bottom",
) -> dict:
    """Need and length of boundary elements at both wall ends (E.060 21.9.7), for the combinations
    of `story` at `location`. delta_u (design top displacement, cm) and hm (total height, m) must
    come from the engineer's ETABS model; never assume them."""
    rows = [f for f in _forces(etabs_path, pier) if f["story"] == story and f["location"] == location]
    if not rows:
        raise ValueError(f"no combinations for story {story} at {location}")
    ends = core.check_boundaries(_wall(cdb_path), rows, delta_u=delta_u, hm=hm, sign=sign)
    return {"story": story, "location": location, "sign": sign, "ends": ends}


@mcp.tool()
def design_confinement(
    b: float, h: float, db_long: str, hx: float, tie: str, fc: float, fy: float, cover_to_tie: float = 2.0
) -> dict:
    """Ties for a boundary-element core of b x h cm (b across the wall thickness): spacing s and
    number of legs in each direction. db_long is the smallest longitudinal bar in the core and hx
    the largest spacing between laterally supported bars (cm)."""
    for d in (db_long, tie):
        if d not in REBAR:
            raise ValueError(f"unknown bar diameter {d}")
    return core.design_confinement(
        b=b, h=h, cover_to_tie=cover_to_tie, db_long=REBAR[db_long][0], hx=hx, tie_area=REBAR[tie][1],
        material={"fc": fc, "fy": fy},
    )


@mcp.tool()
def export_dxf(cdb_path: str, out_path: str, name: str, replace_diameters: dict[str, str] | None = None) -> dict:
    """Write the reinforcement detail as DXF (AutoCAD, LibreCAD or any viewer)."""
    path = dxf.write_section(_load(cdb_path, replace_diameters), out_path, name=name)
    return {"path": str(path)}


@mcp.tool()
def export_ifc(
    cdb_path: str, out_path: str, name: str, height: float, storey: str = "Nivel 1",
    replace_diameters: dict[str, str] | None = None,
) -> dict:
    """Write the wall and its longitudinal bars as IFC4 (height in metres) for BIM viewers or Revit."""
    wall = _load(cdb_path, replace_diameters)
    path = ifc.write_wall(wall, out_path, name=name, height=height, storey=storey)
    return {"path": str(path), "bars": len(wall.bars)}


def main() -> None:
    mcp.run()


if __name__ == "__main__":
    main()
