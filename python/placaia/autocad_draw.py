"""Draw approved wall details in the open AutoCAD (or, if it is closed, in one DXF).

This module only decides *whether* and *where* to draw; the detail itself is the engine's
(`dxf.build_section`). Rule 5 of the project: nothing is drawn without a signed engineer approval
(name + CIP) that names the exact section file, and every section is verified before AutoCAD is touched.
"""

from __future__ import annotations

import json
from pathlib import Path

import ezdxf
from ezdxf import bbox

from . import acad_live, approvals, csicol, dxf, etabs_section
from .model import Wall

GAP_CM = 150.0  # blank space between two details, in the detail's own units (cm)
DEFAULT_DXF = "detalles_placaia.dxf"


def _is_json(path: Path) -> bool:
    return path.suffix.lower() == ".json"


def _wall(path: Path) -> Wall:
    return etabs_section.load(path) if _is_json(path) else csicol.read_cdb(path)


def _name(path: Path) -> str:
    if _is_json(path):
        pier = json.loads(path.read_text(encoding="utf-8")).get("source", {}).get("pier")
        if pier:
            return str(pier)
    return path.stem


def _title(path: Path, name: str) -> str:
    return dxf.level_title(name, etabs_section.stories(path)) if _is_json(path) else f"PLACA {name}"


def groups_of(result: dict) -> list[dict]:
    """Groups of a `design` result (top-level `groups`) or of a `building` result (`designed`)."""
    if isinstance(result.get("groups"), list):
        return [g for g in result["groups"] if isinstance(g, dict)]
    return [g for pier in (result.get("designed") or {}).values() for g in pier.get("groups", [])]


def _from_result(result_path: Path) -> tuple[list[Path], list[dict]]:
    """Section files of the groups that have a layout, and the groups that cannot be drawn."""
    try:
        result = json.loads(result_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise ValueError(f"no se pudo leer el resultado {result_path}: {e}") from e
    sections, skipped = [], []
    for g in groups_of(result):
        if g.get("found") and g.get("section"):
            sections.append(Path(g["section"]))
        else:
            skipped.append({"section": None, "stories": g.get("stories", []),
                            "reason": g.get("reason") or "sin armado que cumpla"})
    return sections, skipped


def _unique(paths: list[Path]) -> list[Path]:
    seen, out = set(), []
    for p in paths:
        key = p.resolve()
        if key not in seen:
            seen.add(key)
            out.append(p)
    return out


DRAFT_STAMP = "BORRADOR - SIN APROBAR - NO VALIDO PARA CONSTRUCCION"


def _detail(path: Path, tie_bar: str | None, draft: bool = False) -> dict:
    from . import mcp_server as srv  # the same helpers the agent tool uses

    wall = _wall(path)
    name = _name(path)
    ties = srv._ties(tie_bar, None, wall) if tie_bar and wall.cores else None
    title = f"{DRAFT_STAMP} | {_title(path, name)}" if draft else _title(path, name)
    doc = dxf.build_section(wall, name, title=title, ties=ties)
    box = bbox.extents(doc.modelspace())
    return {"wall": wall, "name": name, "title": title, "ties": ties, "doc": doc,
            "min_x": box.extmin.x, "width": box.size.x}


def _slots(details: list[dict], start_cm: float = 0.0) -> list[float]:
    """x shift (cm) that puts each detail to the right of the previous one, GAP_CM apart."""
    shifts, cursor = [], start_cm
    for d in details:
        shifts.append(cursor - d["min_x"])
        cursor += d["width"] + GAP_CM
    return shifts


def _write_dxf(details: list[dict], target: Path) -> Path:
    doc = None
    for d, dx in zip(details, _slots(details)):
        doc = dxf.build_section(d["wall"], d["name"], title=d["title"], ties=d["ties"], offset=(dx, 0.0), doc=doc)
    target.parent.mkdir(parents=True, exist_ok=True)
    doc.saveas(target)
    return target


def _draw_autocad(acad, details: list[dict], scale: float, origin, dimstyle: str | None) -> dict:
    at = origin or acad_live.free_origin(acad, margin=500 * scale)
    ops: list[dict] = []
    for d, dx in zip(details, _slots(details)):
        ops += acad_live.plan(d["doc"], origin=(at[0] + scale * dx, at[1]), scale=scale)
    warning = None
    try:
        drawn = acad_live.draw(acad, ops, dimstyle=dimstyle)
    except Exception as e:
        if not dimstyle:
            raise
        # The style is checked before anything is drawn, so retrying without it leaves no half drawing.
        warning = f"el dibujo no tiene el estilo de cota «{dimstyle}»: se usó el estilo actual ({e})"
        dimstyle, drawn = None, acad_live.draw(acad, ops, dimstyle=None)
    return {"origin": at, "dimstyle": dimstyle, "warning": warning, "handles": drawn["handles"]}


def draw(
    sections: list[str | Path],
    approval: str | Path | None,
    *,
    draft: bool = False,
    all_from: str | Path | None = None,
    scale: float = 0.01,
    origin: tuple[float, float] | None = None,
    dimstyle: str | None = "ESCALA 1-25",
    tie_bar: str | None = '3/8"',
    dxf_out: str | Path | None = None,
) -> dict:
    """Draw every approved section side by side. Raises PermissionError, before touching AutoCAD or
    writing any file, if any section lacks a valid approval.

    draft=True (MVP one-click drawing) needs no approval and records none: every detail is titled
    BORRADOR - SIN APROBAR - NO VALIDO PARA CONSTRUCCION, so it can never pass for approved plans."""
    if draft and approval is not None:
        raise ValueError("un borrador no lleva aprobación: usa una u otra")
    if not draft and approval is None:
        raise PermissionError("dibujar planos requiere la aprobación firmada (nombre + CIP); o pide un borrador")
    paths = [Path(s) for s in sections]
    skipped: list[dict] = []
    if all_from:
        more, skipped = _from_result(Path(all_from))
        paths += more
    paths = _unique(paths)
    if not paths:
        raise ValueError("nada que dibujar: indica --section o --all-from con grupos que cumplan")

    for p in paths:
        if not p.exists():
            raise ValueError(f"no existe la sección {p}")
    if draft:
        checked = [{"id": None, "engineer": None, "cip": None} for _ in paths]
    else:
        signed = approvals.load_signed(approval)
        checked = [approvals.require_signed(signed, p) for p in paths]

    details = [_detail(p, tie_bar, draft) for p in paths]
    info = [{"section": str(p), "name": d["name"], "title": d["title"], "approval_id": c["id"]}
            for p, d, c in zip(paths, details, checked)]
    base = {"drawn": len(details), "details": info, "skipped": skipped, "draft": draft,
            "engineer": checked[0]["engineer"], "cip": checked[0]["cip"]}

    try:
        acad = acad_live.connect()
    except RuntimeError as e:
        target = Path(dxf_out) if dxf_out else paths[0].parent / DEFAULT_DXF
        _write_dxf(details, target)
        return {"mode": "dxf", "autocad_open": False, "drawing": None, "dxf": str(target), "reason": str(e),
                "warning": None, "dimstyle": None, **base}
    made = _draw_autocad(acad, details, scale, origin, dimstyle)
    return {"mode": "autocad", "autocad_open": True, "drawing": acad.FullName, "dxf": None, **made, **base}
