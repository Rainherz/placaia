"""Design report (memoria de cálculo) as an Excel workbook.

This module only formats what it receives: the dicts are the outputs of the MCP tools
(`read_wall`, `check_wall`, `design_shear`, `check_boundary_elements`) plus the run registry and
the engineer approval. It never computes a design number; every figure comes from placa-core.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Iterable

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.worksheet import Worksheet

SHEETS = ("Resumen", "Flexocompresión", "Corte", "Elementos de borde", "Artículos")

_BOLD = Font(bold=True)
_TITLE = Font(bold=True, size=14)
_HEADER_FILL = PatternFill("solid", fgColor="D9D9D9")
_RED = PatternFill("solid", fgColor="C00000")
_GREEN = PatternFill("solid", fgColor="2E7D32")
_AMBER = PatternFill("solid", fgColor="FFE699")
_WHITE_BOLD = Font(bold=True, color="FFFFFF", size=12)
_WRAP = Alignment(wrap_text=True, vertical="top")

UNVERIFIED_NOTE = (
    "ADVERTENCIA: los artículos marcados 'No' no han sido contrastados línea por línea con el "
    "texto oficial de la norma. Deben verificarse antes de emitir o firmar esta memoria."
)
ALL_VERIFIED_NOTE = "Todos los artículos listados fueron contrastados con el texto oficial."
UNAPPROVED_BANNER = (
    "SIN APROBAR: esta memoria es preliminar. No es válida para emitir planos, exportar ni "
    "modificar el modelo hasta que un ingeniero la apruebe (nombre y CIP)."
)

_END_LABELS = {"low": "Mínimo (low)", "high": "Máximo (high)"}


def _show(value: Any) -> Any:
    """Cell value: booleans as Sí/No, missing as a dash, everything else untouched."""
    if value is None:
        return "—"
    if isinstance(value, bool):
        return "Sí" if value else "No"
    return value


def _get(d: dict, *keys: str, default: Any = None) -> Any:
    for k in keys:
        if k in d and d[k] is not None:
            return d[k]
    return default


def _text(value: Any) -> str:
    return "—" if value is None or value == "" else str(value)


def _join(value: Any) -> str:
    if isinstance(value, (list, tuple)):
        return ", ".join(str(v) for v in value)
    return _text(value)


class _Sheet:
    """Row cursor over a worksheet: label/value lines, tables and notes."""

    def __init__(self, ws: Worksheet, widths: Iterable[float]):
        self.ws = ws
        self.row = 1
        for i, w in enumerate(widths, start=1):
            ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = w

    def title(self, text: str) -> None:
        self.ws.cell(row=self.row, column=1, value=text).font = _TITLE
        self.row += 1

    def note(self, text: str, *, span: int = 6, fill: PatternFill | None = None, font: Font | None = None,
             height: float = 32) -> None:
        cell = self.ws.cell(row=self.row, column=1, value=text)
        cell.alignment = _WRAP
        if fill is not None:
            cell.fill = fill
        if font is not None:
            cell.font = font
        self.ws.merge_cells(start_row=self.row, start_column=1, end_row=self.row, end_column=span)
        self.ws.row_dimensions[self.row].height = height
        self.row += 1

    def blank(self) -> None:
        self.row += 1

    def section(self, text: str) -> None:
        self.ws.cell(row=self.row, column=1, value=text).font = _BOLD
        self.row += 1

    def line(self, label: str, value: Any, number_format: str | None = None) -> None:
        self.ws.cell(row=self.row, column=1, value=label)
        cell = self.ws.cell(row=self.row, column=2, value=value)
        cell.alignment = Alignment(horizontal="left")
        if number_format and isinstance(value, (int, float)) and not isinstance(value, bool):
            cell.number_format = number_format
        self.row += 1

    def table(self, header: list[str], rows: list[list[Any]], formats: dict[int, str] | None = None) -> None:
        for c, h in enumerate(header, start=1):
            cell = self.ws.cell(row=self.row, column=c, value=h)
            cell.font = _BOLD
            cell.fill = _HEADER_FILL
            cell.alignment = Alignment(wrap_text=True, vertical="center")
        self.row += 1
        for values in rows:
            for c, v in enumerate(values, start=1):
                cell = self.ws.cell(row=self.row, column=c, value=v)
                fmt = (formats or {}).get(c)
                if fmt and isinstance(v, (int, float)) and not isinstance(v, bool):
                    cell.number_format = fmt
            self.row += 1


def _approval_is_valid(approval: dict | None) -> bool:
    if not approval:
        return False
    name = _get(approval, "engineer", "nombre", default="")
    cip = _get(approval, "cip", default="")
    return bool(str(name).strip()) and bool(str(cip).strip())


def _article_row(a: dict) -> list[Any]:
    return [
        _text(_get(a, "code", "id", "codigo")),
        _text(_get(a, "description", "descripcion")),
        "Sí" if _get(a, "verified", "verificado", default=False) is True else "No",
        _text(_get(a, "reference", "referencia")),
    ]


def _has_unverified(articles: list[dict]) -> bool:
    return not articles or any(_article_row(a)[2] == "No" for a in articles)


_KIND = {"pendiente": "Pendiente", "e060": "Menos estricto que E.060", "info": "Nota"}


def _criterion(s: _Sheet, blocks: list[dict]) -> None:
    """Design criterion the engine tools ran with, the criteria applied and every warning they raised."""
    if not blocks:
        return
    s.section("Criterio de diseño")
    s.line("Criterio", _text(blocks[0].get("etiqueta")))
    s.line("Placa redundante (fuerzas ×1.25)", "Sí" if any(b.get("redundante") for b in blocks) else "No")
    ids = {c["id"] for b in blocks for c in b.get("criterios", [])}
    if ids:
        s.line("Criterios aplicados", ", ".join(sorted(ids)))
        s.line("Verificados contra el texto oficial", "Ninguno: están pendientes de que el ingeniero los confirme")
    open_ = {c["id"] for b in blocks for c in b.get("pendientes", [])}
    if open_:
        s.line("Puntos que el criterio deja abiertos", ", ".join(sorted(open_)))
    seen: set[tuple] = set()
    rows = []
    for b in blocks:
        for w in b.get("advertencias", []):
            key = (w["criterio"], w["tipo"], w.get("articulo"), w["mensaje"])
            if key not in seen:
                seen.add(key)
                rows.append([_KIND.get(w["tipo"], w["tipo"]), w["criterio"], _text(w.get("articulo")), w["mensaje"]])
    if rows:
        s.table(["Tipo", "Criterio", "Artículo E.060", "Advertencia"], rows)
    s.blank()


def _summary(
    ws: Worksheet, project: dict, wall: dict, checks: dict, articles: list[dict], runs: list[dict],
    approval: dict | None, criterion_blocks: list[dict] | None = None,
) -> None:
    s = _Sheet(ws, (30, 40, 24, 18, 14, 22))
    s.title("Memoria de cálculo de placa de concreto armado")
    s.note(
        "Generada por PlacaIA. Los resultados provienen del motor de cálculo (placa-core); "
        "esta hoja solo los presenta.", height=30,
    )
    approved = _approval_is_valid(approval)
    if approved:
        s.note(
            f"APROBADO por {approval.get('engineer') or approval.get('nombre')} "
            f"(CIP {approval.get('cip')})", fill=_GREEN, font=_WHITE_BOLD, height=24,
        )
    else:
        s.note(UNAPPROVED_BANNER, fill=_RED, font=_WHITE_BOLD, height=44)
    if _has_unverified(articles):
        n = sum(1 for a in articles if _article_row(a)[2] == "No")
        detail = f"{n} de {len(articles)}" if articles else "ninguno registrado"
        s.note(
            f"Hay artículos sin verificar ({detail}). Contrástalos con el texto oficial antes de "
            "emitir esta memoria (hoja Artículos).", fill=_AMBER, height=32,
        )
    s.blank()

    s.section("Datos del proyecto")
    s.line("Proyecto", _text(_get(project, "name", "nombre")))
    s.line("Placa (pier)", _text(project.get("pier")))
    s.line("Grupo de pisos", _join(_get(project, "story_group", default=checks.get("stories"))))
    for key, label in (("client", "Cliente"), ("location", "Ubicación del proyecto"), ("date", "Fecha")):
        if project.get(key):
            s.line(label, project[key])
    s.blank()

    _criterion(s, criterion_blocks or [])

    s.section("Materiales y acero")
    s.line("f'c (kg/cm²)", _show(wall.get("fc_kg_cm2")))
    s.line("fy (kg/cm²)", _show(wall.get("fy_kg_cm2")))
    s.line("Área de acero (cm²)", _show(_get(wall, "steel_area_cm2", default=checks.get("steel_area_cm2"))))
    s.line("Área de concreto (cm²)", _show(wall.get("concrete_area_cm2")))
    s.line("ρ (cuantía)", _show(_get(wall, "rho", default=checks.get("rho"))), "0.0000")
    bars = wall.get("bars") or {}
    s.line("Barras", ", ".join(f"{d} x{n}" for d, n in bars.items()) or "—")
    s.blank()

    s.section("Resultado de flexocompresión")
    s.line("Veredicto flexocompresión", "CUMPLE" if checks.get("passes") else "NO CUMPLE")
    s.line("Demanda/capacidad máxima", _show(checks.get("max_demand_capacity")), "0.000")
    s.line("Combinaciones revisadas", _show(checks.get("combinations")))
    s.blank()

    s.section("Aprobación")
    if approved:
        s.line("Estado de aprobación", "APROBADO")
        s.line("Ingeniero responsable", approval.get("engineer") or approval.get("nombre"))
        s.line("CIP", approval.get("cip"))
        if approval.get("created_at"):
            s.line("Fecha de aprobación", approval["created_at"])
        if approval.get("id") is not None:
            s.line("Id de aprobación", approval["id"])
    else:
        s.line("Estado de aprobación", "SIN APROBAR")
        s.line("Ingeniero responsable", "—")
        s.line("CIP", "—")
    s.blank()

    s.section("Corridas del motor")
    if runs:
        s.table(
            ["Herramienta", "Corrida (run_id)", "Huella", "Versión del motor", "Norma", "Fecha"],
            [
                [_text(r.get("tool")), _text(r.get("run_id")), _text(r.get("fingerprint")),
                 _text(r.get("engine_version")), _text(r.get("norm")), _text(r.get("created_at"))]
                for r in runs
            ],
        )
    else:
        s.line("Sin corridas registradas", "—")


def _flexure(ws: Worksheet, checks: dict) -> None:
    s = _Sheet(ws, (14, 22, 14, 14, 16, 16))
    s.title("Flexocompresión (diagramas de interacción P-M)")
    s.line("Convención de signos", _text(checks.get("sign")))
    s.line("Pisos revisados", _join(checks.get("stories")))
    s.line("Combinaciones revisadas", _show(checks.get("combinations")))
    s.line("Demanda/capacidad máxima", _show(checks.get("max_demand_capacity")), "0.000")
    s.line("Veredicto", "CUMPLE" if checks.get("passes") else "NO CUMPLE")
    s.blank()
    failures = checks.get("failures") or []
    if not failures:
        s.note("Todas las combinaciones revisadas quedan dentro de los diagramas de interacción.", height=20)
        return
    s.section("Combinaciones fuera del diagrama")
    s.table(
        ["Piso", "Combinación", "Ubicación", "Pu (tonf)", "D/C eje fuerte", "D/C eje débil"],
        [
            [_show(f.get("story")), _show(f.get("combo")), _show(f.get("location")), _show(f.get("pu_t")),
             _show(f.get("dc_strong")), _show(f.get("dc_weak"))]
            for f in failures
        ],
        {4: "0.0", 5: "0.000", 6: "0.000"},
    )


def _shear(ws: Worksheet, shear: dict | None) -> None:
    s = _Sheet(ws, (40, 24, 16))
    s.title("Diseño por corte en el plano")
    if not shear:
        s.note("No se ejecutó el diseño por corte para esta placa.", span=3, height=20)
        return
    gov = shear.get("governing") or {}
    crit = shear.get("critical_height")
    s.section("Demanda")
    s.line("Combinación gobernante", " ".join(str(gov[k]) for k in ("story", "combo", "location") if gov.get(k)) or "—")
    s.line("Vua del análisis (tonf)", _show(gov.get("v2")), "0.00")
    s.line("Mua del análisis (tonf·m)", _show(gov.get("m3")), "0.00")
    s.line("Pu del análisis (tonf)", _show(gov.get("p")), "0.00")
    s.line("Mn (tonf·m)", _show(shear.get("mn")), "0.00")
    s.line("Factor de amplificación Mn/Mua", _show(shear.get("amplification")), "0.000")
    s.line("Amplificación aplicada en este piso", _show(shear.get("amplified")))
    s.line("Altura crítica (m)", "No calculada" if crit is None else crit, "0.00")
    s.blank()
    s.section("Resistencia")
    s.line("Vu amplificado (tonf)", _show(shear.get("vu")), "0.00")
    s.line("αc", _show(shear.get("alpha_c")), "0.000")
    s.line("Vc (tonf)", _show(shear.get("vc")), "0.00")
    s.line("Vs (tonf)", _show(shear.get("vs")), "0.00")
    s.line("Resistencia máxima respetada", _show(shear.get("within_max_strength")))
    s.blank()
    s.section("Refuerzo horizontal")
    s.line("ρh", _show(shear.get("rho_h")), "0.00000")
    s.line("Espaciamiento requerido (cm)", _show(shear.get("spacing_required")), "0.0")
    s.line("Espaciamiento máximo (cm)", _show(shear.get("spacing_max")), "0.0")
    s.line("Espaciamiento usado (cm)", _show(shear.get("spacing")), "0.0")
    s.line("ρh mínima del alma (con este Vu)", _show(shear.get("rho_h_min")), "0.00000")
    s.line("ρh colocada", _show(shear.get("rho_h_provided")), "0.00000")
    s.line("Umbral 0.27·√f'c·Acw (tonf)", _show(shear.get("vu_threshold")), "0.00")
    web = shear.get("web_check") or {}
    if web:
        s.blank()
        s.section("Refuerzo mínimo del alma (verificación)")
        req = web.get("requirement") or {}
        s.line("ρh mínima / ρv mínima", f"{_text(req.get('rho_h_min'))} / {_text(req.get('rho_v_min'))}")
        s.line("Espaciamiento máximo del alma (cm)", _show(req.get("spacing_max")), "0.0")
        for v in web.get("vertical") or []:
            s.line(f"Vertical, alma de {v.get('t')} cm: {_text(v.get('bar'))} @ {_text(v.get('spacing'))} cm — ρv",
                   _show(v.get("rho_provided")), "0.00000")
            s.line("  Cumple ρv y espaciamiento", _show(v.get("ok")))
        s.line("Cumple el refuerzo mínimo del alma", _show(web.get("ok")))


_DETAIL_LABELS = {"special": "Elemento de borde especial", "ordinary": "Estribos ordinarios (s ≤ 20 cm)",
                  "none": "Sin confinamiento adicional (solo barras horizontales del alma)"}


def _boundary(ws: Worksheet, boundary: dict | None, core_details: list[dict] | None = None) -> None:
    s = _Sheet(ws, (16, 14, 26, 14, 16, 16, 16, 18, 12, 16))
    s.title("Elementos de borde especiales")
    if not boundary:
        s.note("No se revisaron elementos de borde para esta placa.", span=6, height=20)
        return
    s.line("Piso", _text(boundary.get("story")))
    s.line("Ubicación", _text(boundary.get("location")))
    s.line("Convención de signos", _text(boundary.get("sign")))
    s.blank()
    s.table(
        ["Extremo", "c máx (cm)", "Combinación gobernante", "c límite (cm)", "Requiere por desplazamiento",
         "σ máx (kg/cm²)", "Requiere por esfuerzo", "Longitud del elemento (cm)", "ρ extremo",
         "ρ cumple mínimo", "Detalle del extremo", "ρ límite 2.8/fy", "s máx. estribos ordinarios (cm)"],
        [
            [_END_LABELS.get(e.get("end"), _text(e.get("end"))), _show(e.get("c_max")), _show(e.get("governing")),
             _show(e.get("c_limit")), _show(e.get("needs_by_displacement")), _show(e.get("stress_max")),
             _show(e.get("needs_by_stress")), _show(e.get("length")), _show(e.get("rho_end")),
             _show(e.get("rho_ok")), _DETAIL_LABELS.get(e.get("detail"), _text(e.get("detail"))),
             _show(e.get("rho_limit")), _show(e.get("tie_spacing_max"))]
            for e in boundary.get("ends") or []
        ],
        {2: "0.0", 4: "0.0", 6: "0.0", 8: "0.0", 9: "0.0000", 12: "0.0000"},
    )
    if core_details:
        s.blank()
        s.section("Detalle transversal por núcleo (todos los pisos del grupo, ambos signos)")
        s.table(
            ["Núcleo", "Extremo", "Detalle", "ρ extremo", "ρ límite 2.8/fy", "s máx. (cm)"],
            [[k, _text(d.get("end")), _DETAIL_LABELS.get(d.get("detail"), _text(d.get("detail"))),
              _show(d.get("rho_end")), _show(d.get("rho_limit")), _show(d.get("tie_spacing_max"))]
             for k, d in enumerate(core_details)],
            {4: "0.0000", 5: "0.0000"},
        )


def _articles(ws: Worksheet, articles: list[dict]) -> None:
    s = _Sheet(ws, (26, 60, 12, 60))
    s.title("Artículos de norma aplicados")
    unverified = _has_unverified(articles)
    s.note(UNVERIFIED_NOTE if unverified else ALL_VERIFIED_NOTE, span=4, fill=_AMBER if unverified else None,
           font=_BOLD, height=34)
    s.blank()
    if not articles:
        s.note("Sin artículos registrados para esta memoria.", span=4, height=20)
        return
    s.table(["Código", "Descripción", "Verificado", "Referencia"], [_article_row(a) for a in articles])


def write_memoria(
    out_path: str | Path,
    project: dict,
    wall: dict,
    checks: dict,
    shear: dict | None,
    boundary: dict | None,
    articles: list[dict],
    runs: list[dict],
    approval: dict | None,
    core_details: list[dict] | None = None,
) -> Path:
    """Write the memoria to `out_path` (.xlsx) and return the path. Nothing is computed here."""
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    wb = Workbook()
    sheets = {name: (wb.active if i == 0 else wb.create_sheet()) for i, name in enumerate(SHEETS)}
    for name, ws in sheets.items():
        ws.title = name
    blocks = [x["criterio"] for x in (checks, shear, boundary) if x and isinstance(x.get("criterio"), dict)]
    _summary(sheets["Resumen"], project, wall, checks, articles, runs, approval, blocks)
    _flexure(sheets["Flexocompresión"], checks)
    _shear(sheets["Corte"], shear)
    _boundary(sheets["Elementos de borde"], boundary, core_details)
    _articles(sheets["Artículos"], articles)
    wb.save(out)
    return out
