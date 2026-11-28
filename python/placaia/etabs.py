"""Reader for the ETABS "Pier Forces" table exported to Excel or CSV. No ETABS install needed."""

from __future__ import annotations

import csv
from collections.abc import Iterable, Sequence
from pathlib import Path

# Accepted header spellings across ETABS versions, mapped to our field names.
HEADERS = {
    "story": ("story",),
    "pier": ("pier", "pier label"),
    "combo": ("load case/combo", "output case", "combo", "load combo"),
    "location": ("location",),
    "p": ("p",),
    "v2": ("v2",),
    "v3": ("v3",),
    "t": ("t",),
    "m2": ("m2",),
    "m3": ("m3",),
}
NUMERIC = ("p", "v2", "v3", "t", "m2", "m3")


def read_pier_forces(path: str | Path, pier: str | None = None) -> list[dict]:
    """Return pier-force rows (tonf, tonf·m; ETABS sign: P < 0 in compression)."""
    path = Path(path)
    if path.suffix.lower() == ".json":  # a PlacaIA section file that carries its own forces
        import json

        data = json.loads(path.read_text(encoding="utf-8"))
        if not data.get("forces"):
            raise ValueError(f"{path.name} no trae fuerzas: vuelve a armarla con las combinaciones o pasa la tabla")
        return [dict(r) for r in data["forces"] if pier is None or r["pier"] == pier]
    if path.suffix.lower() == ".csv":
        with path.open(encoding="utf-8-sig", newline="") as f:
            rows = _parse(list(csv.reader(f)))
    else:
        rows = _from_workbook(path)
    return [r for r in rows if pier is None or r["pier"] == pier]


def _from_workbook(path: Path) -> list[dict]:
    import openpyxl

    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    try:
        for ws in wb.worksheets:
            rows = _parse(ws.iter_rows(values_only=True))
            if rows:
                return rows
    finally:
        wb.close()
    raise ValueError(f"no Pier Forces table found in {path.name}")


def _columns(row: Sequence) -> dict[str, int] | None:
    names = [str(v).strip().lower() if v is not None else "" for v in row]
    cols = {}
    for key, options in HEADERS.items():
        idx = next((i for i, n in enumerate(names) if n in options), None)
        if idx is None:
            return None
        cols[key] = idx
    return cols


def _parse(rows: Iterable[Sequence]) -> list[dict]:
    cols = None
    out = []
    for row in rows:
        if cols is None:
            cols = _columns(row)
            continue
        cell = lambda k: row[cols[k]] if cols[k] < len(row) else None  # noqa: E731
        story = cell("story")
        if story in (None, ""):
            continue
        try:
            nums = {k: float(cell(k)) for k in NUMERIC}
        except (TypeError, ValueError):
            continue  # units row or stray text
        out.append({
            "story": str(story).strip(),
            "pier": str(cell("pier")).strip(),
            "combo": str(cell("combo")).strip(),
            "location": str(cell("location")).strip(),
            **nums,
        })
    return out
