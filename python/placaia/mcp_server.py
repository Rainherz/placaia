"""MCP server: lets an LLM read the office files and run the deterministic engine.

The LLM proposes and explains; every number comes from placa-core. There is deliberately no
approval tool: approving a design is the engineer's decision, recorded outside this server.
Run with `placaia-mcp` (stdio).
"""

from __future__ import annotations

import contextlib
import contextvars
import functools
import hashlib
import itertools
import json
from collections import Counter, OrderedDict
from functools import lru_cache
from pathlib import Path
from typing import Literal

from mcp.server.mcpserver import MCPServer

from . import acad_live, approvals, core, csicol, dxf, etabs, etabs_context, etabs_live, etabs_model, etabs_section, ifc, improve, memoria, opt, runs, seismic
from . import criterio as crit
from .criterio import DEFAULT_CRITERIO, Criterio
from .model import REBAR, Wall

Sign = Literal["as_exported", "inverted"]

mcp = MCPServer(
    "placaia",
    instructions=(
        "Structural design assistant for reinforced-concrete shear walls (Peruvian E.060 / E.030). "
        "Every number comes from the placa-core engine through these tools; never compute capacities, "
        "ratios, spacings or steel weights yourself, and cite the run_id each result carries. "
        "Workflow: etabs_status (model, analysed?) -> check the seismic cases with etabs_check_seismic "
        "(static vs dynamic base shear, E.030 minimum; ask whether the building is regular) -> ask the engineer for the design combinations, the "
        "seismic cases, R and the design-displacement factor -> design_pier for one wall or "
        "design_building for all -> optionally improve_pier (alternatives; Mua criterion and thickness are the engineer's decision) -> review groups, shear, cores and steel take-off with the engineer -> "
        "the engineer approves in the PlacaIA app (name + CIP) -> autocad_draw_detail with that approval. "
        "Lower-level tools (etabs_export_pier_forces, etabs_build_section, optimize_layout, check_wall, "
        "design_shear, check_boundary_elements, design_confinement, export_dxf, export_memoria) let you "
        "inspect or redo any step. Units and signs in results: Pu / pu_t in tonf with COMPRESSION POSITIVE "
        "(a negative Pu is net tension; ETABS exports P negative in compression and the tools flip it), "
        "moments in tonf·m, M3 = strong axis (along the wall), M2 = weak axis. "
        "Design criterion: every design tool takes criterio = 'ingeniero' (the default: the wall-design criteria "
        "of the engineer's repository Proyecto_BIM) or 'e060' (the engine's previous behaviour), and redundante "
        "(a redundant wall multiplies P, M and V by 1.25). Results carry a criterio block: the criteria ids "
        "applied, the points the source leaves open (pendientes) and the engine's advertencias; show the "
        "advertencias to the engineer, especially the ones that name an E.060 article the criterion is less strict than. "
        "Rules: the moment sign must be confirmed by the engineer (design for "
        "both signs until then); articles and criteria reported with verified=false must be flagged as unverified; "
        "never invent reinforcement layouts, combinations or code factors, ask; there is deliberately no "
        "approval tool: only the engineer approves, and nothing is written to ETABS or AutoCAD without it."
    ),
)


# While `design_pier` runs, the ETABS model does not change, yet the steps of the design (story grouping, group
# splitting, every layout search, every section build) each ask it again for the same wall panels, the same
# stories and the same model handle through COM. `_run_reads` holds what was read once for that run; outside a
# run every call goes to ETABS as before. A ContextVar keeps concurrent runs apart.
_run_reads: contextvars.ContextVar[dict | None] = contextvars.ContextVar("placaia_run_reads", default=None)


@contextlib.contextmanager
def _reads_scope(shared: bool = False):
    """Open the ETABS read cache for a run. A scope that is already open (a building or an improvement that
    designs several piers or variants) is reused, so each wall panel, level table and forces table is read from
    ETABS once for all of them. `shared` marks a scope in which the model is known not to change and a pier-forces
    table read for all piers serves every pier."""
    if _run_reads.get() is not None:
        yield
        return
    token = _run_reads.set({"shared": shared})
    try:
        yield
    finally:
        _run_reads.reset(token)


def _shared_reads(fn):
    """Run a tool that designs many piers or variants inside one shared read scope."""
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        with _reads_scope(shared=True):
            return fn(*args, **kwargs)
    return wrapper


def _connect():
    """The open ETABS model: one handle per `design_pier` run."""
    cache = _run_reads.get()
    if cache is None:
        return etabs_live.connect()
    if "model" not in cache:
        cache["model"] = etabs_live.connect()
    return cache["model"]


def _save_context(model, folder: Path, drift_factor: float | None = None) -> dict:
    """Save the geometry of the whole ETABS model (`modelo_etabs.json`) next to the design: cheap and read-only.
    Whatever goes wrong only becomes a warning: the design itself never depends on it."""
    try:
        info = etabs_context.write_for(model, folder, drift_factor=drift_factor)
    except Exception as e:  # noqa: BLE001 - a COM error of any kind must not fail a finished design
        return {"warnings": [f"no se pudo guardar la geometría del modelo ({etabs_context.FILE}): {e}"]}
    return {"context_file": info["path"], "warnings": []}


def _with_context(result: dict, saved: dict) -> dict:
    """Add what `_save_context` reported to a design result (the key `warnings` only when there is one)."""
    if saved.get("context_file"):
        result["context_file"] = saved["context_file"]
    if saved["warnings"]:
        result["warnings"] = [*result.get("warnings", []), *saved["warnings"]]
    return result


def _segments(model, pier: str, story: str):
    """`etabs_section.read_segments`, read once per (pier, story) during a `design_pier` run."""
    cache = _run_reads.get()
    if cache is None:
        return etabs_section.read_segments(model, pier, story)
    key = ("segments", pier, story)
    if key not in cache:
        cache[key] = etabs_section.read_segments(model, pier, story)
    segs, angle, fc = cache[key]
    return list(segs), angle, fc


def _displacement(model, pier: str, output: str, basements: int = 0) -> dict:
    """`etabs_live.wall_height_and_top_displacement`, read once per (pier, output) during a `design_pier` run."""
    extra = {"basements": basements} if basements else {}
    cache = _run_reads.get()
    if cache is None:
        return etabs_live.wall_height_and_top_displacement(model, pier, output, **extra)
    key = ("displacement", pier, output)
    if key not in cache:
        cache[key] = etabs_live.wall_height_and_top_displacement(model, pier, output, **extra)
    return cache[key]


def _levels(model, pier: str, output: str) -> dict:
    """Heights and story levels of the pier: they do not depend on the load case, so any displacement already
    read for the pier during the run serves."""
    cache = _run_reads.get()
    if cache is not None:
        for key, value in cache.items():
            if key[0] == "displacement" and key[1] == pier:
                return value
    return _displacement(model, pier, output)


def _articles(*modules: str):
    """Articles applied by a tool, read from the engine's registry (never written here), followed by the
    criteria of the engineer the result lists in its `criterio` block (same traceability shape)."""
    return lambda result: [a for m in modules for a in core.articles(m)] + crit.trace_entries(result)


NORM = "E060_2009"
STEEL_KG_PER_CM2_M = 0.785  # 7850 kg/m3 x 1 cm2 x 1 m


@lru_cache(maxsize=16)
def _wall(cdb_path: str) -> Wall:
    """Section from a CSiCOL .CDB or from a PlacaIA section file (.json) built from ETABS."""
    if cdb_path.lower().endswith(".json"):
        return etabs_section.load(cdb_path)
    return csicol.read_cdb(cdb_path)


def _forces_path(cdb_path: str, etabs_path: str | None) -> str:
    """The forces table to use: the one given, or the section file itself when it carries forces."""
    if etabs_path:
        return etabs_path
    if cdb_path.lower().endswith(".json") and json.loads(Path(cdb_path).read_text(encoding="utf-8")).get("forces"):
        return cdb_path
    raise ValueError("falta la tabla de fuerzas (etabs_path): la sección no trae fuerzas propias")


@lru_cache(maxsize=32)
def _forces(etabs_path: str, pier: str | None, redundante: bool = False) -> tuple[dict, ...]:
    """Pier forces of the table. A redundant wall (CRIT-00-§6) gets every force multiplied by 1.25 by the
    engine; the files on disk always keep the unscaled ETABS forces."""
    rows = etabs.read_pier_forces(etabs_path, pier=pier)
    if not rows:
        raise ValueError(f"no pier-force rows for pier {pier!r} in {Path(etabs_path).name}")
    return tuple(crit.apply_redundancy(rows, redundante))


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
@runs.traced("check_wall", norm=NORM, articles=_articles("interaction", "section"), files=("cdb_path", "etabs_path"))
def check_wall(
    cdb_path: str,
    etabs_path: str | None = None,
    pier: str | None = None,
    sign: Sign = "as_exported",
    replace_diameters: dict[str, str] | None = None,
    stories: list[str] | None = None,
    criterio: Criterio = DEFAULT_CRITERIO,
    redundante: bool = False,
) -> dict:
    """Check the ETABS pier-force combinations of `stories` against the E.060 P-M diagrams (both
    axes). A section built from ETABS covers only its own group of stories, which is the default;
    for a .CDB the default is every story in the file. replace_diameters swaps bar sizes to test an
    alternative, e.g. {'1"': '3/4"'}. etabs_path may be omitted when the section file (.json) carries
    its own forces. redundante multiplies every force by 1.25 (criterion CRIT-00-§6)."""
    crit.check(criterio)
    etabs_path = _forces_path(cdb_path, etabs_path)
    wall = _load(cdb_path, replace_diameters)
    stories = _stories(cdb_path, stories)
    forces = [f for f in _forces(etabs_path, pier, redundante) if stories is None or f["story"] in stories]
    if not forces:
        raise ValueError(f"no hay combinaciones para los pisos {stories}")
    r = core.verify(wall, forces, sign=sign)
    failures = []
    for c in r["checks"]:
        if not (c["strong"]["inside"] and c["weak"]["inside"]):
            f = c["force"]
            failures.append({
                "story": f["story"], "combo": f["combo"], "location": f["location"], "pu_t": round(c["pu"], 1),
                "dc_strong": round(c["strong"]["demand_capacity"], 3), "dc_weak": round(c["weak"]["demand_capacity"], 3),
                # Pu beyond the design range (e.g. above the pure-compression capacity): no capacity exists,
                # the engine reports a capped ratio and this flag instead of an infinite value.
                "out_of_range": c["strong"]["out_of_range"] or c["weak"]["out_of_range"],
            })
    return {
        "passes": r["passes"],
        "combinations": len(forces),
        "max_demand_capacity": r["max_demand_capacity"],
        "out_of_range": r["out_of_range"],
        "failures": failures,
        "steel_area_cm2": round(wall.steel_area, 2),
        "rho": wall.steel_area / wall.concrete_area,
        "sign": sign,
        "stories": sorted({f["story"] for f in forces}),
        "criterio": crit.block(criterio, ("forces", "interaction", "section"), redundante=redundante,
                               extra=crit.table_warnings({b["designation"] for b in wall.bars}, criterio)),
    }


def _stories(cdb_path: str, requested: list[str] | None) -> list[str] | None:
    """Stories to check: those requested, limited to the group an ETABS-built section covers."""
    covered = etabs_section.stories(cdb_path) if cdb_path.lower().endswith(".json") else None
    if requested is None:
        return covered
    if covered is not None and (outside := sorted(set(requested) - set(covered))):
        raise ValueError(f"la sección {Path(cdb_path).name} vale para {covered}, no para {outside}")
    return list(requested)


@mcp.tool()
@runs.traced("check_wall_biaxial", norm=NORM, articles=_articles("biaxial"), files=("cdb_path", "etabs_path"))
def check_wall_biaxial(
    cdb_path: str, etabs_path: str | None = None, pier: str | None = None, sign: Sign = "as_exported",
    stories: list[str] | None = None, angles: int = 72, criterio: Criterio = DEFAULT_CRITERIO,
    redundante: bool = False,
) -> dict:
    """Biaxial flexo-compression check (M2 and M3 acting together): for every combination, the
    ratio of the demand moment to the design contour φMn at its Pu, measured along the demand
    direction. Complements check_wall, which checks each axis on its own. etabs_path may be omitted
    when the section file carries its own forces."""
    crit.check(criterio)
    etabs_path = _forces_path(cdb_path, etabs_path)
    wall = _wall(cdb_path)
    stories = _stories(cdb_path, stories)
    forces = [f for f in _forces(etabs_path, pier, redundante) if stories is None or f["story"] in stories]
    if not forces:
        raise ValueError(f"no hay combinaciones para los pisos {stories}")
    r = core.check_biaxial(wall, forces, sign=sign, angles=angles)
    worst = sorted(r["checks"], key=lambda c: -c["demand_capacity"])[:5]
    return {
        "passes": r["passes"], "max_demand_capacity": r["max_demand_capacity"], "combinations": len(forces),
        "out_of_range": r["out_of_range"],
        "governing": [{"story": c["force"]["story"], "combo": c["force"]["combo"], "location": c["force"]["location"],
                       "pu_t": round(c["pu"], 1), "mu2": round(c["mu2"], 1), "mu3": round(c["mu3"], 1),
                       "dc": round(c["demand_capacity"], 3), "out_of_range": c["out_of_range"]} for c in worst],
        "failures": sum(1 for c in r["checks"] if not c["inside"]), "sign": sign, "angles": r["angles"],
        "criterio": crit.block(criterio, ("forces",), redundante=redundante),
    }


@mcp.tool()
@runs.traced("design_shear", norm=NORM, articles=_articles("shear", "web"), files=("cdb_path", "etabs_path"))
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
    z_bottom_m: float | None = None,
    two_stories_m: float | None = None,
    base_story: str | None = None,
    base_cdb_path: str | None = None,
    mua_at: Literal["base", "critical_max"] = "base",
    criterio: Criterio = DEFAULT_CRITERIO,
    redundante: bool = False,
) -> dict:
    """In-plane shear design for the combination with the largest |V2| in `story`, with the engineer's
    criterion (default: Vu_d = Vu·min(Mn/Mua, R), Vc = 0.53·√f'c·b·d, s from the list 7.5-25 cm) or E.060.
    hm is the total wall height in metres and must come from the engineer's model. With
    z_bottom_m (story bottom above the wall base) and two_stories_m (height of the first two
    stories) the Mn/Mua amplification is limited to the critical height (E.060 21.9.5.3);
    etabs_wall_displacement returns both. With base_story (the wall's first story) the factor
    Mn/Mua and the critical height are taken at the base and applied to every story inside the
    critical height; otherwise each story uses its own values. When this section does not include
    the base story, base_cdb_path is the section of the base group (its Mn gives the factor).
    Without the story position every story is amplified. mua_at chooses the Mua of the base factor
    (the engineer's criterion): "base" = bottom section of the governing combination (literal
    reading); "critical_max" = the largest |M3| of that combination in the base story, for walls in
    reverse curvature. Sections with several parallel webs use Acw = Σ t·l of those webs. Under the engineer's criterion the amplification applies at every level
    (the critical height only produces a note) and what the criterion does not check is compared with E.060
    in `criterio.advertencias`."""
    return _shear_design(cdb_path, etabs_path, story, hm, pier, sign, r, bar, layers, z_bottom_m, two_stories_m,
                         base_story, base_cdb_path, mua_at, criterio=criterio, redundante=redundante)


def _shear_design(
    cdb_path: str, etabs_path: str, story: str, hm: float, pier: str | None = None, sign: Sign = "as_exported",
    r: float = 6.0, bar: str = '3/8"', layers: int = 2, z_bottom_m: float | None = None,
    two_stories_m: float | None = None, base_story: str | None = None, base_cdb_path: str | None = None,
    mua_at: Literal["base", "critical_max"] = "base", web_extra_cm: float = 0.0,
    criterio: Criterio = DEFAULT_CRITERIO, redundante: bool = False,
) -> dict:
    """Body of `design_shear`. `web_extra_cm` thickens every web by that much (shear area and thickness
    only; Mn, Mua and the bars stay those of the section file): the engine's answer for a structural
    change the engineer may consider. The public tool never uses it."""
    crit.check(criterio)
    wall = _wall(cdb_path)
    if bar not in REBAR:
        raise ValueError(f"unknown bar diameter {bar}")
    g, m3, mn = _governing_shear(wall, etabs_path, pier, story, sign, redundante=redundante)
    ys = [y for _, y in wall.polygon]  # CSiCOL y runs along the wall length
    web_area = None
    if wall.web is None and wall.webs:  # several parallel webs share the in-plane shear
        web_area = sum((w_["t"] + web_extra_cm) * w_["l"] for w_ in wall.webs)
        web = max(w_["t"] for w_ in wall.webs) + web_extra_cm
    elif wall.web is None and cdb_path.lower().endswith(".json"):
        raise ValueError("la sección no declara sus almas: vuelve a armarla desde ETABS")
    else:
        web = (wall.web or min(rect["w"] for rect in wall.rects)) + web_extra_cm  # CSiCOL: thinnest strip = web
    base = None
    if base_story is not None and z_bottom_m is not None and two_stories_m is not None:
        base_path = base_cdb_path or cdb_path
        if base_path.lower().endswith(".json") and base_story not in etabs_section.stories(base_path):
            raise ValueError(f"la sección {Path(base_path).name} no incluye el piso base {base_story}: "
                             "pasa en base_cdb_path la sección del grupo de la base")
        gb, m3b, mnb = _governing_shear(_wall(base_path), etabs_path, pier, base_story, sign, critical=True,
                                        redundante=redundante)
        if mua_at == "critical_max":  # reverse curvature: the largest moment of that combination in the story
            same = [f for f in _forces(etabs_path, pier, redundante)
                    if f["story"] == base_story and f["combo"] == gb["combo"]]
            gb = max(same, key=lambda f: abs(f["m3"]))
            m3b = (1.0 if sign == "as_exported" else -1.0) * gb["m3"]
            mnb = core.capacity(_wall(base_path), -gb["p"], 1.0 if m3b >= 0 else -1.0, axis="strong", kind="nominal")
        vb = max(abs(f["v2"]) for f in _forces(etabs_path, pier, redundante) if f["story"] == base_story)
        base = {"vua": vb, "mua": abs(m3b), "mn": mnb}
    result = core.design_shear(
        vua=abs(g["v2"]), mua=abs(m3), mn=mn, r=r, hm=hm, lm=(max(ys) - min(ys)) / 100, thickness=web,
        material=wall.material, bar_area=crit.bar_area(bar, criterio, "final"), layers=layers,
        critical=None if z_bottom_m is None or two_stories_m is None
        else {"z_bottom": z_bottom_m, "two_stories": two_stories_m, "base": base},
        web_area=web_area, criterio=criterio,
    )
    keys = ("story", "combo", "location", "v2", "m3", "p")
    acw = web_area if web_area is not None else web * (max(ys) - min(ys))
    web_check = _web_check(wall, cdb_path, result, acw, web, bar, layers, criterio)
    warnings = result.pop("advertencias", []) + web_check.pop("advertencias", [])
    result.pop("criterio", None)
    block = crit.block(criterio, ("shear", "web", "forces", "CRIT-00-§4.areas", "CRIT-00-§7.redondeo"), warnings, redundante,
                       extra=crit.table_warnings({bar}, criterio))
    return {**result, "mn": mn, "governing": {k_: g[k_] for k_ in keys}, "mua_at": mua_at, "acw_cm2": acw,
            "base": None if base is None else {**base, "story": base_story},
            "web_check": web_check, "criterio": block}


def _web_check(wall: Wall, cdb_path: str, shear: dict, acw: float, web: float, bar: str, layers: int,
               criterio: str = DEFAULT_CRITERIO) -> dict:
    """Minimum distributed web steel (engine `web_check`) for the horizontal bars just designed and,
    when the section file records its layout, for the vertical bars of every web. Its `advertencias`
    are the engine's warnings of both calls (the caller moves them into the result's criterion block)."""
    material = wall.material
    warnings: list[dict] = []
    horizontal = ({"bar_area": crit.bar_area(bar, criterio, "final"), "spacing": shear["spacing"], "layers": layers}
                  if shear["spacing"] > 0 else None)
    if horizontal:
        h = core.web_check(vu=shear["vu"], acw=acw, thickness=web, material=material, horizontal=horizontal,
                           criterio=criterio)
        warnings += h["advertencias"]
    else:  # no spacing of the list (or of at least 2.5 cm under E.060) carries the shear
        h = {"requirement": core.web_check(vu=shear["vu"], acw=acw, thickness=web, material=material,
                                           criterio=criterio)["requirement"],
             "horizontal": None, "ok": False}
    lay = etabs_section.source_layout(cdb_path) if cdb_path.lower().endswith(".json") else None
    vertical = []
    for w in etabs_section.web_vertical_steel(wall.webs, lay) if lay and wall.webs else []:
        v = core.web_check(vu=shear["vu"], acw=acw, thickness=w["t"], material=material,
                           vertical={"bar_area": w["bar_area"], "spacing": w["spacing"], "layers": w["layers"]},
                           criterio=criterio)
        warnings += v["advertencias"]
        vertical.append({"t": w["t"], "l": w["l"], "bar": w["bar"], **v["vertical"]})
    return {"requirement": h["requirement"], "horizontal": h["horizontal"], "vertical": vertical,
            "ok": bool(h["ok"]) and all(v["ok"] for v in vertical), "advertencias": warnings}


def _governing_shear(wall: Wall, etabs_path: str, pier: str | None, story: str, sign: Sign,
                     critical: bool = False, redundante: bool = False):
    """Combination with the largest |V2| in `story`, its signed M3 and the strong-axis Mn at its Pu.
    With critical=True Mua and Mn are taken at the story's bottom section (the wall's critical
    section) for that same combination, as the Mn/Mua amplification requires; otherwise at the
    location where |V2| peaks."""
    rows = [f for f in _forces(etabs_path, pier, redundante) if f["story"] == story]
    if not rows:
        raise ValueError(f"no combinations for story {story}")
    g = max(rows, key=lambda f: abs(f["v2"]))
    if critical:
        g = next((f for f in rows if f["combo"] == g["combo"] and f["location"] == "Bottom"), g)
    m3 = (1.0 if sign == "as_exported" else -1.0) * g["m3"]
    mn = core.capacity(wall, -g["p"], 1.0 if m3 >= 0 else -1.0, axis="strong", kind="nominal")
    return g, m3, mn


@mcp.tool()
@runs.traced("check_boundary_elements", norm=NORM, articles=_articles("boundary", "confinement"),
             files=("cdb_path", "etabs_path"))
def check_boundary_elements(
    cdb_path: str,
    etabs_path: str,
    story: str,
    delta_u: float,
    hm: float,
    pier: str | None = None,
    sign: Sign = "as_exported",
    location: str = "Bottom",
    criterio: Criterio = DEFAULT_CRITERIO,
    redundante: bool = False,
) -> dict:
    """Need and length of boundary elements at both wall ends, for the combinations of `story` at
    `location`: with the engineer's criterion c from its closed form, c_lim, σ ≥ 0.2·f'c and Leb rounded up
    to 5 cm; with E.060 the strain-compatibility depth (E.060 21.9.7). delta_u (design top displacement,
    cm) and hm (total height, m) must come from the engineer's ETABS model; never assume them."""
    crit.check(criterio)
    rows = [f for f in _forces(etabs_path, pier, redundante) if f["story"] == story and f["location"] == location]
    if not rows:
        raise ValueError(f"no combinations for story {story} at {location}")
    ends = core.check_boundaries(_wall(cdb_path), rows, delta_u=delta_u, hm=hm, sign=sign, criterio=criterio)
    return {"story": story, "location": location, "sign": sign, "ends": ends,
            "criterio": crit.block(criterio, ("boundary", "forces"), [w for e in ends for w in e["advertencias"]],
                                   redundante)}


@mcp.tool()
@runs.traced("design_confinement", norm=NORM, articles=_articles("confinement"))
def design_confinement(
    b: float, h: float, db_long: str, hx: float, tie: str, fc: float, fy: float, cover_to_tie: float = 2.0,
    criterio: Criterio = DEFAULT_CRITERIO,
) -> dict:
    """Ties for a boundary-element core of b x h cm (b across the wall thickness): spacing s and
    number of legs in each direction. db_long is the smallest longitudinal bar in the core and hx
    the largest spacing between laterally supported bars (cm). The engineer's criterion takes so
    unclamped, rounds s down to the list 7.5-25 cm and limits restrained bars to 15 cm clear along the wall."""
    crit.check(criterio)
    for d in (db_long, tie):
        if d not in REBAR:
            raise ValueError(f"unknown bar diameter {d}")
    r = core.design_confinement(
        b=b, h=h, cover_to_tie=cover_to_tie, db_long=crit.bar_diameter(db_long, criterio), hx=hx,
        tie_area=crit.bar_area(tie, criterio, "predim"), material={"fc": fc, "fy": fy}, criterio=criterio,
    )
    warnings = r.pop("advertencias")
    r.pop("criterio", None)
    return {**r, "criterio": crit.block(criterio, ("confinement", "CRIT-00-§4.areas", "CRIT-00-§7.redondeo"), warnings,
                                        extra=crit.table_warnings({db_long, tie}, criterio))}


def core_confinement(wall: Wall, tie: str, criterio: Criterio = DEFAULT_CRITERIO) -> list[dict]:
    """Tie design for every confined core. The perimeter hoop supports the end bars of each layer;
    crossties are added at intermediate bars (fewest needed) so that the spacing between laterally
    supported bars does not exceed the engine's hx_max. If two neighbouring bars are already
    farther apart than hx_max no crosstie can help: the core is reported as needing closer bars.
    hx_max, the tie spacing and the legs come from the engine (design_confinement).
    Cores whose wall end does not need a special boundary element (`wall.core_details`, decided by
    the engine's end check) get ordinary ties (a perimeter hoop at the engine's spacing, no hx or
    Ash design) or none; only special cores go through the hx / crosstie design. Under the engineer's
    criterion bars restrained along the wall are at most 15 cm clear apart (the engine's `hx_limit`), and
    the engine's warnings of every core travel in `advertencias`."""
    out = []
    for k, c in enumerate(wall.cores):
        inside = [b for b in wall.bars if c["x"] <= b["x"] <= c["x"] + c["w"] and c["y"] <= b["y"] <= c["y"] + c["h"]]
        if not inside:
            out.append({"core": k, "tie": None, "hx_ok": None})
            continue
        along_y = c["h"] >= c["w"]
        b_, h_ = (c["w"], c["h"]) if along_y else (c["h"], c["w"])
        det = wall.core_details[k] if k < len(wall.core_details) else None
        kind = det["detail"] if det else "special"
        if kind != "special":
            s_ = det.get("tie_spacing_max") if kind == "ordinary" else None
            out.append({"core": k, "detail": kind, "b": b_, "h": h_, "hx": None, "hx_max": None, "hx_ok": None,
                        "s": s_, "crossties": 0, "needs_closer_bars": False, "needs_middle_layer": False,
                        "hx_limit": None, "advertencias": [],
                        "legs_across_b": 2 if s_ else 0, "legs_across_h": 2 if s_ else 0, "run_id": None,
                        "tie": {"bar": tie, "spacing": s_, "crossties": [], "detail": kind}})
            continue
        layers: dict[float, list[float]] = {}
        for bar in inside:
            layers.setdefault(round(bar["x"] if along_y else bar["y"], 3), []).append(bar["y"] if along_y else bar["x"])
        across = sorted(layers)
        across_gap = max([a2 - a1 for a1, a2 in zip(across, across[1:])] or [0.0])
        db = min(inside, key=lambda b: REBAR.get(b["designation"], (99, 0))[0])["designation"]
        stations = sorted({round(z, 3) for zs in layers.values() for z in zs})
        hoop_only = max([stations[-1] - stations[0]] + [across_gap])
        first = design_confinement(b=b_, h=h_, db_long=db, hx=hoop_only, tie=tie,
                                   fc=wall.material["fc"], fy=wall.material["fy"], criterio=criterio)
        hx_max, hx_cap = first["hx_max"], first["hx_limit"]
        # 15 cm clear between restrained bars (the criterion's rule, in every zone); no cap under E.060.
        clear_cap = (crit.params()["libre_max_restringidas_cm"] + crit.bar_diameter(db, criterio)
                     if criterio == "ingeniero" else float("inf"))
        mid_across = (across[0] + across[-1]) / 2

        def local_b(z1: float, z2: float) -> float:
            """Wall thickness where the span lies: at a joint the span may sit across a thicker
            flange, whose own thickness then sets hx_max (E.060 21.9.7.5 is per confined zone)."""
            zm = (z1 + z2) / 2
            px, py = (mid_across, zm) if along_y else (zm, mid_across)
            inside_r = [min(r["w"], r["h"]) for r in wall.rects
                        if r["x"] - 1e-6 <= px <= r["x"] + r["w"] + 1e-6 and r["y"] - 1e-6 <= py <= r["y"] + r["h"] + 1e-6]
            return max(inside_r + [b_])

        limits: dict[float, float] = {}

        def limit(z1: float, z2: float) -> float:
            lb = local_b(z1, z2)
            if lb <= b_ + 1e-9:
                return hx_max
            if lb not in limits:
                limits[lb] = design_confinement(b=lb, h=h_, db_long=db, hx=hoop_only, tie=tie,
                                                fc=wall.material["fc"], fy=wall.material["fy"],
                                                criterio=criterio)["hx_max"]
            return limits[lb]

        # Which bars carry a crosstie follows the stricter spacing of the criterion (15 cm clear); the
        # reported hx stays relative to hx_max, the tie rule of the sheet.
        supported, closer = _supported_stations(stations, min(hx_max, clear_cap),
                                                lambda z1, z2: min(limit(z1, z2), clear_cap))
        spans = list(zip(supported, supported[1:]))
        # Spans in thicker zones are checked against their own limit; hx reports the governing one
        # relative to the core's own limit (unchanged for cores without a thicker zone).
        hx = max([(z2 - z1) * hx_max / limit(z1, z2) for z1, z2 in spans] + [across_gap])
        r = design_confinement(b=b_, h=h_, db_long=db, hx=hx, tie=tie, fc=wall.material["fc"], fy=wall.material["fy"],
                               criterio=criterio)
        cross = [z for z in supported[1:-1]] if len(across) > 1 else []
        lines = [[(across[0], z), (across[-1], z)] if along_y else [(z, across[0]), (z, across[-1])] for z in cross]
        out.append({"core": k, "detail": "special", "b": b_, "h": h_, "hx": round(hx, 2), "hx_max": round(hx_max, 2),
                    "hx_limit": round(hx_cap, 2), "advertencias": first["criterio"]["advertencias"] + r["criterio"]["advertencias"],
                    "hx_ok": r["hx_ok"],
                    "s": r["s"], "crossties": len(cross), "needs_closer_bars": closer,
                    "needs_middle_layer": across_gap > hx_max + 1e-9,
                    "legs_across_b": r["legs_across_b"], "legs_across_h": r["legs_across_h"], "run_id": r["run_id"],
                    "tie": {"bar": tie, "spacing": r["s"], "crossties": lines, "detail": "special"}})
    return out


_SEVERITY = {"none": 0, "ordinary": 1, "special": 2}
_END_TOL = 1e-6


def core_details(wall: Wall, ends: list[dict]) -> list[dict]:
    """Transverse detail of every core from the engine's end checks (`check_boundary_elements` ends,
    any number of stories and signs). A core at a wall end takes the most demanding detail the engine
    gave that end; a core that is at no end of the strong axis (a joint) stays special. Only picks among
    the engine's answers; the rule itself (E.060 21.9.7.6) lives in placa-core."""
    ys = [r["y"] for r in wall.rects] + [r["y"] + r["h"] for r in wall.rects]
    lo, hi = min(ys), max(ys)
    worst: dict[str, dict] = {}
    for e in ends:
        if e["end"] not in worst or _SEVERITY[e["detail"]] > _SEVERITY[worst[e["end"]]["detail"]]:
            worst[e["end"]] = e
    out = []
    for c in wall.cores:
        hit = [end for end, at in (("low", c["y"] <= lo + _END_TOL), ("high", c["y"] + c["h"] >= hi - _END_TOL))
               if at and end in worst]
        if not hit:
            out.append({"detail": "special", "end": None, "reason": "núcleo que no está en un extremo del muro"})
            continue
        e = max((worst[h] for h in hit), key=lambda x: _SEVERITY[x["detail"]])
        out.append({"detail": e["detail"], "end": "/".join(hit), "needs_special": e["needs_special"],
                    "rho_end": e["rho_end"], "rho_limit": e["rho_limit"], "tie_spacing_max": e["tie_spacing_max"]})
    return out


def _supported_stations(stations: list[float], hx_max: float, limit=None) -> tuple[list[float], bool]:
    """End bars plus the fewest intermediate bars so consecutive supported bars are <= hx_max apart
    (greedy farthest-reach, optimal for points on a line). Second value: some gap is too wide anyway.
    `limit(z1, z2)`, when given, is the hx_max of that span (thicker zones allow wider spans)."""
    lim = limit or (lambda z1, z2: hx_max)
    if len(stations) <= 2:
        return stations, len(stations) == 2 and stations[1] - stations[0] > lim(stations[0], stations[1]) + 1e-9
    chosen, i, closer = [stations[0]], 0, False
    while i < len(stations) - 1:
        reach = [j for j in range(i + 1, len(stations))
                 if stations[j] - stations[i] <= lim(stations[i], stations[j]) + 1e-9]
        if not reach:  # neighbour already beyond hx_max: only closer bars fix it
            closer, nxt = True, i + 1
        else:
            nxt = reach[-1]
        chosen.append(stations[nxt])
        i = nxt
    return chosen, closer


@mcp.tool()
def export_dxf(
    cdb_path: str, out_path: str, name: str, replace_diameters: dict[str, str] | None = None,
    ties_bar: str | None = None, ties_spacing: float | None = None,
) -> dict:
    """Write the reinforcement detail as DXF (AutoCAD, LibreCAD or any viewer). For sections built
    from ETABS it draws the confined cores; ties_bar/ties_spacing (cm) label their ties and the
    spacing must come from design_confinement; with ties_bar alone each core gets its own engine-designed
    spacing and cores that fail the hx limit are listed. The title names the section's story group."""
    wall = _load(cdb_path, replace_diameters)
    ties = _ties(ties_bar, ties_spacing, wall)
    path = dxf.write_section(wall, out_path, name=name, title=_title(cdb_path, name), ties=ties)
    out = {"path": str(path), "title": _title(cdb_path, name), "cores": len(wall.cores)}
    if isinstance(ties, list):
        report = core_confinement(wall, ties_bar, criterio=wall.criterio)
        keys = ("core", "detail", "b", "h", "hx", "hx_max", "hx_ok", "s", "crossties", "needs_closer_bars", "run_id")
        out["confinement"] = [{k: c.get(k) for k in keys} for c in report]
        out["cores_failing_hx"] = [c["core"] for c in report if c["hx_ok"] is False]
        out["cores_needing_closer_bars"] = [c["core"] for c in report if c.get("needs_closer_bars")]
        out["cores_needing_middle_layer"] = [c["core"] for c in report if c.get("needs_middle_layer")]
    return out


def _title(cdb_path: str, name: str) -> str:
    if cdb_path.lower().endswith(".json"):
        return dxf.level_title(name, etabs_section.stories(cdb_path))
    return f"PLACA {name}"


def _ties(bar: str | None, spacing: float | None, wall: Wall | None = None) -> dict | list | None:
    """Tie label: one spacing for every core, or (bar without spacing, section with cores) one
    spacing per core designed by the engine with design_confinement."""
    if bar is None and spacing is None:
        return None
    if spacing is None and bar in REBAR and wall is not None and wall.cores:
        return [c["tie"] for c in core_confinement(wall, bar, criterio=wall.criterio)]
    if bar not in REBAR or not spacing or spacing <= 0:
        raise ValueError("ties_bar debe ser un diámetro conocido y ties_spacing un espaciamiento positivo (cm)")
    return {"bar": bar, "spacing": spacing}


@mcp.tool()
def export_ifc(
    cdb_path: str, out_path: str, name: str, height: float, storey: str = "Nivel 1",
    replace_diameters: dict[str, str] | None = None,
) -> dict:
    """Write the wall and its longitudinal bars as IFC4 (height in metres) for BIM viewers or Revit."""
    wall = _load(cdb_path, replace_diameters)
    path = ifc.write_wall(wall, out_path, name=name, height=height, storey=storey)
    return {"path": str(path), "bars": len(wall.bars)}


@mcp.tool()
@runs.traced("etabs_create_model", norm="E030_2018", articles=lambda r: r.get("articles", []), files=("proposal_path",))
def etabs_create_model(
    proposal_path: str, out_edb: str, approved_by: str, cip: str,
    seismic: dict | None = None, live_mass_fraction: float | None = None,
    combinations: dict[str, dict[str, float]] | None = None, run: bool = True,
) -> dict:
    """Create a NEW ETABS model from a structural proposal (placaia-proposal/1) and optionally
    analyse it. It replaces the model open in ETABS (save that one first). Writing into ETABS
    needs the engineer who accepts the proposal: approved_by and cip must not be empty.
    seismic = {"z","u","s","tp","tl","r"} builds the E.030 spectrum with the engine and SDX/SDY
    cases; the short-period branch C = 1 + 7.5·T/Tp is off unless "short_period": true is given (the
    rest of the engine uses the plain E.030-2018 C, so ETABS and the engine agree by default); live_mass_fraction and combinations ({"Comb1": {"Dead": 1.4, "CM": 1.4,
    "CV": 1.7}, ...}) are the engineer's. Never invent them: ask."""
    if not approved_by.strip() or not cip.strip():
        raise PermissionError("crear el modelo en ETABS requiere el nombre y el CIP del ingeniero que acepta la propuesta")
    proposal = etabs_model.load(proposal_path)
    model = etabs_live.connect()
    created = etabs_model.build(model, proposal)
    articles = []
    if seismic:
        spec = core.spectrum(seismic["z"], seismic["u"], seismic["s"], seismic["tp"], seismic["tl"], seismic["r"],
                             t_max=6.0, dt=0.02, short_period=bool(seismic.get("short_period", False)))
        etabs_model.add_seismic(model, [(p["t"], p["sa"]) for p in spec["points"]])
        articles = spec["articles"]
    if live_mass_fraction is not None:
        etabs_model.add_mass_source(model, live_mass_fraction)
    if combinations:
        etabs_model.add_combinations(model, combinations)
    out = Path(out_edb)
    out.parent.mkdir(parents=True, exist_ok=True)
    etabs_live._check(model.File.Save(str(out)), "guardar el modelo")
    analysed = False
    if run:
        etabs_live._check(model.Analyze.RunAnalysis(), "analizar el modelo")
        analysed = bool(model.GetModelIsLocked())
    etabs_section.clear_cache()
    return {"model": str(out), "created": created, "analysed": analysed, "seismic": bool(seismic),
            "approved_by": approved_by, "cip": cip, "articles": articles,
            "piers": sorted({w["pier"] for w in proposal.get("walls", [])})}


@mcp.tool()
def etabs_status() -> dict:
    """Live ETABS (must be open): model file, version, whether it is analysed, piers, stories and
    load combinations. Read-only. Also refreshes the cached geometry index, so call it after
    editing the model in ETABS.

    `suggested` holds hints read from the model, each with its reason: the combinations that look
    like design combinations (seismic or factored gravity; envelopes left out), the response-spectrum
    cases, and every wall's story range. They are proposals for the engineer to confirm, never
    decisions: R and the design-displacement factor are not derivable from the model, so ask."""
    etabs_section.clear_cache()
    return etabs_live.status(etabs_live.connect())


@mcp.tool()
@runs.traced("etabs_check_seismic", norm="E030_2018", articles=lambda r: r["articles"])
def etabs_check_seismic(static_cases: list[str], dynamic_cases: list[str], regular: bool) -> dict:
    """Seismic data check of the open ETABS model, read-only. static_cases (auto-seismic load
    patterns, e.g. SISMOX, SISMOY) are paired in order with dynamic_cases (response spectrum, e.g.
    SX, SY); the direction X/Y is the dominant component of each static case. Per direction: the
    lateral load applied by the static pattern (when it is a User Loads pattern), the base
    reactions FX/FY of both cases, warnings (static case not unidirectional; applied load not
    balanced by the reaction) and the E.030-2018 art. 29.4 minimum dynamic shear (80 % regular,
    90 % irregular) with the scale factor, evaluated by the engine. Forces in kN and tonf.
    regular is the engineer's classification of the building: ask, never assume."""
    seismic.validate_cases(static_cases, dynamic_cases)
    model = etabs_live.connect()
    applied = etabs_live.read_auto_seismic_loads(model, list(static_cases))
    reactions = etabs_live.read_base_reactions(model, [*static_cases, *dynamic_cases], dynamic=list(dynamic_cases))
    return seismic.analyse(static_cases, dynamic_cases, regular, applied, reactions)


@mcp.tool()
def etabs_export_pier_forces(out_path: str, combos: list[str], piers: list[str] | None = None) -> dict:
    """Read the analysed Pier Forces of the open ETABS model for the combinations the engineer
    chose and save them as a CSV in the exported-table layout (tonf, tonf·m). Pass that CSV as
    etabs_path to check_wall and the other tools. Never pick combinations on your own: ask."""
    cache = _run_reads.get()
    if cache is not None and cache.get("shared"):
        # One read of the whole table serves every pier of the building (the read walks all piers anyway); each
        # pier gets its rows in table order, exactly what a read restricted to it returns.
        key = ("pier_forces", tuple(combos))
        if key not in cache:
            cache[key] = etabs_live.read_pier_forces(_connect(), combos=combos, piers=None)
        rows = [r for r in cache[key] if not piers or r["pier"] in set(piers)]
    else:
        rows = etabs_live.read_pier_forces(etabs_live.connect(), combos=combos, piers=piers)
    if not rows:
        raise ValueError("ETABS no devolvió filas para esos piers y combinaciones")
    path = etabs_live.write_csv(rows, out_path)
    return {
        "path": str(path), "rows": len(rows), "sha256": approvals.sha256_file(path),
        "piers": sorted({r["pier"] for r in rows}), "stories": sorted({r["story"] for r in rows}),
        "combos": sorted({r["combo"] for r in rows}),
    }


@mcp.tool()
def etabs_wall_displacement(pier: str, output: str) -> dict:
    """hm (total wall height, m) and the elastic top displacement (cm) along the wall length for
    one ETABS load case or combination the engineer names (e.g. a seismic spectrum). δu for
    check_boundary_elements is this value times the E.030 factor the engineer sets: ask for it,
    never assume R."""
    return etabs_live.wall_height_and_top_displacement(etabs_live.connect(), pier, output)


@mcp.tool()
def etabs_build_section(
    out_path: str,
    pier: str,
    story: str,
    core_bar: str,
    core_length: float,
    core_spacing: float,
    web_bar: str,
    web_spacing: float,
    cover: float | None = None,
    fy: float = 4200.0,
    stories: list[str] | None = None,
    core_layers: int = 2,
    combos: list[str] | None = None,
    criterio: Criterio = DEFAULT_CRITERIO,
) -> dict:
    """Build the wall section of `pier` at `story` from the open ETABS model's wall panels and save
    it as a section file (.json) usable as cdb_path by every tool. ETABS has no wall rebar, so the
    engineer gives the layout: core bars within core_length (cm) of every free end and L/T joint at
    core_spacing, web bars elsewhere at web_spacing, two layers, cover to bar centre (cm; default the
    criterion's: 5 cm for the engineer's criterion, 6 cm for E.060), fy kg/cm². The bar areas are the
    criterion's table (π·d²/4 for the engineer's final check).
    `stories` is the group of floors this section stands for (default: just `story`); the wall
    geometry must be identical in all of them. core_layers = 3 adds a middle layer of core bars for
    thick walls. With combos (chosen by the engineer) the pier forces of the group are read from the
    analysed model and stored in the same file, so one file per wall group is enough for every check.
    Never invent the layout: ask the engineer."""
    model = _connect()
    cover = crit.cover(criterio) if cover is None else cover
    layout = etabs_section.Layout(core_bar, core_length, core_spacing, web_bar, web_spacing, cover, core_layers,
                                  crit.check(criterio))
    group = list(stories) if stories else [story]
    if story not in group:
        group.insert(0, story)
    segs, angle, fc = _segments(model, pier, story)
    for other in group:
        if other != story:
            etabs_section.require_same(segs, angle, fc, _segments(model, pier, other), story, other)
    wall = etabs_section.build_wall(segs, angle, fc, fy, layout)
    source = {"etabs_model": model.GetModelFilename(True), "pier": pier, "story": story, "stories": group,
              "axis_angle": angle, "panels": len(segs), "layout": etabs_section.layout_dict(layout)}
    path = etabs_section.save(wall, out_path, source)
    if combos:  # same file carries the demands of its story group
        rows = etabs_live.read_pier_forces(model, combos=combos, piers=[pier])
        etabs_section.attach_forces(path, rows, {"etabs_model": source["etabs_model"], "combos": list(combos)})
    _wall.cache_clear()
    _forces.cache_clear()
    return {"path": str(path), "sha256": approvals.sha256_file(path), "criterio": criterio, **source,
            **{k: v for k, v in read_wall(str(path)).items() if k != "available_diameters"},
            "web_thickness_cm": wall.web}


@mcp.tool()
def autocad_draw_detail(
    cdb_path: str,
    name: str,
    approval_id: int,
    dimstyle: str | None = "ESCALA 1-25",
    scale: float = 0.01,
    origin: tuple[float, float] | None = None,
    ties_bar: str | None = None,
    ties_spacing: float | None = None,
) -> dict:
    """Draw the approved wall detail in the drawing open in AutoCAD (one undo step, PLACAIA-*
    layers). Requires approval_id: an approval the engineer signed in the PlacaIA app for this
    exact .CDB. scale converts the detail's centimetres to drawing units (0.01 for metres).
    Without origin it is placed to the right of the existing drawing."""
    approval = approvals.require(approval_id, cdb_path)
    acad = acad_live.connect()
    at = origin or acad_live.free_origin(acad, margin=500 * scale)
    wall = _wall(cdb_path)
    detail = dxf.build_section(wall, name=name, title=_title(cdb_path, name), ties=_ties(ties_bar, ties_spacing, wall))
    ops = acad_live.plan(detail, origin=at, scale=scale)
    drawn = acad_live.draw(acad, ops, dimstyle=dimstyle)
    return {"drawing": acad.FullName, "origin": at, "approval": approval, **drawn}


WEB_SPACINGS = [10, 12.5, 15, 17.5, 20, 25]

LAYOUT_GRID = {
    "core_bars": ['1/2"', '5/8"', '3/4"', '1"'], "core_lengths": list(range(30, 160, 10)),
    "core_spacings": [10, 12.5, 15, 17.5, 20], "web_bars": ['3/8"', '1/2"'], "web_spacings": WEB_SPACINGS,
    "core_layers": [2],
}


EXTENDED_GRID = {
    "core_bars": ['3/4"', '1"', '1 3/8"'], "core_lengths": [60, 80, 100, 120, 150, 180, 200, 250],
    "core_spacings": [10, 12.5, 15], "web_bars": ['3/8"', '1/2"', '5/8"', '3/4"'], "web_spacings": WEB_SPACINGS,
}


def _web_spacings(criterio: str) -> list[float]:
    """Web bar spacings tried: the engineer's list 7.5-25 cm, or the grid used before for E.060."""
    return WEB_SPACINGS if criterio == "e060" else crit.spacing_list(criterio)


def _extended_grid(criterio: str) -> dict:
    return {**EXTENDED_GRID, "web_spacings": _web_spacings(criterio)}


def _layouts(grid: dict | None, cover: float | None, criterio: str = DEFAULT_CRITERIO) -> list[etabs_section.Layout]:
    cover = crit.cover(criterio) if cover is None else cover
    g = {**LAYOUT_GRID, "web_spacings": _web_spacings(criterio), **(grid or {})}
    return [etabs_section.Layout(cb, L, sc, wb, sw, cover, nl, criterio)
            for cb in g["core_bars"] for L in g["core_lengths"] for sc in g["core_spacings"]
            for wb in g["web_bars"] for sw in g["web_spacings"] for nl in g.get("core_layers", [2])]


@lru_cache(maxsize=4096)
def _built_wall(segs: tuple, angle: float, fc: float, fy: float, layout: etabs_section.Layout) -> Wall:
    """`etabs_section.build_wall` memoised: the same stories and layouts are built by the grouping and by
    every group's search. Walls are never modified after building."""
    return etabs_section.build_wall(list(segs), angle, fc, fy, layout)


@lru_cache(maxsize=64)
def _web_geometry(segs: tuple, angle: float, fc: float, fy: float) -> tuple[list[dict], dict]:
    """The webs and the material of a story's wall: all the web-steel check needs of it, found without
    placing a single bar (a layout the check discards is never built)."""
    material = {"fc": round(fc * etabs_section.KG_CM2_PER_MPA, 1), "fy": fy}
    return etabs_section.wall_webs(list(segs), angle), material


@lru_cache(maxsize=16384)
def _vertical_web_ok(vu: float, acw: float, thickness: float, fc: float, fy: float, bar_area: float,
                     spacing: float, layers: int, criterio: str = "e060") -> bool:
    return core.web_check(vu=vu, acw=acw, thickness=thickness, material={"fc": fc, "fy": fy},
                          vertical={"bar_area": bar_area, "spacing": spacing, "layers": layers},
                          criterio=criterio)["ok"]


def _web_ok(webs: list[dict], material: dict, layout: etabs_section.Layout, vu: float) -> bool:
    """The layout's vertical web steel meets the engine's minimum ratio (E.060 11.10.7 / 21.9.4, 11.10.10 and
    its spacing limit, or the engineer's 0.0025) in every web of a wall that resists `vu` (tonf)."""
    acw = round(sum(w["t"] * w["l"] for w in webs), 6)
    return all(_vertical_web_ok(round(vu, 6), acw, w["t"], material["fc"], material["fy"], w["bar_area"],
                                w["spacing"], w["layers"], layout.criterio)
               for w in etabs_section.web_vertical_steel(webs, layout))


def _layout_id(lay: etabs_section.Layout) -> str:
    layers = "" if lay.core_layers == 2 else f"x{lay.core_layers}c"
    return f"{lay.core_bar}@{lay.core_spacing:g}x{lay.core_length:g}{layers}|{lay.web_bar}@{lay.web_spacing:g}"


# --- P-M design memory --------------------------------------------------------------------------------------
# The P-M check of a layout depends on its section, the material, the force rows and the sign convention, and
# nothing else. The check of a story group is exactly the combination of the checks of its stories (every row
# must pass; the worst ratio is the largest one), so the outcome per (section, story rows, signs) is kept under a
# content fingerprint: the story grouping computes it once for every layout and story, and every later search
# (each group, each retry, the extended grid) finds it instead of asking the engine again.
_PM_MEMO: OrderedDict[tuple[str, str, tuple[str, ...]], tuple[tuple[bool, float], ...]] = OrderedDict()
_PM_MEMO_MAX = 400_000
_SCREEN_BATCH = 8  # P-M winners screened for the biaxial check at once
_PM_BATCH = 128  # candidates per engine call: bounds the JSON handed over and the work wasted past a first pass
RowSet = tuple[str, list[dict]]  # (fingerprint of the rows, the rows)


def _blob(wall: Wall) -> tuple[str, str]:
    """(section JSON, content fingerprint of section + material) of a built wall, serialised once per wall."""
    cached = wall.__dict__.get("_blob")
    if cached is None:
        text = json.dumps(wall.section())
        cached = (text, hashlib.sha256((text + "\0" + json.dumps(wall.material)).encode("utf-8")).hexdigest())
        wall.__dict__["_blob"] = cached
    return cached


def _row_sets(forces) -> list[RowSet]:
    """The force rows split by story (in order of appearance), each with its content fingerprint."""
    by_story: dict[str, list[dict]] = {}
    for f in forces:
        by_story.setdefault(f["story"], []).append(f)
    return [(hashlib.sha256(json.dumps(rows).encode("utf-8")).hexdigest(), rows) for rows in by_story.values()]


def _pm_fill(walls: list[Wall], sets: list[RowSet], signs: tuple[str, ...]) -> None:
    """Make sure the P-M outcome of every wall against every row set is in the memory: what is missing goes to
    the engine in parallel batches, the interaction diagrams of a wall built once for all its sets and signs."""
    todo: dict[tuple[str, tuple[int, ...]], dict[str, Wall]] = {}
    for w in walls:
        digest = _blob(w)[1]
        missing = tuple(i for i, (fp, _) in enumerate(sets) if (digest, fp, signs) not in _PM_MEMO)
        if missing:
            todo.setdefault((json.dumps(w.material), missing), {})[digest] = w
    for (_, missing), group in todo.items():
        pending = list(group.values())
        for lo in range(0, len(pending), _PM_BATCH):
            chunk = pending[lo:lo + _PM_BATCH]
            out = opt.evaluate_many([(str(k), 0.0, _blob(w)[0]) for k, w in enumerate(chunk)],
                                    [sets[i][1] for i in missing], chunk[0].material, signs)
            for w, per_set in zip(chunk, out):
                for i, per_sign in zip(missing, per_set):
                    _PM_MEMO[(_blob(w)[1], sets[i][0], signs)] = tuple(per_sign)
    while len(_PM_MEMO) > _PM_MEMO_MAX:
        _PM_MEMO.popitem(last=False)


def _pm_outcome(wall: Wall, sets: list[RowSet], signs: tuple[str, ...]) -> list[tuple[bool, float]]:
    """Per sign: does the wall pass every row of every set, and the worst demand/capacity over them."""
    digest = _blob(wall)[1]
    if any((digest, fp, signs) not in _PM_MEMO for fp, _ in sets):
        _pm_fill([wall], sets, signs)
    out = []
    for k in range(len(signs)):
        passes, worst = True, 0.0
        for fp, _ in sets:
            ok, dc = _PM_MEMO[(digest, fp, signs)][k]
            passes = passes and ok
            worst = max(worst, dc)
        out.append((passes, worst))
    return out


def _passing_in_cost_order(cands: list[dict], sets: list[RowSet], signs: tuple[str, ...], progress: dict):
    """Candidates that pass the P-M check under every sign, cheapest first (ties by id), each as the engine's
    evaluation row. A lazy cost-ordered search: candidates are verified in batches only as far as the caller
    keeps asking, and `progress["evaluated"]` is the number of candidates verified up to the last one yielded
    (all of them once the search is exhausted), exactly what a sequential search would have counted."""
    ordered = sorted(cands, key=lambda c: (c["cost"], c["id"]))
    progress["evaluated"] = 0
    for lo in range(0, len(ordered), _PM_BATCH):
        batch = ordered[lo:lo + _PM_BATCH]
        _pm_fill([c["section"] for c in batch], sets, signs)
        for i, c in enumerate(batch):
            per_sign = _pm_outcome(c["section"], sets, signs)
            if all(ok for ok, _ in per_sign):
                progress["evaluated"] = lo + i + 1
                yield {"id": c["id"], "cost": c["cost"], "passes": True,
                       "max_demand_capacity": max([0.0] + [dc for _, dc in per_sign]),
                       "per_sign": [{"sign": sg, "passes": ok, "max_demand_capacity": dc}
                                    for sg, (ok, dc) in zip(signs, per_sign)]}
    progress["evaluated"] = len(ordered)


@mcp.tool()
@runs.traced("optimize_layout", norm=NORM, articles=_articles("interaction", "section", "web"), files=("etabs_path",))
def optimize_layout(
    pier: str, story: str, etabs_path: str, out_path: str, stories: list[str] | None = None,
    grid: dict | None = None, cover: float | None = None, fy: float = 4200.0,
    signs: list[Sign] | None = None, strategy: Literal["cost_ordered", "exhaustive"] = "cost_ordered",
    biaxial: bool = True, web_vu: float | None = None,
    criterio: Criterio = DEFAULT_CRITERIO, redundante: bool = False,
) -> dict:
    """Cheapest reinforcement layout (by steel weight) of `pier` that passes the P-M check for
    every combination of `stories` (default: `story`) with every sign in `signs` (default both,
    while the engineer has not confirmed the moment sign). With biaxial (default) the winner must
    also pass the biaxial M2-M3 check: candidates passing the axis checks are tried in cost order.
    Layouts whose vertical web bars fall below the engine's minimum ratio or spacing for a wall
    resisting `web_vu` (tonf; default: the largest |V2| of `stories`, before any amplification)
    are discarded before the search. Geometry comes from the open ETABS model; `grid` overrides
    the candidate bars, lengths and spacings. Saves the winner as a section file. It does not size
    shear steel nor boundary-element length: check those next.

    `evaluated` counts the candidates the engine verified, in cost order, up to the first P-M winner (every
    candidate when none is returned, when strategy is "exhaustive" or when the biaxial check sent the search
    on to the next candidates). The default web spacings and cover follow the criterion; redundante scales
    the forces by 1.25."""
    crit.check(criterio)
    group = list(stories) if stories else [story]
    segs, angle, fc = _segments(_connect(), pier, story)
    forces = [f for f in _forces(etabs_path, pier, redundante) if f["story"] in group]
    if not forces:
        raise ValueError(f"no hay combinaciones de {pier} para los pisos {group}")
    cover = crit.cover(criterio) if cover is None else cover
    layouts = {_layout_id(lay): lay for lay in _layouts(grid, cover, criterio)}
    vu_web = max(abs(f["v2"]) for f in forces) if web_vu is None else web_vu
    webs, material = _web_geometry(tuple(segs), angle, fc, fy)
    # Layouts the engine's web-steel minimum discards are dropped before any bar is placed for them.
    kept = {k: lay for k, lay in layouts.items() if _web_ok(webs, material, lay, vu_web)}
    web_rejected = len(layouts) - len(kept)
    walls = {k: _built_wall(tuple(segs), angle, fc, fy, lay) for k, lay in kept.items()}
    cands = [{"id": k, "cost": round(w.steel_area * STEEL_KG_PER_CM2_M, 6), "section": w} for k, w in walls.items()]
    sign_list = tuple(dict.fromkeys(signs or ("as_exported", "inverted")))
    block = crit.block(criterio, ("forces", "interaction", "CRIT-00-§4.areas", "CRIT-00-§4.espaciamientos",
                                  "CRIT-00-§5.recubrimiento", "CRIT-02-§2"), redundante=redundante)
    if not cands:
        return {"found": False, "evaluated": 0, "total": 0, "stories": group, "biaxial_tried": 0,
                "web_rejected": web_rejected, "web_vu": vu_web, "criterio": block}
    sets = _row_sets(forces)
    progress: dict = {}
    # both strategies find the same winner; the search is lazy (see _passing_in_cost_order)
    passing = _passing_in_cost_order(cands, sets, sign_list, progress)
    best, biaxial_dc, tried = None, None, 0
    if not biaxial:
        best = next(passing, None)
    else:
        # Layouts that pass P-M, cheapest first, until one also passes the biaxial check. Layouts that fail are
        # rejected by a screen that stops at the first failing row of each, trying first the rows that failed for
        # the layouts before (neighbours in cost fail on the same combination) and screening a few layouts at once;
        # the first one that survives the screen gets the full check. The verdict is the one the full check gives.
        hot: list[int] = []
        while best is None:
            batch = list(itertools.islice(passing, _SCREEN_BATCH))
            if not batch:
                break
            order = hot + [i for i in range(len(forces)) if i not in hot]
            failing = core.biaxial_first_failures(
                [_blob(walls[row["id"]])[0] for row in batch], walls[batch[0]["id"]].material,
                [forces[i] for i in order], sign_list)
            for row, f in zip(batch, failing):
                tried += 1
                if f is not None:
                    hot = [order[f]] + [i for i in hot if i != order[f]][:5]
                    continue
                dc = _biaxial_dc(walls[row["id"]], forces, sign_list)
                if max(dc.values()) <= 1.0:
                    best, biaxial_dc = row, dc
                    break
    if strategy == "exhaustive" or tried > 1:
        # Every candidate was asked for (exhaustive) or the search went back over the P-M passes for a biaxial
        # winner: the report counts all of them, as the full pass always did. The memory holds most already.
        _pm_fill([c["section"] for c in cands], sets, sign_list)
        progress["evaluated"] = len(cands)
    if not best:
        return {"found": False, "evaluated": progress["evaluated"], "total": len(cands), "stories": group,
                "biaxial_tried": tried, "web_rejected": web_rejected, "web_vu": vu_web, "criterio": block}
    lay = layouts[best["id"]]
    built = etabs_build_section(out_path, pier, story, lay.core_bar, lay.core_length, lay.core_spacing,
                                lay.web_bar, lay.web_spacing, cover, fy, stories=group, core_layers=lay.core_layers,
                                criterio=criterio)
    # Files keep the unscaled ETABS forces: every consumer applies `redundante` itself.
    etabs_section.attach_forces(out_path, [f for f in _forces(etabs_path, pier) if f["story"] in group],
                                {"file": Path(etabs_path).name, "sha256": approvals.sha256_file(etabs_path),
                                 "combos": sorted({f["combo"] for f in forces}),
                                 **({"redundante": True} if redundante else {})})
    built["sha256"] = approvals.sha256_file(out_path)
    return {"found": True, "layout": etabs_section.layout_dict(lay), "steel_kg_per_m": best["cost"],
            "max_demand_capacity": best["max_demand_capacity"], "per_sign": best["per_sign"],
            "evaluated": progress["evaluated"], "total": len(cands), "section": built["path"],
            "section_sha256": built["sha256"], "stories": group,
            "biaxial_demand_capacity": biaxial_dc, "biaxial_tried": tried,
            "web_rejected": web_rejected, "web_vu": vu_web, "criterio": block}


def _biaxial_dc(wall: Wall, forces: list[dict], signs: tuple[str, ...]) -> dict[str, float]:
    """Worst biaxial demand/capacity of a layout per sign; the contours are built once for all the signs."""
    return {sg: r["max_demand_capacity"] for sg, r in core.check_biaxial_signs(wall, forces, signs).items()}


@mcp.tool()
@runs.traced("group_pier_stories", norm=NORM, articles=_articles("interaction", "section", "web"), files=("etabs_path",))
def group_pier_stories(
    pier: str, etabs_path: str, max_groups: int = 3, grid: dict | None = None, cover: float | None = None,
    fy: float = 4200.0, signs: list[Sign] | None = None, criterio: Criterio = DEFAULT_CRITERIO,
    redundante: bool = False,
) -> dict:
    """Split the stories of `pier` into at most `max_groups` consecutive groups ('1er @ 3er'),
    each with one layout that passes the P-M check in all its stories, minimising steel weight
    (exact dynamic programming). Each story uses its own geometry from the open ETABS model; the
    weight per metre of a layout is taken at the lowest story. Check shear and boundary elements
    per group afterwards. When some stories have no layout at all, `found` is false and
    `partial_groups` still lists every group: the stories nothing carries (found=false) and the
    designable runs of consecutive stories, each grouped on its own."""
    crit.check(criterio)
    model = _connect()
    info = _levels(model, pier, _combos_of(etabs_path, pier)[0])
    order = list(info["stories_m"])  # bottom-up
    heights = [info["stories_m"][s][1] - info["stories_m"][s][0] for s in order]
    layouts = list({_layout_id(lay): lay for lay in _layouts(grid, cover, criterio)}.values())
    ids = [_layout_id(lay) for lay in layouts]
    sign_list = tuple(dict.fromkeys(signs or ("as_exported", "inverted")))
    all_rows = _forces(etabs_path, pier, redundante)
    stories = []  # per story: (geometry key, rows, indices of the layouts whose web steel is enough)
    for s in order:
        segs, angle, fc = _segments(model, pier, s)
        forces = [f for f in all_rows if f["story"] == s]
        vu = max((abs(f["v2"]) for f in forces), default=0.0)  # before amplification: design_pier rechecks it
        key = (tuple(segs), angle, fc)
        webs, material = _web_geometry(*key, fy)
        _built_wall(*key, fy, layouts[0])  # a wall that cannot be built (cover) is an error whatever the web steel says
        usable = [k for k, lay in enumerate(layouts) if forces and _web_ok(webs, material, lay, vu)]
        stories.append((key, forces, usable))
    # The weight per metre of every layout comes from the lowest story; layouts no story can use never enter a
    # group, so their weight is not needed (and their bars are never placed).
    needed = {k for _, _, usable in stories for k in usable}
    first_key = stories[0][0]
    cost = [_built_wall(*first_key, fy, lay).steel_area * STEEL_KG_PER_CM2_M if k in needed else 0.0
            for k, lay in enumerate(layouts)]
    feasible = [[False] * len(layouts) for _ in order]
    by_geometry: dict[tuple, list[int]] = {}
    for i, (key, forces, usable) in enumerate(stories):
        if usable:
            by_geometry.setdefault(key, []).append(i)
    for key, members in by_geometry.items():  # stories of one geometry share every layout's diagrams
        wanted = sorted({k for i in members for k in stories[i][2]})
        walls = {k: _built_wall(*key, fy, layouts[k]) for k in wanted}
        sets = {i: _row_sets(stories[i][1])[0] for i in members}  # one story's rows: a single set
        row_sets = [sets[i] for i in members]
        _pm_fill(list(walls.values()), row_sets, sign_list)
        for i in members:
            for k in stories[i][2]:
                feasible[i][k] = all(ok for ok, _ in _pm_outcome(walls[k], [sets[i]], sign_list))
    cands = [{"id": i, "cost_per_m": round(c, 6)} for i, c in zip(ids, cost)]
    g = opt.group_stories(heights, cands, feasible, max_groups)
    block = crit.block(criterio, ("forces", "interaction", "CRIT-00-§4.areas", "CRIT-00-§4.espaciamientos",
                                  "CRIT-00-§5.recubrimiento", "CRIT-02-§2"), redundante=redundante)
    if g is None:
        return {"found": False, "stories": order, "max_groups": max_groups, "criterio": block,
                "infeasible_stories": _infeasible(feasible, order),
                "partial_groups": _partial_groups(pier, order, heights, cands, feasible, layouts, max_groups)}
    groups = []
    for x in g["groups"]:
        members = order[x["first"]:x["last"] + 1]
        groups.append({"stories": members, "title": dxf.level_title(pier, members),
                       "layout": etabs_section.layout_dict(layouts[x["candidate"]]), "steel_kg": round(x["cost"], 1)})
    return {"found": True, "groups": groups, "total_steel_kg": round(g["total_cost"], 1), "stories": order,
            "criterio": block}


def _combos_of(etabs_path: str, pier: str) -> list[str]:
    """Load cases / combinations of the exported rows, by their ETABS names (no " Max" / " Min" step label)."""
    combos = sorted({etabs_live.case_name(f["combo"]) for f in _forces(etabs_path, pier)})
    if not combos:
        raise ValueError(f"no hay combinaciones de {pier} en {Path(etabs_path).name}")
    return combos


@mcp.tool()
def export_memoria(
    out_path: str, project: str, cdb_path: str, etabs_path: str, pier: str, story: str, hm: float,
    sign: Sign, delta_u: float | None = None, r: float = 6.0, bar: str = '3/8"',
    z_bottom_m: float | None = None, two_stories_m: float | None = None, approval_id: int | None = None,
    base_story: str | None = None, base_cdb_path: str | None = None,
    mua_at: Literal["base", "critical_max"] = "base",
    criterio: Criterio = DEFAULT_CRITERIO, redundante: bool = False, skip_shear: bool = False,
) -> dict:
    """Design report (Excel): section, P-M check, shear and boundary elements, every article
    applied with its verification status, run ids and fingerprints, and the engineer's signed
    approval when approval_id is given (otherwise it is marked SIN APROBAR). All numbers come
    from the engine tools, each of which records its own run. skip_shear leaves the shear sheet out
    (story groups made only of basements, where shear is not checked)."""
    wall = read_wall(cdb_path)
    checks = check_wall(cdb_path, etabs_path, pier=pier, sign=sign, criterio=criterio, redundante=redundante)
    shear = None if skip_shear else design_shear(
        cdb_path, etabs_path, story=story, hm=hm, pier=pier, sign=sign, r=r, bar=bar,
        z_bottom_m=z_bottom_m, two_stories_m=two_stories_m, base_story=base_story,
        base_cdb_path=base_cdb_path, mua_at=mua_at, criterio=criterio, redundante=redundante)
    boundary = None if delta_u is None else check_boundary_elements(
        cdb_path, etabs_path, story=story, delta_u=delta_u, hm=hm, pier=pier, sign=sign, criterio=criterio,
        redundante=redundante)
    traced = [("check_wall", checks), ("design_shear", shear), ("check_boundary_elements", boundary)]
    traced = [(t, x) for t, x in traced if x is not None]
    articles = {a["code"]: a for _, x in traced for a in runs.get(x["run_id"])["articles"]}
    approval = approvals.require(approval_id, cdb_path) if approval_id is not None else None
    stories = etabs_section.stories(cdb_path) if cdb_path.lower().endswith(".json") else [story]
    path = memoria.write_memoria(
        out_path, project={"name": project, "pier": pier, "story_group": dxf.level_title(pier, stories)},
        wall=wall, checks=checks, shear=shear, boundary=boundary, articles=list(articles.values()),
        runs=[{"tool": t, "run_id": x["run_id"], "fingerprint": x["fingerprint"]} for t, x in traced],
        approval=approval, core_details=_wall(cdb_path).core_details or None,
    )
    return {"path": str(path), "runs": [x["run_id"] for _, x in traced], "approved": approval is not None,
            "unverified_articles": sum(1 for a in articles.values() if not a.get("verified"))}


def _infeasible(feasible: list[list[bool]], order: list[str]) -> list[str]:
    return [s for s, row in zip(order, feasible) if not any(row)]


def _partial_groups(pier: str, order: list[str], heights: list[float], cands: list[dict], feasible: list[list[bool]],
                    layouts: list[etabs_section.Layout], max_groups: int) -> list[dict]:
    """Groups when some stories have no layout at all: those stories form groups of their own that are
    reported as not found, and every run of consecutive designable stories is grouped by the engine on
    its own (at most `max_groups` groups per run), so one story that nothing carries does not hide
    the rest of the wall."""
    groups, i = [], 0
    while i < len(order):
        designable = any(feasible[i])
        j = i
        while j + 1 < len(order) and any(feasible[j + 1]) == designable:
            j += 1
        if not designable:
            groups.append({"stories": order[i:j + 1], "found": False})
        else:
            run = slice(i, j + 1)
            g = opt.group_stories(heights[run], cands, feasible[run], max_groups) or                 opt.group_stories(heights[run], cands, feasible[run], j + 1 - i)  # one group per story always exists
            for x in g["groups"]:
                members = order[i + x["first"]:i + x["last"] + 1]
                groups.append({"stories": members, "found": True, "title": dxf.level_title(pier, members),
                               "layout": etabs_section.layout_dict(layouts[x["candidate"]]),
                               "steel_kg": round(x["cost"], 1)})
        i = j + 1
    return groups


def _wall_length_m(wall: Wall) -> float:
    """Total wall length in plan (m): the long side of every disjoint strip, for horizontal bars."""
    return sum(max(r["w"], r["h"]) for r in wall.rects) / 100.0


def _group_ends(sec: str, forces: str, stories: list[str], pier: str, delta_u: float, hm: float,
                signs: list[Sign], criterio: Criterio = DEFAULT_CRITERIO, redundante: bool = False) -> list[dict]:
    """Engine end checks (`check_boundary_elements`) of every story of a group that has bottom-section
    forces, for every sign: a wall end needs a special boundary element if any of them says so."""
    rows = {f["story"] for f in _forces(forces, pier) if f["location"] == "Bottom"}
    return [e for st in stories if st in rows for sg in signs
            for e in check_boundary_elements(sec, forces, story=st, delta_u=delta_u, hm=hm, pier=pier,
                                             sign=sg, criterio=criterio, redundante=redundante)["ends"]]


BASEMENT_SHEAR_STATUS = "no se revisa corte: sótano"


def _basement_shear(story: str) -> dict:
    """Shear entry of a basement story: the superstructure's shear design is not applied there, and that is
    neither a pass nor a failure (`ok` stays true so the group is not flagged)."""
    return {"story": story, "basement": True, "status": BASEMENT_SHEAR_STATUS, "bar": "", "spacing": 0.0,
            "amplified": False, "label": None, "amplification": None, "vu": 0.0, "ok": True, "vu_threshold": None,
            "rho_h_min": None, "rho_h": None, "rho_v_min": None, "rho_v": None, "web_ok": True, "run_id": None}


def _group_takeoff(wall: Wall, heights: dict[str, float], shear: list[dict], ties: list[dict], tie_bar: str,
                   waste: float, criterio: Criterio = DEFAULT_CRITERIO) -> dict:
    """Steel take-off of a story group with the engine (placa-core takeoff). Special cores carry hoops and
    crossties, ordinary ones a perimeter hoop at the engine's spacing, and cores with none weigh nothing."""
    cores = []
    for c, conf in zip(wall.cores, ties):
        kind = conf.get("detail", "special")
        if kind == "none" or not conf.get("s"):
            continue
        cores.append({"kind": kind, "hoop_perimeter": 2 * (c["w"] + c["h"]) - 16.0, "crossties": conf["crossties"],
                      "crosstie_length": min(c["w"], c["h"]), "bar_area": crit.bar_area(tie_bar, criterio, "final"),
                      "spacing": conf["s"]})
    horizontal = [{"height": heights[x["story"]], "bar_area": crit.bar_area(x["bar"], criterio, "final"),
                   "spacing": x["spacing"], "layers": 2} for x in shear if x["spacing"] > 0]
    return core.takeoff(longitudinal_area=wall.steel_area, height=sum(heights.values()),
                        horizontal_length=_wall_length_m(wall), horizontal=horizontal, cores=cores,
                        concrete_area=wall.concrete_area, waste=waste, criterio=criterio)


@mcp.tool()
@runs.traced("design_pier", norm=NORM,
             articles=_articles("interaction", "section", "shear", "web", "boundary", "confinement"))
def design_pier(
    pier: str, out_dir: str, r: float, drift_factor: float, combos: list[str], seismic_cases: list[str],
    max_groups: int = 2, tie_bar: str = '3/8"', waste: float = 0.0, project: str = "",
    signs: list[Sign] | None = None, grid: dict | None = None,
    mua_at: Literal["base", "critical_max"] = "base",
    criterio: Criterio = DEFAULT_CRITERIO, redundante: bool = False, basements: int = 0,
) -> dict:
    """End-to-end design of one ETABS pier, for the engineer to review and approve:
    pier forces for `combos` -> story groups by exact DP -> per group the cheapest layout passing
    P-M with every sign and the minimum vertical web steel (E.060 11.10.7 / 21.9.4, 11.10.10) ->
    boundary-element length over every story of the group (cores lengthened until they cover it);
    ends that need no special boundary element get ordinary ties or none (E.060 21.9.7.6) ->
    critical-height shear with the base factor and the minimum web ratios -> engine-designed ties and crossties -> steel
    take-off -> DXF detail and Excel report (SIN APROBAR). r (E.030 R), drift_factor (e.g. 0.85R or
    0.75R for the design displacement) and the combinations are the engineer's: always ask.
    seismic_cases are the cases/combos whose elastic top displacement defines δu (the larger one,
    along the wall length, is used). criterio selects the rules ('ingeniero': the engineer's criteria of
    Proyecto_BIM, the default, or 'e060'); redundante multiplies P, M and V by 1.25. The result lists the
    criteria applied, the points the source leaves open and the engine's warnings in `criterio`.
    basements (default 0) is the number of lowest building stories that are basements: the wall base is the
    first story above them (hm, the critical height and δu are measured from it), the amplification base
    Mn/Mua is taken there, and shear is not checked in the basements (flexure still is).
    Nothing is approved or written into ETABS or AutoCAD."""
    crit.check(criterio)
    if basements < 0:
        raise ValueError("el número de sótanos no puede ser negativo")
    if tie_bar not in REBAR:
        raise ValueError(f"diámetro de estribo desconocido {tie_bar}")
    min_s = crit.min_shear_spacing(criterio)
    sign_list = list(signs or ("as_exported", "inverted"))
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    forces = str(out / f"{pier}_forces.csv")
    etabs_export_pier_forces(forces, combos=combos, piers=[pier])
    _forces.cache_clear()
    standalone = _run_reads.get() is None  # inside design_building the context is saved once, at the end
    with _reads_scope():  # ETABS is read once for the whole run (see `_run_reads`)
        result = _design_pier(
            pier, out, forces, r, drift_factor, combos, seismic_cases, max_groups, tie_bar, waste, project,
            sign_list, grid, mua_at, criterio, redundante, min_s, basements)
        return _with_context(result, _save_context(_connect(), out, drift_factor)) if standalone else result


def _design_pier(pier: str, out: Path, forces: str, r: float, drift_factor: float, combos: list[str],
                 seismic_cases: list[str], max_groups: int, tie_bar: str, waste: float, project: str,
                 sign_list: list[Sign], grid: dict | None, mua_at: str, criterio: str, redundante: bool,
                 min_s: float, basements: int = 0) -> dict:
    model = _connect()
    disp = max((_displacement(model, pier, c, basements) for c in seismic_cases),
               key=lambda d: d["top_elastic_displacement_cm"])
    levels, two, hm = disp["stories_m"], disp["two_stories_m"], disp["hm_m"]
    du = drift_factor * disp["top_elastic_displacement_cm"]
    order = list(levels)
    basement_stories = list(disp.get("basement_stories") or [])
    if len(basement_stories) >= len(order):
        raise ValueError(f"el pier {pier} no tiene pisos sobre los {basements} sótanos")
    base_story = disp.get("base_story") or order[len(basement_stories)]
    result = {"pier": pier, "criterio_id": criterio, "redundante": redundante, "hm_m": hm, "delta_u_cm": du,
              "r": r, "drift_factor": drift_factor,
              "seismic_case": disp["output"],
              "stories": order, "stories_m": levels, "base_m": disp.get("base_m", 0.0), "tie_bar": tie_bar,
              "levels_m": levels, "two_stories_m": two, "base_story": base_story,
              "forces": forces, "groups": []}
    if basements:  # buildings without basements keep their result exactly as before
        result |= {"basements": basements, "basement_stories": basement_stories}

    grouping = group_pier_stories(pier, forces, max_groups=max_groups, grid=grid, signs=sign_list,
                                  criterio=criterio, redundante=redundante)
    if not grouping["found"] and grid is None:  # one retry with heavier bars and longer cores
        grid = _extended_grid(criterio)
        grouping = group_pier_stories(pier, forces, max_groups=max_groups, grid=grid, signs=sign_list,
                                      criterio=criterio, redundante=redundante)
        result["extended_grid"] = True
    if not grouping["found"]:  # each group is still designed and reported on its own
        infeasible = grouping.get("infeasible_stories", [])
        result["infeasible_stories"] = infeasible
        result["advice"] = (
            "ningún armado de la grilla cumple flexocompresión en esos pisos: amplía la grilla "
            "(diámetros, longitudes de núcleo) o revisa la sección en el modelo" if infeasible else
            f"hacen falta más de {max_groups} grupos de pisos: sube max_groups o amplía la grilla")
    planned = grouping["groups"] if grouping["found"] else grouping["partial_groups"]
    groups: list[tuple[list[str], bool]] = []  # (stories, no layout carries them)
    for g in planned:
        if not g.get("found", True):
            groups.append((g["stories"], True))
            continue
        run, prev = [], None
        for s in g["stories"]:  # split where geometry, axis or f'c change
            segs, ang, fc = _segments(model, pier, s)
            key = (tuple(etabs_section.merge(etabs_section.to_local(segs, ang))), round(ang, 6), round(fc, 6))
            if run and key == prev:
                run[-1].append(s)
            else:
                run.append([s])
            prev = key
        groups += [(r_, False) for r_ in run]

    base_section = None  # section of the group holding the base story: its Mn/Mua amplifies the rest
    for grp, undesignable in groups:
        if undesignable:
            result["groups"].append({"stories": grp, "found": False, "boundary_needed_cm": 0.0,
                                     "reason": "ningún armado de la grilla cumple flexocompresión en estos pisos"})
            continue
        name = f"{grp[0]}-{grp[-1]}" if len(grp) > 1 else grp[0]
        sec = str(out / f"{pier}_{name}.json")
        web_vu, failure = None, None
        gw: list[dict] = []  # warnings of this group (the engine's, deduplicated at the end)
        for _web_pass in range(2):  # 2nd pass: the amplified shear needs a heavier vertical web than P-M did
            need, min_core, max_spacing, opt_res, layers3 = 0.0, 0.0, None, None, False
            for _ in range(8):
                g_grid = dict(grid or {})
                if layers3:
                    g_grid["core_layers"] = [3]
                if min_core:
                    lengths = g_grid.get("core_lengths", LAYOUT_GRID["core_lengths"]) + [120, 150, 180, 200, 250]
                    g_grid["core_lengths"] = sorted({L for L in lengths if L >= min_core})
                if max_spacing:  # neighbouring core bars must sit within hx_max for crossties to work
                    spacings = g_grid.get("core_spacings", LAYOUT_GRID["core_spacings"]) + [7.5, 10, 12.5]
                    g_grid["core_spacings"] = sorted({x for x in spacings if x <= max_spacing})
                opt_res = optimize_layout(pier, grp[0], forces, sec, stories=grp, grid=g_grid or None,
                                          signs=sign_list, web_vu=web_vu, criterio=criterio, redundante=redundante)
                if not opt_res["found"]:
                    break
                ends = _group_ends(sec, forces, grp, pier, du, hm, sign_list, criterio, redundante)
                gw += [w for e in ends for w in e["advertencias"]]
                need = max((e["length"] for e in ends if e["needs_special"]), default=0.0)
                if need > opt_res["layout"]["core_length"] + 1e-6:
                    min_core = need
                    continue
                # Each core gets the detail the engine decided for its end: special, ordinary ties or none.
                etabs_section.attach_core_details(sec, core_details(_wall(sec), ends))
                _wall.cache_clear()
                conf = core_confinement(_wall(sec), tie_bar, criterio=criterio)
                gw += [w for c in conf for w in c.get("advertencias", [])]
                if any(c.get("needs_middle_layer") for c in conf) and not layers3:
                    layers3 = True  # layers too far apart for hx: add the middle layer of core bars
                    continue
                tight = [c for c in conf if c.get("needs_closer_bars")]
                if not tight:
                    break
                limit = min(c.get("hx_limit") or c["hx_max"] for c in tight)
                if max_spacing is not None and max_spacing <= limit:
                    break  # already as close as the grid allows: report it
                max_spacing = limit
            if not opt_res or not opt_res["found"] or need > opt_res["layout"]["core_length"] + 1e-6:
                reason = ("ningún armado de la grilla cumple flexocompresión y biaxial con ambos signos"
                          if not opt_res or not opt_res["found"] else
                          f"el elemento de borde requiere {need:.0f} cm, más que el núcleo más largo de la grilla")
                if opt_res and not opt_res["found"] and opt_res.get("web_rejected"):
                    reason += (f" y el refuerzo vertical mínimo del alma ({opt_res['web_rejected']} armados "
                               "descartados por no alcanzarlo)")
                failure = reason
                break
            checks = {s: check_wall(sec, forces, pier=pier, sign=s, criterio=criterio, redundante=redundante)
                      for s in sign_list}
            biaxial = {s: check_wall_biaxial(sec, forces, pier=pier, sign=s, criterio=criterio, redundante=redundante)
                       for s in sign_list}
            gw += [w for c in (*checks.values(), *biaxial.values()) for w in c["criterio"]["advertencias"]]
            if base_story in grp:
                base_section = sec
            shear = []
            # The base factor Mn/Mua needs the designed section of the base group: without it this group's
            # shear is computed with its own values only, and the result says so instead of passing it.
            has_super = any(st not in basement_stories for st in grp)  # a basement-only group has no shear to check
            base_missing = has_super and base_story not in grp and base_section is None
            base_kw = ({"base_story": None, "base_cdb_path": None} if base_missing
                       else {"base_story": base_story, "base_cdb_path": base_section})
            for st in grp:
                if st in basement_stories:  # E.060 shear design applies to the superstructure only
                    shear.append(_basement_shear(st))
                    continue
                sh = None
                for bar in ('3/8"', '1/2"', '5/8"', '3/4"'):
                    sh = design_shear(sec, forces, story=st, hm=hm, pier=pier, r=r, bar=bar, z_bottom_m=levels[st][0],
                                      two_stories_m=two, mua_at=mua_at, criterio=criterio, redundante=redundante,
                                      **base_kw)
                    if sh["spacing"] >= min_s:
                        break
                gw += sh["criterio"]["advertencias"]
                wc = sh["web_check"]
                shear.append({"story": st, "bar": bar, "spacing": sh["spacing"], "amplified": sh["amplified"],
                              "label": (f'1Ø{bar}@{crit.spacing_label(sh["spacing"], "web")}'
                                        if criterio == "ingeniero" and sh["spacing"] > 0 else None),
                              "amplification": sh["amplification"], "vu": sh["vu"], "ok": sh["within_max_strength"],
                              "vu_threshold": sh["vu_threshold"], "rho_h_min": sh["rho_h_min"],
                              "rho_h": sh["rho_h_provided"], "rho_v_min": wc["requirement"]["rho_v_min"],
                              "rho_v": min((v["rho_provided"] for v in wc["vertical"]), default=None),
                              "web_ok": wc["ok"], "run_id": sh["run_id"]})
            if all(x["web_ok"] for x in shear) or web_vu is not None:
                break
            web_vu = max(x["vu"] for x in shear if not x.get("basement"))
        if failure:
            result["groups"].append({"stories": grp, "found": False, "boundary_needed_cm": need, "reason": failure})
            continue
        wall = _wall(sec)
        detail = export_dxf(sec, str(out / f"{pier}_{name}.dxf"), pier, ties_bar=tie_bar)
        heights = {s: levels[s][1] - levels[s][0] for s in grp}
        steel = _group_takeoff(wall, heights, shear, detail.get("confinement", []), tie_bar, waste, criterio)
        checked = [x for x in shear if not x.get("basement")]
        gov = max(checked or shear, key=lambda x: x["vu"])
        report = export_memoria(str(out / f"memoria_{pier}_{name}.xlsx"), project or pier, sec, forces, pier=pier,
                                story=gov["story"], hm=hm, sign=sign_list[0], delta_u=du, r=r,
                                bar=gov["bar"] or tie_bar, z_bottom_m=levels[gov["story"]][0], two_stories_m=two,
                                base_story=base_story if base_section else None, base_cdb_path=base_section,
                                mua_at=mua_at, criterio=criterio, redundante=redundante, skip_shear=not checked)
        result["groups"].append({
            "stories": grp, "found": True, "title": detail["title"], "layout": opt_res["layout"], "section": sec,
            "max_demand_capacity": {s: c["max_demand_capacity"] for s, c in checks.items()},
            "flexure_ok": all(c["passes"] for c in checks.values()), "boundary_needed_cm": need,
            "biaxial_demand_capacity": {s: b["max_demand_capacity"] for s, b in biaxial.items()},
            "biaxial_ok": all(b["passes"] for b in biaxial.values()),
            "biaxial_out_of_range": any(b["out_of_range"] for b in biaxial.values()),
            "shear": shear,
            "shear_ok": not base_missing and all(
                x.get("basement") or (x["ok"] and x["spacing"] >= min_s and x["web_ok"]) for x in shear),
            "shear_note": ("el grupo de la base no tiene armado: el corte no incluye el factor Mn/Mua de la base "
                           "(E.060 21.9.5.3) y debe revisarse" if base_missing else
                           BASEMENT_SHEAR_STATUS if not has_super else None),
            "web_layouts_rejected": opt_res.get("web_rejected", 0),
            "core_details": [{"core": c["core"], "detail": c.get("detail"), "s": c.get("s")}
                             for c in detail.get("confinement", [])],
            "cores_failing_hx": detail.get("cores_failing_hx", []),
            "cores_needing_closer_bars": detail.get("cores_needing_closer_bars", []),
            "steel": steel, "dxf": detail["path"], "memoria": report["path"],
            "check_runs": {s: c["run_id"] for s, c in checks.items()},
            "advertencias": crit.merge_warnings(gw),
        })
    ok = [g for g in result["groups"] if g.get("found")]
    result["found"] = bool(ok) and len(ok) == len(result["groups"])
    result["complete"] = result["found"] and all(_group_complete(g) for g in ok)
    result["steel_total_kg"] = sum(g["steel"]["total_kg"] for g in ok)
    result["criterio"] = crit.block(
        criterio, ("forces", "interaction", "section", "shear", "web", "boundary", "confinement",
                          "CRIT-00-§4.areas", "CRIT-00-§4.espaciamientos", "CRIT-00-§5.recubrimiento",
                          "CRIT-00-§7.redondeo", "CRIT-02-§2", "CRIT-04-§2.eje2", "CRIT-03-§3.notacion"),
        crit.merge_warnings(grouping["criterio"]["advertencias"], *(g.get("advertencias", []) for g in ok),
                            crit.table_warnings({b["designation"] for g in ok for b in _wall(g["section"]).bars}, criterio)),
        redundante)
    return result


def _group_complete(g: dict) -> bool:
    """A designed group meets every check: flexure, biaxial, shear with the web minimum (`shear_ok`),
    and the boundary ties (hx and bar spacing of every core)."""
    return bool(g.get("found") and g.get("flexure_ok") and g.get("biaxial_ok") and g.get("shear_ok")
                and not g.get("cores_failing_hx") and not g.get("cores_needing_closer_bars"))


# What the app and the CLI read of a group. Lists and maps are always present (empty when the group has
# no design) and flags default to false: a null there made the desktop app refuse the whole building.
_GROUP_LISTS = ("stories", "shear", "cores_failing_hx", "cores_needing_closer_bars", "core_details", "advertencias")
_GROUP_MAPS = ("max_demand_capacity", "biaxial_demand_capacity")
_GROUP_FLAGS = ("found", "flexure_ok", "biaxial_ok", "shear_ok", "biaxial_out_of_range")
_GROUP_OPTIONAL = ("title", "reason", "layout", "steel", "section", "dxf", "memoria", "shear_note")


def _group_summary(g: dict) -> dict:
    out = {k: list(g.get(k) or []) for k in _GROUP_LISTS}
    out |= {k: dict(g.get(k) or {}) for k in _GROUP_MAPS}
    out |= {k: bool(g.get(k)) for k in _GROUP_FLAGS}
    out |= {k: g.get(k) for k in _GROUP_OPTIONAL}
    out["boundary_needed_cm"] = g.get("boundary_needed_cm") or 0.0
    out["web_layouts_rejected"] = g.get("web_layouts_rejected") or 0
    return out


IMPROVE_GROUPS = (3, 4)  # story-group counts tried beyond the engineer's own
THICKNESS_STEP_CM = 5.0
THICKNESS_MAX_EXTRA_CM = 50.0
MUA_LABEL = {"base": "base (lectura literal)", "critical_max": "máximo en el piso base"}


def _web_thickness(wall: Wall) -> float:
    """Web thickness the shear design uses (cm)."""
    if wall.web is None and wall.webs:
        return max(w["t"] for w in wall.webs)
    return wall.web or min(rect["w"] for rect in wall.rects)


def _load_baseline(path: str | None, pier: str) -> dict | None:
    """A previous `design_pier` result of this pier that carries what the improvement needs, or None."""
    if not path or not Path(path).is_file():
        return None
    try:
        doc = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    ok = isinstance(doc, dict) and doc.get("pier") == pier and "levels_m" in doc and "forces" in doc
    return doc if ok and Path(doc["forces"]).is_file() else None


def _section_change(base: dict, pier: str, r: float, mua_at: str) -> dict | None:
    """When a story's shear exceeds the maximum strength Vn max (E.060 11.10.3) of the web, the thinnest web
    (t + 5 cm steps) the engine's shear design accepts for those stories. A structural change for the engineer
    to consider in the model: never applied here, never written to ETABS. Mn and the bars are those of the
    current section, so the design must be redone once the model changes."""
    base_story = base.get("base_story")
    groups = [g for g in base["groups"] if g.get("found")]
    failing = [g for g in groups if any(not x["ok"] for x in g["shear"])]
    base_sec = next((g["section"] for g in groups if base_story in g["stories"]), None)
    if not failing or base_sec is None:
        return None
    _forces.cache_clear()
    out = []
    for g in failing:
        stories = [x["story"] for x in g["shear"] if not x["ok"]]
        now = _web_thickness(_wall(g["section"]))
        needed = None
        for k in range(1, int(THICKNESS_MAX_EXTRA_CM / THICKNESS_STEP_CM) + 1):
            extra = k * THICKNESS_STEP_CM
            if all(_shear_design(g["section"], base["forces"], story=s, hm=base["hm_m"], pier=pier, r=r,
                                 z_bottom_m=base["levels_m"][s][0], two_stories_m=base["two_stories_m"],
                                 base_story=base_story, base_cdb_path=base_sec, mua_at=mua_at,
                                 web_extra_cm=extra)["within_max_strength"] for s in stories):
                needed = now + extra
                break
        out.append({"stories": g["stories"], "failing_stories": stories, "current_thickness_cm": now,
                    "needed_thickness_cm": needed, "found": needed is not None})
    return {"kind": "section_change", "decision": "section_change", "found": all(x["found"] for x in out),
            "groups": out, "step_cm": int(THICKNESS_STEP_CM), "max_extra_cm": int(THICKNESS_MAX_EXTRA_CM),
            "requires_engineer_decision": True, "applied": False,
            "note": "Cambio estructural a considerar por el ingeniero: PlacaIA no lo aplica ni escribe nada en ETABS. "
                    "El motor evaluó el corte con el espesor mayor manteniendo Mn y las barras de hoy: tras cambiar "
                    "el modelo hay que volver a diseñar la placa."}


@mcp.tool()
@runs.traced("improve_pier", norm=NORM, files=("baseline_path",),
             articles=_articles("interaction", "section", "shear", "web", "boundary", "confinement"))
@_shared_reads
def improve_pier(
    pier: str, out_dir: str, r: float, drift_factor: float, combos: list[str], seismic_cases: list[str],
    max_groups: int = 2, tie_bar: str = '3/8"', waste: float = 0.0, project: str = "",
    signs: list[Sign] | None = None, mua_at: Literal["base", "critical_max"] = "base",
    baseline_path: str | None = None, criterio: Criterio = DEFAULT_CRITERIO, redundante: bool = False,
    basements: int = 0,
) -> dict:
    """Alternatives to a designed pier, every one produced by the engine (design_pier / design_shear) and
    compared in a deterministic ranking (complete, shear ok, steel kg, max D/C): more story groups
    (3 and 4), the extended grid of bars and core lengths, and BOTH Mua criteria side by side. The Mua
    criterion is the engineer's decision: it is listed, flagged and never suggested. When a story's shear
    exceeds Vn max, `section_change` gives the web thickness (t + 5 cm steps) the engine accepts: a
    structural change to weigh in the model, never applied. Nothing is approved or written to ETABS or
    AutoCAD. r, drift_factor, combos and seismic_cases are the engineer's: always ask. `baseline_path`
    is an earlier `resultado_design.json` of the same pier, reused instead of designing it again.
    Each alternative carries its full design (sections, DXF and report files) for review: SIN APROBAR."""
    common = dict(r=r, drift_factor=drift_factor, combos=combos, seismic_cases=seismic_cases, tie_bar=tie_bar,
                  waste=waste, project=project, signs=signs, criterio=criterio, redundante=redundante,
                  basements=basements)
    root = Path(out_dir) / f"mejoras_{pier}"

    def design(sub: str, **over) -> dict:
        d = design_pier(pier, str(root / sub), **{**common, "max_groups": max_groups, "mua_at": mua_at, **over})
        (root / sub).mkdir(parents=True, exist_ok=True)
        (root / sub / "resultado_design.json").write_text(json.dumps(d, indent=1, ensure_ascii=False), encoding="utf-8")
        return d

    _forces.cache_clear()
    base = _load_baseline(baseline_path, pier)
    base_file = baseline_path if base else str(root / improve.BASELINE / "resultado_design.json")
    base = base or design(improve.BASELINE)
    notes: list[str] = []
    other_mua = "critical_max" if mua_at == "base" else "base"
    plan = [(f"groups_{n}", f"{n} grupos de pisos", "groups", {"max_groups": n}, [], False)
            for n in IMPROVE_GROUPS if n > max_groups]
    if base.get("extended_grid"):
        notes.append("La base ya usó la grilla extendida: no se repite.")
    else:
        plan.append(("grid", "Grilla extendida", "grid",
                     {"grid": improve.union_grid({**LAYOUT_GRID, "web_spacings": _web_spacings(criterio)},
                                                 _extended_grid(criterio))},
                     ["Se amplía la grilla de armados (barras más gruesas y núcleos más largos)"], False))
    plan.append((f"mua_{other_mua}", f"Mua: {MUA_LABEL[other_mua]}", "mua", {"mua_at": other_mua},
                 [f"Criterio de Mua: {MUA_LABEL[mua_at]} → {MUA_LABEL[other_mua]}"], True))

    def entry(id_: str, label: str, kind: str, d: dict, changes: list[str], decision: bool, mua: str, file: str) -> dict:
        return {"id": id_, "mua_at": mua, "design_file": file, "label": label, "kind": kind, "changes": changes,
                "requires_engineer_decision": decision, "decision": "mua_criterion" if decision else None,
                "note": ("El criterio de Mua es decisión del ingeniero: PlacaIA muestra ambos y no elige."
                         if decision else None),
                **improve.summarise(d), "files": improve.files_of(d), "run_id": d.get("run_id"), "design": d}

    baseline = entry(improve.BASELINE, "Diseño actual", "baseline", base, [], False, mua_at, str(base_file))
    seen = {improve.signature(base)}
    alternatives = []
    for id_, label, kind, over, head, decision in plan:
        try:
            d = design(id_, **over)
        except ValueError as e:
            notes.append(f"{label}: no se pudo evaluar ({e}).")
            continue
        sig = improve.signature(d)
        if not decision and sig in seen:
            notes.append(f"{label}: el motor encontró el mismo armado que ya se tenía.")
            continue
        seen.add(sig)
        changes = head + improve.describe_groups(base, d) + (improve.describe_shear(base, d) if kind == "mua" else [])
        alternatives.append(entry(id_, label, kind, d, changes, decision, over.get("mua_at", mua_at),
                                  str(root / id_ / "resultado_design.json")))
    everything = [baseline, *alternatives]
    for e in everything:
        e["delta_steel_kg"] = round(e["steel_total_kg"] - baseline["steel_total_kg"], 3)
        e["delta_max_demand_capacity"] = round(e["max_demand_capacity"] - baseline["max_demand_capacity"], 6)
    ranking = improve.rank(everything)
    for e in everything:
        e["rank"] = ranking.index(e["id"]) + 1
    suggested = next((e["id"] for e in sorted(alternatives, key=lambda e: e["rank"])
                      if not e["requires_engineer_decision"] and improve.better_than(e, baseline)), None)
    return {"pier": pier, "criterio_id": criterio, "redundante": redundante, "mua_at": mua_at,
            "max_groups": max_groups, "baseline": baseline,
            "alternatives": alternatives, "ranking": ranking, "suggested": suggested, "notes": notes,
            "section_change": _section_change(base, pier, r, mua_at)}


def _labels_with_walls(model) -> set[str] | None:
    """Pier labels that have wall panels assigned (from "Pier Section Properties"); None if unreadable."""
    try:
        t = model.DatabaseTables.GetTableForDisplayArray("Pier Section Properties", [], "All")
        f = list(t[2] or ())
        if not f or "Pier" not in f:
            return None
        w, i = len(f), f.index("Pier")
        return {t[4][k * w + i] for k in range(t[3])}
    except Exception:  # noqa: BLE001 - classification below still reports each pier
        return None


def _classify_pier(model, pier: str, stories: list[str]) -> str | None:
    """None when the pier is an orthogonal wall the engine can design, else the reason it is skipped.
    Walls may start above the first story (podiums, transfer levels): the pier's own lowest story
    with wall panels is checked."""
    reason = None
    for story in stories:
        try:
            segs, angle, _ = _segments(model, pier, story)
        except ValueError as e:
            reason = reason or str(e)
            continue
        try:
            etabs_section.merge(etabs_section.to_local(segs, angle))
        except ValueError as e:
            return str(e)
        return None
    return reason or f"el pier {pier} no tiene muros"


def _write_takeoff_book(path: Path, project: str, rows: list[dict]) -> Path:
    """Building steel take-off workbook; it only lays out numbers the engine returned."""
    import openpyxl
    from openpyxl.styles import Font

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Metrado"
    ws.append([f"Metrado de acero en placas — {project}"])
    ws["A1"].font = Font(bold=True, size=13)
    ws.append(["Diseño propuesto por PlacaIA: SIN APROBAR hasta la firma del ingeniero"])
    ws.append([])
    head = ["Placa", "Pisos", "Longitudinal (kg)", "Horizontal (kg)", "Confinamiento (kg)", "Total (kg)",
            "Concreto (m³)", "kg/m³", "Cumple", "Memoria"]
    ws.append(head)
    for c in ws[4]:
        c.font = Font(bold=True)
    for r in rows:
        ws.append([r["pier"], r["title"], round(r["longitudinal_kg"], 1), round(r["horizontal_kg"], 1),
                   round(r["confinement_kg"], 1), round(r["total_kg"], 1), round(r["concrete_m3"], 2),
                   round(r["kg_per_m3"], 1), "Sí" if r["complete"] else "Revisar", r["memoria"]])
    ws.append([])
    total = sum(r["total_kg"] for r in rows)
    concrete = sum(r["concrete_m3"] for r in rows)
    ws.append(["TOTAL", "", "", "", "", round(total, 1), round(concrete, 2), round(total / concrete, 1) if concrete else None])
    for col, width in zip("ABCDEFGHIJ", (8, 30, 16, 16, 18, 12, 13, 9, 9, 40)):
        ws.column_dimensions[col].width = width
    path.parent.mkdir(parents=True, exist_ok=True)
    wb.save(path)
    return path


@mcp.tool()
@_shared_reads
def design_building(
    out_dir: str, r: float, drift_factor: float, combos: list[str], seismic_cases: list[str],
    piers: list[str] | None = None, max_groups: int = 2, tie_bar: str = '3/8"', waste: float = 0.0,
    project: str = "", signs: list[Sign] | None = None,
    mua_at: Literal["base", "critical_max"] = "base",
    criterio: Criterio = DEFAULT_CRITERIO, redundante: bool = False, basements: int = 0,
) -> dict:
    """Design every wall pier of the open ETABS model (or `piers`) with design_pier and write a
    building steel take-off workbook. Columns and non-orthogonal piers are skipped with the reason.
    r, drift_factor, combos and seismic_cases are the engineer's: always ask. Each pier keeps its
    own traced runs, DXF and SIN APROBAR report; nothing is approved here. criterio and redundante apply to
    every pier (a redundant wall needs its own call: pass piers=[...] with redundante=True). basements is the
    number of lowest building stories that are basements (see design_pier): the engineer's to state."""
    crit.check(criterio)
    if basements < 0:
        raise ValueError("el número de sótanos no puede ser negativo")
    model = etabs_live.connect()
    info = etabs_live.status(model)
    bottom_up = list(reversed(info["stories"]))  # GetNameList lists stories top-down
    names = piers or info["piers"]
    designed, skipped, rows = {}, {}, []
    with_walls = _labels_with_walls(model)
    empty = [p for p in names if with_walls is not None and p not in with_walls]  # labels defined, nothing assigned
    for pier in names:
        if pier in empty:
            continue
        reason = _classify_pier(model, pier, bottom_up) if bottom_up else "modelo sin pisos"
        if reason:
            skipped[pier] = reason
            continue
        try:
            res = design_pier(pier, str(Path(out_dir) / pier), r=r, drift_factor=drift_factor, combos=combos,
                              seismic_cases=seismic_cases, max_groups=max_groups, tie_bar=tie_bar, waste=waste,
                              project=project, signs=signs, mua_at=mua_at, criterio=criterio, redundante=redundante,
                              basements=basements)
        except (ValueError, RuntimeError) as e:
            skipped[pier] = str(e)
            continue
        (Path(out_dir) / pier).mkdir(parents=True, exist_ok=True)  # full result: `placaia improve --baseline` reads it
        (Path(out_dir) / pier / "resultado_design.json").write_text(
            json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8")
        designed[pier] = {"complete": res["complete"], "found": res["found"], "run_id": res["run_id"],
                          "hm_m": res.get("hm_m"), "delta_u_cm": res.get("delta_u_cm"),
                          "basements": res.get("basements", 0), "base_story": res.get("base_story"),
                          "seismic_case": res.get("seismic_case"), "stories": res.get("stories"),
                          "stories_m": res.get("stories_m"), "base_m": res.get("base_m"), "tie_bar": res.get("tie_bar"),
                          "steel_total_kg": res["steel_total_kg"], "criterio": res.get("criterio"),
                          "infeasible_stories": res.get("infeasible_stories") or [],
                          "groups": [_group_summary(g) for g in res["groups"]]}
        for g in res["groups"]:
            if g.get("found"):
                rows.append({"pier": pier, "title": g["title"], **g["steel"], "complete": _group_complete(g),
                             "memoria": Path(g["memoria"]).name})
    book = _write_takeoff_book(Path(out_dir) / "metrado_acero_placas.xlsx", project or info["model"], rows)
    merged = crit.merge_warnings(*((d.get("criterio") or {}).get("advertencias", []) for d in designed.values()))
    result = {"model": info["model"], "designed": designed, "skipped": skipped, "empty_labels": empty,
              "takeoff": str(book),
              "steel_total_kg": sum(r["total_kg"] for r in rows),
              "complete": all(d["complete"] for d in designed.values()) and bool(designed),
              "criterio": crit.block(criterio, ("forces", "interaction", "section", "shear", "web", "boundary", "confinement",
                            "CRIT-00-§4.areas", "CRIT-00-§4.espaciamientos", "CRIT-00-§5.recubrimiento",
                            "CRIT-00-§7.redondeo", "CRIT-02-§2", "CRIT-04-§2.eje2", "CRIT-03-§3.notacion"), merged, redundante)}
    return _with_context(result, _save_context(model, Path(out_dir), drift_factor))


def main() -> None:
    mcp.run()


if __name__ == "__main__":
    main()
