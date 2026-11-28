"""Build a new ETABS model from a structural proposal (`placaia-proposal/1`, see
docs/propuesta-estructural.md). The adapter only translates geometry, sections and the loads the
proposal states; it takes no design decision. Seismic parameters, the mass source and the load
combinations are the engineer's input: without them the model is created without them.

Units in the model: kN, m, °C (ETABS eUnits 6).
"""

from __future__ import annotations

import json
import locale
import re
from collections import Counter
from collections.abc import Callable, Iterable
from pathlib import Path

KN_M_C = 6
# ETABS enums used here
MAT_CONCRETE, MAT_REBAR = 2, 6
WALL_SPECIFIED, SHELL_THIN, SLAB_SLAB = 1, 1, 0
PAT_SUPERDEAD, PAT_LIVE, PAT_ROOFLIVE = 2, 3, 11
DIR_GRAVITY = 6


def load(path: str | Path) -> dict:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if data.get("format") != "placaia-proposal/1":
        raise ValueError(f"{Path(path).name} no es una propuesta estructural de PlacaIA")
    return data


def _ok(ret, what: str):
    code = ret[-1] if isinstance(ret, (list, tuple)) else ret
    if code != 0:
        raise RuntimeError(f"ETABS falló al {what} (código {code})")
    return ret


def _sec_name(prefix: str, *dims: float) -> str:
    return prefix + "x".join(f"{round(d * 100):d}" for d in dims)


def build(model, proposal: dict) -> dict:
    """Create the model in the open ETABS instance (replaces the current model). Returns counts."""
    stories = proposal["stories"]
    heights = [s["z_top_m"] - s["z_bottom_m"] for s in stories]
    n = len(stories)
    _ok(model.InitializeNewModel(KN_M_C), "iniciar un modelo nuevo")
    _ok(model.File.NewGridOnly(n, heights[-1], heights[0], 2, 2, 1.0, 1.0), "crear la grilla")
    _ok(model.Story.SetStories_2(stories[0]["z_bottom_m"], n, [s["name"] for s in stories], heights,
                                 [i == n - 1 for i in range(n)], ["None"] * n, [False] * n, [0.0] * n, [0] * n),
        "definir los pisos")

    c, s = proposal["materials"]["concrete"], proposal["materials"]["steel"]
    _ok(model.PropMaterial.SetMaterial("CONC", MAT_CONCRETE), "crear el concreto")
    _ok(model.PropMaterial.SetOConcrete_1("CONC", c["fc_MPa"] * 1000, False, 1.0, 2, 4, 0.002219, 0.005, -0.1, 0.0, 0.0),
        "definir f'c")
    _ok(model.PropMaterial.SetMPIsotropic("CONC", c["E_MPa"] * 1000, c.get("poisson", 0.2), 9.9e-6), "definir E")
    _ok(model.PropMaterial.SetWeightAndMass("CONC", 1, c["gamma_kN_m3"]), "definir el peso específico")
    _ok(model.PropMaterial.SetMaterial("REBAR", MAT_REBAR), "crear el acero")
    fy = s["fy_MPa"] * 1000
    _ok(model.PropMaterial.SetORebar_1("REBAR", fy, 1.25 * fy, fy, 1.25 * fy, 2, 1, 0.01, 0.09, -0.1, False),
        "definir fy")

    for name, kind in (("CM", PAT_SUPERDEAD), ("CV", PAT_LIVE), ("CVT", PAT_ROOFLIVE)):
        _ok(model.LoadPatterns.Add(name, kind, 0.0, True), f"crear el patrón {name}")

    created = {"walls": 0, "columns": 0, "beams": 0, "slabs": 0, "openings": 0}
    z = {st["name"]: (st["z_bottom_m"], st["z_top_m"]) for st in stories}

    for w in proposal.get("walls", []):  # one vertical panel per story, labelled with its pier
        prop = _sec_name("PL", w["t_m"])
        _ok(model.PropArea.SetWall(prop, WALL_SPECIFIED, SHELL_THIN, "CONC", w["t_m"]), "crear la sección de muro")
        model.PierLabel.SetPier(w["pier"])
        for st in w["stories"]:
            zb, zt = z[st]
            r = _ok(model.AreaObj.AddByCoord(4, [w["x1_m"], w["x2_m"], w["x2_m"], w["x1_m"]],
                                             [w["y1_m"], w["y2_m"], w["y2_m"], w["y1_m"]],
                                             [zb, zb, zt, zt], "", prop), f"dibujar el muro {w['id']}")
            _ok(model.AreaObj.SetPier(r[-2], w["pier"]), "asignar el pier")
            created["walls"] += 1

    for col in proposal.get("columns", []):
        prop = _sec_name("C", col["b_m"], col["h_m"])
        _ok(model.PropFrame.SetRectangle(prop, "CONC", col["h_m"], col["b_m"]), "crear la sección de columna")
        for st in col["stories"]:
            zb, zt = z[st]
            _ok(model.FrameObj.AddByCoord(col["x_m"], col["y_m"], zb, col["x_m"], col["y_m"], zt, "", prop),
                f"dibujar la columna {col['id']}")
            created["columns"] += 1

    for b in proposal.get("beams", []):
        prop = _sec_name("V", b["b_m"], b["h_m"])
        _ok(model.PropFrame.SetRectangle(prop, "CONC", b["h_m"], b["b_m"]), "crear la sección de viga")
        for st in b["stories"]:
            zt = z[st][1]
            _ok(model.FrameObj.AddByCoord(b["x1_m"], b["y1_m"], zt, b["x2_m"], b["y2_m"], zt, "", prop),
                f"dibujar la viga {b['id']}")
            created["beams"] += 1

    # Slabs over the footprint at every floor, stair/elevator openings, one rigid diaphragm.
    slab = proposal["slabs"]
    sprop = _sec_name("LOSA", slab["t_m"])
    _ok(model.PropArea.SetSlab(sprop, SLAB_SLAB, SHELL_THIN, "CONC", slab["t_m"]), "crear la losa")
    if "D1" not in (model.Diaphragm.GetNameList()[1] or ()):  # new models usually bring a rigid D1
        _ok(model.Diaphragm.SetDiaphragm("D1", False), "crear el diafragma")
    xs = [g["x_m"] for g in proposal["grids"]["x"]]
    ys = [g["y_m"] for g in proposal["grids"]["y"]]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    loads = proposal["loads"]
    dead = sum(loads["dead_kN_m2"].values())
    for i, st in enumerate(stories):
        zt, roof = st["z_top_m"], i == n - 1
        r = _ok(model.AreaObj.AddByCoord(4, [x0, x1, x1, x0], [y0, y0, y1, y1], [zt] * 4, "", sprop),
                f"dibujar la losa de {st['name']}")
        _ok(model.AreaObj.SetDiaphragm(r[-2], "D1"), "asignar el diafragma")
        _ok(model.AreaObj.SetLoadUniform(r[-2], "CM", dead, DIR_GRAVITY, True, "Global"), "cargar CM")
        live = loads["live_kN_m2"]["cubierta" if roof else "tipico"]
        _ok(model.AreaObj.SetLoadUniform(r[-2], "CVT" if roof else "CV", live, DIR_GRAVITY, True, "Global"), "cargar CV")
        created["slabs"] += 1
        for op in proposal.get("openings", []):
            o = _ok(model.AreaObj.AddByCoord(4, [op["x0_m"], op["x1_m"], op["x1_m"], op["x0_m"]],
                                             [op["y0_m"], op["y0_m"], op["y1_m"], op["y1_m"]], [zt] * 4, "", sprop),
                    f"dibujar el vano {op['id']}")
            _ok(model.AreaObj.SetOpening(o[-2], True), "marcar el vano")
            created["openings"] += 1

    zbase, base = stories[0]["z_bottom_m"], 0
    for p in model.PointObj.GetNameList()[1] or ():  # fixed base at the lowest level
        if abs(model.PointObj.GetCoordCartesian(p)[2] - zbase) < 1e-6:
            _ok(model.PointObj.SetRestraint(p, [True] * 6), "empotrar la base")
            base += 1
    created["base_joints"] = base
    return created


def add_seismic(model, spectrum: list[tuple[float, float]], case_x: str = "SDX", case_y: str = "SDY",
                scale: float = 1.0, eccentricity: float = 0.05) -> None:
    """Response-spectrum cases in X and Y from an engine-computed spectrum (T s, Sa m/s²)."""
    _set_user_function(model, "E030", [p[0] for p in spectrum], [p[1] for p in spectrum])
    for name, direction in ((case_x, "U1"), (case_y, "U2")):
        _ok(model.LoadCases.ResponseSpectrum.SetCase(name), f"crear el caso {name}")
        _ok(model.LoadCases.ResponseSpectrum.SetLoads(name, 1, [direction], ["E030"], [scale], ["Global"], [0.0]),
            f"cargar el espectro en {name}")
        _ok(model.LoadCases.ResponseSpectrum.SetEccentricity(name, eccentricity), f"excentricidad de {name}")


_NUMBER = re.compile(r"^-?(\d+)([.,])(\d+)$")


def _windows_decimal() -> str | None:
    """The decimal separator of the Windows regional settings (HKCU, Control Panel, International, sDecimal),
    which is what ETABS uses to read the cells of its editable tables; None off Windows."""
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Control Panel\International") as key:
            return winreg.QueryValueEx(key, "sDecimal")[0]
    except (ImportError, OSError):
        return None


def decimal_separator(samples: Iterable = (), windows: Callable[[], str | None] | None = None) -> str:
    """Decimal separator ETABS expects in the cells of its editable tables ("," or ".").

    First choice: read it back from a number already in the table (what ETABS itself wrote, e.g.
    "0,05" or "0.05"); a value like "1,000" is skipped because it may be a thousands group. Then
    the Windows regional setting, then Python's locale, then ".". A fixed comma made an
    English-locale ETABS read "0,02" as 2 (or reject it)."""
    votes: Counter[str] = Counter()
    for value in samples:
        m = _NUMBER.match(str(value).strip()) if value not in (None, "") else None
        if m and not (len(m.group(3)) == 3 and m.group(1).lstrip("-") != "0"):
            votes[m.group(2)] += 1
    if votes:
        return votes.most_common(1)[0][0]
    for sep in ((windows or _windows_decimal)(), locale.localeconv().get("decimal_point")):
        if sep in (",", "."):
            return sep
    return "."


def _set_user_function(model, name: str, t: list[float], sa: list[float]) -> None:
    """User-defined spectrum through the editable tables, numbers in the decimal separator ETABS
    reads (see `decimal_separator`). The table holds every user-defined function: the other
    functions' rows are kept as they are (applying the table replaces all of them), only `name`
    is replaced."""
    dt = model.DatabaseTables
    key = "Functions - Response Spectrum - User Defined"
    g = dt.GetTableForEditingArray(key, "All")
    fields = list(g[1])
    w = len(fields)
    rows, current = [], None
    existing = list(g[3] or ())
    for i in range(g[2] or 0):  # keep the other functions (rows of one function: name on the first only)
        row = existing[i * w:(i + 1) * w]
        current = row[fields.index("Name")] or current
        if current != name:
            rows += row
    sep = decimal_separator(existing)
    loc = lambda v: f"{v:.10f}".replace(".", sep)  # noqa: E731
    for i, (ti, si) in enumerate(zip(t, sa)):
        row = {"Name": name, "Period": loc(ti), "Value": loc(si), "DampRatio": loc(0.05) if i == 0 else "", "GUID": ""}
        rows += [row.get(f, "") for f in fields]
    _ok(dt.SetTableForEditingArray(key, g[0], fields, len(rows) // w, rows), "cargar el espectro")
    a = dt.ApplyEditedTables(True)
    if a[0] or a[1]:
        raise RuntimeError(f"ETABS rechazó el espectro: {a[4]}")


def add_mass_source(model, live_fraction: float, dead=("Dead", "CM"), live=("CV",)) -> None:
    """Mass from the elements' self weight plus CM and the fraction of live load the engineer
    sets, written through the editable table (the API call with arrays is unreliable)."""
    dt = model.DatabaseTables
    key = "Mass Source Definition"
    g = dt.GetTableForEditingArray(key, "All")
    fields = list(g[1])
    sep = decimal_separator(g[3] or ())
    loc = lambda v: f"{v:.6f}".replace(".", sep)  # noqa: E731
    pats = [(p, 1.0) for p in dead if p != "Dead"] + [(p, live_fraction) for p in live]
    rows = []
    for i, (pat, mult) in enumerate(pats):
        head = {"Name": "MsSrc1", "IsDefault": "Yes", "IncLateral": "Yes", "IncVertical": "No", "LumpMass": "Yes",
                "SourceSelf": "Yes", "SourceAdded": "No", "SourceLoads": "Yes", "MoveMass": "No"} if i == 0 else {"Name": "MsSrc1"}
        row = {**head, "LoadPattern": pat, "Multiplier": loc(mult), "GUID": ""}
        rows += [row.get(f, "") for f in fields]
    _ok(dt.SetTableForEditingArray(key, g[0], fields, len(rows) // len(fields), rows), "definir la masa")
    a = dt.ApplyEditedTables(True)
    if a[0] or a[1]:
        raise RuntimeError(f"ETABS rechazó la fuente de masa: {a[4]}")


def add_combinations(model, combos: dict[str, dict[str, float]]) -> None:
    """Linear-add combinations given by the engineer, e.g. {'Comb1': {'Dead': 1.4, 'CM': 1.4, 'CV': 1.7}}."""
    for name, terms in combos.items():
        _ok(model.RespCombo.Add(name, 0), f"crear la combinación {name}")
        for case, factor in terms.items():
            _ok(model.RespCombo.SetCaseList(name, 1 if case in combos else 0, case, factor), f"armar {name}")
