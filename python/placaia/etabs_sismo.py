"""Seismic response of the open ETABS model for the 3D view, read-only: story displacements at each diaphragm's
center of mass for the response-spectrum cases (and the SDX/SDY-like combinations), the first modal shapes with
their periods and the story drifts. Stored under `sismo` in `modelo_etabs.json`.

Only ETABS tables are translated here (units to metres and radians). The drift check against the code limit is the
engine's (placa-core, E.030-2018 arts. 31 and 32) through `core.drift_check`: nothing is computed in Python."""

from __future__ import annotations

import json
import re
from pathlib import Path

from . import core
from .etabs_live import UNITS, _check, _names, _num

FORMAT = "placaia-sismo/1"
DISPLACEMENTS = "Diaphragm Center Of Mass Displacements"
DRIFTS = "Story Drifts"
PERIODS = "Modal Periods And Frequencies"
CASE_MODAL, CASE_RESPONSE_SPECTRUM = 3, 4  # eLoadCaseType
MAX_MODES = 6
COMBO_NAME = re.compile(r"(?i)^SD[XY]")  # combinations that carry the dynamic seismic response, when they exist
DEFAULT_MATERIAL = "concreto_armado"


def read(model, to_m: float, story_names: list[str], *, drift_factor: float | None = None,
         material: str = DEFAULT_MATERIAL, max_modes: int = MAX_MODES, cases: list[str] | None = None) -> dict | None:
    """The `sismo` document, or None when the model has no analysis results. Whatever ETABS cannot give (a missing
    table, a case that was not run) becomes a warning in the document, never an error.
    `drift_factor` is the engineer's inelastic factor (0.75 R regular, higher for irregular); without it the
    drifts are kept as elastic values and no code check is made."""
    if not model.GetModelIsLocked():
        return None
    reader = _Reader(model, to_m, story_names)
    spectra, combos, modal = reader.discover(cases)
    doc: dict = {"format": FORMAT, "units": {"length": "m", "angle": "rad"}, "cases": [], "modes": [], "drifts": [],
                 "derivas": None, "warnings": reader.warnings}
    wanted = [(n, "spectrum") for n in spectra] + [(n, "combo") for n in combos]
    if wanted:
        rows = reader.table(DISPLACEMENTS, [n for n, k in wanted if k == "spectrum"], [n for n, k in wanted if k == "combo"])
        if rows is not None:
            doc["cases"] = reader.cases(rows, wanted)
        drifts = reader.table(DRIFTS, [n for n, k in wanted if k == "spectrum"], [n for n, k in wanted if k == "combo"])
        if drifts is not None:
            doc["drifts"] = reader.drifts(drifts, [n for n, _ in wanted])
    else:
        reader.warnings.append("el modelo no tiene casos de espectro de respuesta: no hay desplazamientos de sismo")
    if modal:
        doc["modes"] = reader.modes(modal, max_modes)
    if drift_factor is not None and doc["drifts"]:
        doc["derivas"] = _check_drifts(doc["drifts"], drift_factor, material, reader.warnings)
    elif doc["drifts"]:
        reader.warnings.append("sin factor de deriva inelástica: las derivas son elásticas y no se verifican")
    if not (doc["cases"] or doc["modes"] or doc["drifts"]):
        reader.warnings.append("ETABS no devolvió resultados de sismo")
    return doc


def factor_from(folder: str | Path) -> float | None:
    """The inelastic drift factor the engineer used in the designs of `folder` (resultado_design.json of any pier,
    or the parameters the last context kept), None when it was never saved."""
    base = Path(folder)
    for path in sorted(base.glob("*/resultado_design.json")) + sorted(base.glob("resultado_design.json")):
        try:
            value = json.loads(path.read_text(encoding="utf-8")).get("drift_factor")
        except (OSError, ValueError, AttributeError):
            continue
        if isinstance(value, (int, float)) and value > 0:
            return float(value)
    try:
        doc = json.loads((base / "modelo_etabs.json").read_text(encoding="utf-8"))
        value = (((doc.get("sismo") or {}).get("derivas") or {}).get("parametros") or {}).get("factor")
    except (OSError, ValueError, AttributeError):
        return None
    return float(value) if isinstance(value, (int, float)) and value > 0 else None


def _check_drifts(drifts: list[dict], factor: float, material: str, warnings: list[str]) -> dict | None:
    rows, articles, limit = [], [], None
    for d in drifts:
        try:
            res = core.drift_check(d["elastic"], factor, material)  # E.030 arts. 31 and 32: the engine decides
        except ValueError as e:
            warnings.append(f"no se pudo verificar la deriva: {e}")
            return None
        articles, limit = res["articles"], res["limit"]
        rows.append({"case": d["case"], "story": d["story"], "direction": d["direction"], "elastic": res["elastic"],
                     "inelastic": res["inelastic"], "limit": res["limit"], "ratio": res["ratio"], "ok": res["ok"]})
    return {"parametros": {"factor": factor, "material": material, "limite": limit}, "filas": rows, "articulos": articles}


class _Reader:
    def __init__(self, model, to_m: float, story_names: list[str]):
        self.m, self.k, self.stories = model, to_m, story_names
        self.warnings: list[str] = []

    # ---- which cases ----
    def discover(self, cases: list[str] | None) -> tuple[list[str], list[str], list[str]]:
        spectra, modal = [], []
        try:
            names = _names(self.m.LoadCases.GetNameList())
        except Exception as e:  # noqa: BLE001 - a COM error must not hide the rest
            self.warnings.append(f"no se pudieron leer los casos de carga: {e}")
            names = ()
        for name in names:
            try:
                kind = self.m.LoadCases.GetTypeOAPI(name)[0]
            except Exception:  # noqa: BLE001
                continue
            if kind == CASE_RESPONSE_SPECTRUM:
                spectra.append(name)
            elif kind == CASE_MODAL:
                modal.append(name)
        try:
            all_combos = list(_names(self.m.RespCombo.GetNameList()))
        except Exception:  # noqa: BLE001
            all_combos = []
        combos = [n for n in all_combos if COMBO_NAME.match(n) and n not in spectra]
        if cases:  # the engineer's own list replaces the default one
            known = set(spectra) | set(all_combos)
            missing = [n for n in cases if n not in known]
            if missing:
                self.warnings.append(f"casos de sismo inexistentes: {', '.join(missing)}")
            spectra = [n for n in cases if n in spectra]
            combos = [n for n in cases if n in all_combos and n not in spectra]
        return spectra, combos, modal

    # ---- tables ----
    def table(self, key: str, cases: list[str], combos: list[str]) -> list[dict] | None:
        """Rows of a database table as {FIELD (upper-case): text}, for the selected cases and combinations."""
        try:
            tables = self.m.DatabaseTables
            _check(tables.SetLoadCasesSelectedForDisplay(list(cases)), "seleccionar casos de carga")
            _check(tables.SetLoadCombinationsSelectedForDisplay(list(combos)), "seleccionar combinaciones")
            r = tables.GetTableForDisplayArray(key, [], "All")
            _check(r[-1], f"leer la tabla {key}")
        except Exception as e:  # noqa: BLE001 - a table ETABS does not have is a warning
            self.warnings.append(f"no se pudo leer la tabla «{key}»: {e}")
            return None
        fields, n, data = [str(f).upper() for f in r[2]], r[3], r[4]
        if not n:
            self.warnings.append(f"la tabla «{key}» no trae filas para los casos de sismo")
            return None
        width = len(fields)
        return [dict(zip(fields, data[i * width:(i + 1) * width])) for i in range(n)]

    def _pick(self, row: dict, *names: str):
        for n in names:
            if n in row:
                return row[n]
        return None

    def _len(self, row: dict, name: str) -> float:
        text = row.get(name)
        return 0.0 if text is None or str(text).strip() == "" else _num(text) * self.k

    def _rad(self, row: dict, name: str) -> float:
        text = row.get(name)
        return 0.0 if text is None or str(text).strip() == "" else _num(text)

    def _story_row(self, row: dict) -> dict:
        return {"story": str(row.get("STORY", "")), "diaphragm": str(row.get("DIAPHRAGM", "")),
                "ux": round(self._len(row, "UX"), 6), "uy": round(self._len(row, "UY"), 6),
                "rz": round(self._rad(row, "RZ"), 8), "x": round(self._len(row, "X"), 4), "y": round(self._len(row, "Y"), 4)}

    def _order(self, rows: list[dict]) -> list[dict]:
        """One row per story (the first diaphragm), bottom-up like the model."""
        first: dict[str, dict] = {}
        for r in rows:
            first.setdefault(r["story"], r)
        if len(first) < len({r["story"] for r in rows}) or len(rows) > len(first):
            msg = "algunos pisos tienen varios diafragmas: se usa el primero de cada piso"
            if msg not in self.warnings:
                self.warnings.append(msg)
        rank = {n: i for i, n in enumerate(self.stories)}
        return sorted(first.values(), key=lambda r: rank.get(r["story"], len(rank)))

    # ---- spectra and combinations ----
    def cases(self, rows: list[dict], wanted: list[tuple[str, str]]) -> list[dict]:
        out = []
        for name, kind in wanted:
            mine = [r for r in rows if str(self._pick(r, "OUTPUTCASE", "CASE") or "") == name
                    and str(r.get("STEPTYPE") or "") in ("", "Max")]
            if not mine:
                self.warnings.append(f"ETABS no devolvió desplazamientos de {name}")
                continue
            out.append({"id": name, "name": name, "kind": kind, "stories": self._order([self._story_row(r) for r in mine])})
        return out

    def drifts(self, rows: list[dict], names: list[str]) -> list[dict]:
        best: dict[tuple, float] = {}
        for r in rows:
            case = str(self._pick(r, "OUTPUTCASE", "CASE") or "")
            if case not in names or str(r.get("STEPTYPE") or "") not in ("", "Max"):
                continue
            direction = str(r.get("DIRECTION") or "").strip().upper()[:1]
            value = abs(_num(r["DRIFT"])) if str(r.get("DRIFT", "")).strip() else 0.0
            key = (case, str(r.get("STORY", "")), direction)
            best[key] = max(best.get(key, 0.0), value)
        rank = {n: i for i, n in enumerate(self.stories)}
        order = {n: i for i, n in enumerate(names)}
        keys = sorted(best, key=lambda k: (order[k[0]], rank.get(k[1], len(rank)), k[2]))
        return [{"case": c, "story": s, "direction": d, "elastic": best[(c, s, d)]} for c, s, d in keys]

    # ---- modes ----
    def modes(self, modal: list[str], max_modes: int) -> list[dict]:
        case = next((n for n in modal if n.lower() == "modal"), modal[0])
        periods = self._periods(case)
        rows = self.table(DISPLACEMENTS, [case], [])
        if rows is None:
            return []
        by_mode: dict[int, list[dict]] = {}
        for r in rows:
            if str(self._pick(r, "OUTPUTCASE", "CASE") or "") != case:
                continue
            raw = self._pick(r, "STEPNUMBER", "STEPNUM", "MODE")
            try:
                mode = int(_num(raw))
            except (TypeError, ValueError):
                continue
            by_mode.setdefault(mode, []).append(self._story_row(r))
        out = []
        for mode in sorted(by_mode)[:max_modes]:
            out.append({"id": f"mode:{mode}", "mode": mode, "case": case, "period": periods.get(mode),
                        "stories": self._order(by_mode[mode])})
        if not out:
            self.warnings.append(f"ETABS no devolvió formas modales de {case}")
        return out

    def _periods(self, case: str) -> dict[int, float]:
        rows = self.table(PERIODS, [case], [])
        out: dict[int, float] = {}
        for r in rows or ():
            if str(r.get("CASE", case)) != case:
                continue
            try:
                out[int(_num(r["MODE"]))] = round(_num(r["PERIOD"]), 5)
            except (KeyError, TypeError, ValueError):
                continue
        return out
