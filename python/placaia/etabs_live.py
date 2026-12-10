"""Live ETABS adapter (Windows, ETABS v22+ running). Read-only: it never edits the model.

It reads the analysed "Pier Forces" table from the open model and writes a CSV snapshot in the
same layout as the table the engineer exports by hand, so every engine tool, and the approval
fingerprint, work on a file. The engineer chooses which combinations to export; this adapter
never decides which ones govern.
"""

from __future__ import annotations

import csv
import hashlib
import math
import os
from pathlib import Path

TONF = 9806.65  # N
G_MM_S2 = 9806.65  # standard gravity, mm/s²
# ETABS eUnits -> (newtons per force unit, millimetres per length unit). Temperature is irrelevant.
UNITS = {
    1: (4.4482216152605, 25.4), 2: (4.4482216152605, 304.8), 3: (4448.2216152605, 25.4),
    4: (4448.2216152605, 304.8), 5: (1000.0, 1.0), 6: (1000.0, 1000.0), 7: (9.80665, 1.0),
    8: (9.80665, 1000.0), 9: (1.0, 1.0), 10: (1.0, 1000.0), 11: (TONF, 1.0), 12: (TONF, 1000.0),
    13: (1000.0, 10.0), 14: (9.80665, 10.0), 15: (1.0, 10.0), 16: (TONF, 10.0),
}
HEADER = ["Story", "Pier", "Output Case", "Location", "P", "V2", "V3", "T", "M2", "M3"]
TABLE = "Pier Forces"
USER_LOADS_TABLE = "Load Pattern Definitions - Auto Seismic - User Loads"
REACTIONS_TABLE = "Base Reactions"


class EtabsNotOpen(RuntimeError):
    """ETABS is not running (or does not expose its API): the desktop app shows this as a hint."""


def connect():
    """Attach to the running ETABS instance and return its SapModel."""
    import comtypes.client as cc

    try:
        return cc.GetActiveObject("CSI.ETABS.API.ETABSObject").SapModel
    except OSError as e:  # COMError derives from OSError on comtypes
        raise EtabsNotOpen("ETABS no está abierto (o no expone su API)") from e


def status(model) -> dict:
    """Open model, ETABS version, units and whether analysis results exist, plus `suggested`: read-only
    hints (combinations, seismic cases, walls) for the app to pre-fill. The engineer confirms them."""
    from . import etabs_suggest

    return {
        "model": model.GetModelFilename(True),
        "version": model.GetVersion()[0],
        "units": model.GetPresentUnits(),
        "analysed": bool(model.GetModelIsLocked()),
        "piers": list(_names(model.PierLabel.GetNameList())),
        "stories": list(_names(model.Story.GetNameList())),
        "combos": list(_names(model.RespCombo.GetNameList())),
        "suggested": etabs_suggest.suggest(model),
    }


def read_pier_forces(model, combos: list[str], piers: list[str] | None = None) -> list[dict]:
    """Rows in tonf and tonf·m with ETABS signs (P < 0 in compression), like the exported table."""
    if not combos:
        raise ValueError("elige al menos una combinación (las decide el ingeniero)")
    if not model.GetModelIsLocked():
        raise RuntimeError("el modelo no tiene resultados: ejecuta el análisis en ETABS")
    units = model.GetPresentUnits()
    if units not in UNITS:
        raise ValueError(f"unidades de ETABS desconocidas: {units}")
    n_per, mm_per = UNITS[units]
    to_t, to_tm = n_per / TONF, n_per * mm_per / (TONF * 1000.0)

    known = set(_names(model.RespCombo.GetNameList()))
    missing = [c for c in combos if c not in known]
    if missing:
        raise ValueError(f"combinaciones inexistentes en el modelo: {missing}")
    _check(model.DatabaseTables.SetLoadCasesSelectedForDisplay([]), "deseleccionar casos")
    _check(model.DatabaseTables.SetLoadCombinationsSelectedForDisplay(list(combos)), "seleccionar combinaciones")

    r = model.DatabaseTables.GetTableForDisplayArray(TABLE, [], "All")
    _check(r[-1], f"leer la tabla {TABLE}")
    fields, n, data = list(r[2]), r[3], r[4]
    col = {f: i for i, f in enumerate(fields)}
    for f in ("Story", "Pier", "OutputCase", "Location", "P", "V2", "V3", "T", "M2", "M3"):
        if f not in col:
            raise ValueError(f"la tabla {TABLE} no trae la columna {f}: {fields}")
    width = len(fields)
    wanted = set(piers) if piers else None
    out = []
    for i in range(n):
        row = data[i * width:(i + 1) * width]
        get = lambda f: row[col[f]]  # noqa: E731
        if wanted is not None and get("Pier") not in wanted:
            continue
        step = get("StepType") if "StepType" in col else ""
        combo = get("OutputCase") + (f" {step}" if step in ("Max", "Min") else "")
        out.append({
            "story": get("Story"), "pier": get("Pier"), "combo": combo, "location": get("Location"),
            **{k: _num(get(k.upper())) * to_t for k in ("p", "v2", "v3")},
            **{k: _num(get(k.upper())) * to_tm for k in ("t", "m2", "m3")},
        })
    return out


def case_name(label: str) -> str:
    """The ETABS load case or combination behind a pier-force combo label. `read_pier_forces` appends
    the envelope step (" Max" / " Min") to the output case, so "Comb1 Max" is the Max of "Comb1":
    only the latter exists as a case or combination for the results selection of the model."""
    for step in (" Max", " Min"):
        if label.endswith(step) and len(label) > len(step):
            return label[:-len(step)]
    return label


def probe(model, combos: list[str], piers: list[str] | None = None) -> dict:
    """One cheap, read-only look at the open model for live mode: file name and time, object
    counts, whether results exist and, per pier, a hash of its forces for the design combinations.
    Two probes with the same hashes mean the analysis did not change for that pier."""
    name = model.GetModelFilename(True) or ""
    analysed = bool(model.GetModelIsLocked())
    hashes: dict[str, str] = {}
    if analysed and combos:
        by_pier: dict[str, list] = {}
        for r in read_pier_forces(model, combos, piers):
            by_pier.setdefault(r["pier"], []).append(r)
        for pier, rows in by_pier.items():
            canon = sorted((r["story"], r["combo"], r["location"], repr(r["p"]), repr(r["v2"]), repr(r["v3"]),
                            repr(r["t"]), repr(r["m2"]), repr(r["m3"])) for r in rows)
            hashes[pier] = hashlib.sha256(repr(canon).encode("utf-8")).hexdigest()[:16]
    return {"model": name, "analysed": analysed, "mtime": _mtime(name), "counts": _counts(model),
            "pier_hashes": hashes}


def _mtime(path: str) -> float | None:
    try:
        return os.stat(path).st_mtime if path else None
    except OSError:
        return None


def _counts(model) -> dict:
    out = {}
    for key, api in (("areas", "AreaObj"), ("frames", "FrameObj"), ("points", "PointObj")):
        try:
            out[key] = int(getattr(model, api).Count())
        except Exception:  # an API without Count(): the fingerprint just loses this part
            out[key] = None
    return out


def rebase_to_basements(levels: dict[str, list[float]], hm_m: float, basement_stories) -> dict:
    """Story levels, hm and the two-story height measured from the wall base when the lowest stories of the
    building are basements (sótanos): the base is then the top of the last basement the pier reaches.

    `levels` is {story: [bottom, top]} (m, lowest first, above the pier's lowest point) and `basement_stories`
    the names of the building's basement stories. Basement stories of the pier keep their place with negative
    levels; the first story above them is `base_story`. Pure arithmetic: no ETABS."""
    order = list(levels)
    basement = [s for s in order if s in set(basement_stories)]
    if len(basement) >= len(order):
        raise ValueError("el pier no tiene pisos sobre los sótanos: revisa el número de sótanos")
    shift = levels[basement[-1]][1] if basement else 0.0
    out = {s: [round(b - shift, 6), round(t - shift, 6)] for s, (b, t) in levels.items()}
    above = order[len(basement):]
    return {
        "stories_m": out, "hm_m": hm_m - shift, "base_story": above[0], "basement_stories": basement,
        "base_level_m": shift,
        "two_stories_m": out[above[1]][1] if len(above) > 1 else out[above[0]][1],
    }


def relative_peak(top: dict[str, dict], base: dict[str, dict]) -> tuple[float, dict | None]:
    """Largest |u_top - u_base| (cm) over the top joints and the result steps, and where it occurs.

    `top` and `base` map a joint to {step: signed displacement along the pier length}. The base value of a
    step is the mean over the base-level joints; without base joints the displacement stays absolute."""
    ref: dict = {}
    for steps in base.values():
        for k, u in steps.items():
            ref.setdefault(k, []).append(u)
    ref = {k: sum(v) / len(v) for k, v in ref.items()}
    best, at = 0.0, None
    for q, steps in top.items():
        for k, u in steps.items():
            d = abs(u - ref.get(k, 0.0))
            if d > best:
                best, at = d, {"joint": q, "step": k[0]}
    return best, at


def wall_height_and_top_displacement(model, pier: str, output: str, basements: int = 0) -> dict:
    """Total pier height hm (m) and the largest elastic displacement (cm) of its top joints along
    the pier length (local 2) for one load case or combination. Read-only.

    The value is elastic, straight from the analysis: turning it into the design displacement
    (E.030 factor on R) is the engineer's decision, as is the choice of case.

    With `basements` (the number of lowest building stories that are basements) levels, hm and
    two_stories_m are measured from the top of the last basement, and the displacement is the one of the top
    relative to the joints of that level."""
    if basements < 0:
        raise ValueError("el número de sótanos no puede ser negativo")
    if not model.GetModelIsLocked():
        raise RuntimeError("el modelo no tiene resultados: ejecuta el análisis en ETABS")
    mm = UNITS[model.GetPresentUnits()][1]
    st = model.Story.GetStories_2()
    base, names, elev = st[0], list(st[2]), list(st[3])
    if basements >= len(names):
        raise ValueError(f"el modelo tiene {len(names)} pisos: no puede haber {basements} sótanos")
    pts: dict[str, float] = {}
    floors = set()
    for a in model.AreaObj.GetNameList()[1]:
        if model.AreaObj.GetPier(a)[0] != pier:
            continue
        floors.add(model.AreaObj.GetLabelFromName(a)[1])
        for q in model.AreaObj.GetPoints(a)[1]:
            pts[q] = model.PointObj.GetCoordCartesian(q)[2]
    if not pts:
        raise ValueError(f"el pier {pier} no tiene muros")
    z_top, z_bot = max(pts.values()), min(pts.values())
    top = sorted(q for q, z in pts.items() if abs(z - z_top) < 1e-6 * max(1.0, abs(z_top)) + 1e-3)

    setup = model.Results.Setup
    _check(setup.DeselectAllCasesAndCombosForOutput(), "limpiar la selección de resultados")
    if _ret(setup.SetCaseSelectedForOutput(output)) != 0 and _ret(setup.SetComboSelectedForOutput(output)) != 0:
        raise ValueError(f"{output!r} no es un caso ni una combinación del modelo")
    t = model.DatabaseTables.GetTableForDisplayArray("Pier Section Properties", [], "All")
    f, w, d = list(t[2]), len(t[2]), t[4]
    angle = next(_num(d[i * w + f.index("AxisAngle")]) for i in range(t[3]) if d[i * w + f.index("Pier")] == pier)
    c, s_ = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    top_story = max(floors, key=lambda n: elev[names.index(n)])
    # Story bottoms and tops above the wall base (m), lowest first.
    order = sorted(floors, key=lambda n: elev[names.index(n)])
    levels = {}
    for n in order:
        k = names.index(n)
        bottom = elev[k - 1] if k > 0 else base  # GetStories_2 lists stories bottom-up with their top elevation
        levels[n] = [round((bottom - z_bot) * mm / 1000, 6), round((elev[k] - z_bot) * mm / 1000, 6)]
    hm_m = (z_top - z_bot) * mm / 1000
    rebased = rebase_to_basements(levels, hm_m, names[:basements])
    shift_m = rebased["base_level_m"]

    def local2(q: str) -> dict:
        """Signed displacement (cm) of joint q along local 2, by result step."""
        r = model.Results.JointDispl(q, 0)
        _check(r[-1], f"leer el desplazamiento del nudo {q}")
        return {(r[4][k], r[5][k]): (r[6][k] * c + r[7][k] * s_) * mm / 10 for k in range(r[0])}

    z_base = z_bot + shift_m * 1000 / mm
    base_joints = sorted(q for q, z in pts.items() if shift_m and abs(z - z_base) < 1e-6 * max(1.0, abs(z_base)) + 1e-3)
    best, at = relative_peak({q: local2(q) for q in top}, {q: local2(q) for q in base_joints})
    return {
        "pier": pier, "output": output, "axis_angle": angle,
        "hm_m": rebased["hm_m"], "base_m": z_bot * mm / 1000 + shift_m, "top_story": top_story,
        "top_elastic_displacement_cm": best, "at": at, "model_base_m": base * mm / 1000,
        "stories_m": rebased["stories_m"], "two_stories_m": rebased["two_stories_m"],
        "base_story": rebased["base_story"], "basement_stories": rebased["basement_stories"],
        "relative_to_base_level": bool(base_joints),
        "note": "desplazamiento elástico del análisis; el factor de la E.030 para δu lo fija el ingeniero",
    }


def read_auto_seismic_loads(model, patterns: list[str]) -> dict[str, dict]:
    """Lateral load applied by each auto-seismic pattern defined as User Loads: {pattern: {"fx", "fy"}}
    in kN (sum over the story rows). Patterns that are not User Loads (or a model without that
    table) are left out: their load can only be seen through the base reactions. Read-only."""
    r = model.DatabaseTables.GetTableForDisplayArray(USER_LOADS_TABLE, [], "All")
    if r[-1] != 0 or not r[3]:
        return {}
    fields, n, data = list(r[2]), r[3], r[4]
    col = {f.upper(): i for i, f in enumerate(fields)}  # ETABS writes Fx in one table, FX in another
    for f in ("NAME", "FX", "FY"):
        if f not in col:
            raise ValueError(f"la tabla {USER_LOADS_TABLE} no trae la columna {f}: {fields}")
    kn = _kn_per_force_unit(model)
    width, wanted = len(fields), set(patterns)
    out: dict[str, dict] = {}
    for i in range(n):
        row = data[i * width:(i + 1) * width]
        name = row[col["NAME"]]
        if name in wanted:
            acc = out.setdefault(name, {"fx": 0.0, "fy": 0.0})
            acc["fx"] += _num0(row[col["FX"]]) * kn
            acc["fy"] += _num0(row[col["FY"]]) * kn
    return out


def read_base_reactions(model, cases: list[str], dynamic: list[str] = ()) -> dict[str, dict]:
    """Base reactions {case: {"fx", "fy"}} in kN with ETABS signs, for load cases. For the cases
    listed in `dynamic` (response spectrum) the StepType Max row is used. Read-only."""
    if not model.GetModelIsLocked():
        raise RuntimeError("el modelo no tiene resultados: ejecuta el análisis en ETABS")
    kn = _kn_per_force_unit(model)
    known = set(_names(model.LoadCases.GetNameList()))
    missing = [c for c in cases if c not in known]
    if missing:
        raise ValueError(f"casos de carga inexistentes en el modelo: {missing}")
    tables = model.DatabaseTables
    _check(tables.SetLoadCombinationsSelectedForDisplay([]), "deseleccionar combinaciones")
    _check(tables.SetLoadCasesSelectedForDisplay(list(cases)), "seleccionar casos de carga")
    r = tables.GetTableForDisplayArray(REACTIONS_TABLE, [], "All")
    _check(r[-1], f"leer la tabla {REACTIONS_TABLE}")
    fields, n, data = list(r[2]), r[3], r[4]
    col = {f.upper(): i for i, f in enumerate(fields)}  # ETABS writes Fx in one table, FX in another
    for f in ("OUTPUTCASE", "FX", "FY"):
        if f not in col:
            raise ValueError(f"la tabla {REACTIONS_TABLE} no trae la columna {f}: {fields}")
    width = len(fields)
    rows = [data[i * width:(i + 1) * width] for i in range(n)]
    out: dict[str, dict] = {}
    for case in cases:
        mine = [row for row in rows if row[col["OUTPUTCASE"]] == case]
        if case in dynamic and "STEPTYPE" in col:
            mine = [row for row in mine if row[col["STEPTYPE"]] == "Max"] or mine
        if not mine:
            raise ValueError(f"ETABS no devolvió reacciones en la base para {case}")
        values = {k: [_num0(row[col[k.upper()]]) * kn for row in mine] for k in ("fx", "fy")}
        # A static case has one row; several Max rows (modal combinations) keep the largest magnitude.
        out[case] = {k: max(v, key=abs) if case in dynamic else v[0] for k, v in values.items()}
    return out


def _kn_per_force_unit(model) -> float:
    units = model.GetPresentUnits()
    if units not in UNITS:
        raise ValueError(f"unidades de ETABS desconocidas: {units}")
    return UNITS[units][0] / 1000.0


def _num0(text) -> float:
    """Like `_num`, with an empty cell read as zero."""
    return 0.0 if str(text).strip() == "" else _num(text)


def _ret(r) -> int:
    return r[-1] if isinstance(r, (list, tuple)) else r


def write_csv(rows: list[dict], out: str | Path) -> Path:
    """Write rows in the exported-table layout that `etabs.read_pier_forces` reads back."""
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(HEADER)
        for r in rows:
            w.writerow([r["story"], r["pier"], r["combo"], r["location"],
                        *(repr(r[k]) for k in ("p", "v2", "v3", "t", "m2", "m3"))])
    return out


def _num(text: str) -> float:
    """Table cells use the Windows locale: '-50390,2', '1.234,5' or '1,234.5'."""
    s = str(text).strip().replace(" ", "").replace(" ", "")
    if "," in s and "." in s:
        s = s.replace(".", "").replace(",", ".") if s.rfind(",") > s.rfind(".") else s.replace(",", "")
    return float(s.replace(",", "."))


def _names(ret) -> tuple:
    return tuple(ret[1] or ()) if ret[0] else ()


def _check(ret, what: str) -> None:
    if isinstance(ret, (list, tuple)):  # comtypes returns [by-ref outputs..., return code]
        ret = ret[-1]
    if ret != 0:
        raise RuntimeError(f"ETABS falló al {what} (código {ret})")
