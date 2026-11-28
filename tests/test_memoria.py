"""Design report (memoria de cálculo): formats engine results into an Excel workbook, computes nothing."""

from pathlib import Path

import pytest
from openpyxl import load_workbook

from placaia import memoria

SOURCE = Path(__file__).resolve().parents[1] / "fixtures" / "p1a" / "source"

PROJECT = {"name": "Edificio Demo", "pier": "P1a", "story_group": ["N1", "N2", "N3"], "engineer_note": "x"}
WALL = {
    "bars": {'1"': 40, '3/4"': 33, '1/2"': 42},
    "steel_area_cm2": 351.9,
    "concrete_area_cm2": 20175.6,
    "rho": 0.01744186046511628,
    "fc_kg_cm2": 350.0,
    "fy_kg_cm2": 4200.0,
    "available_diameters": ['3/8"', '1/2"'],
}
CHECKS = {
    "passes": False,
    "combinations": 90,
    "max_demand_capacity": 1.59101260349826,
    "failures": [
        {"story": "N1", "combo": "Comb2 Max", "location": "Bottom", "pu_t": -204.4, "dc_strong": 1.258, "dc_weak": 0.013},
        {"story": "N1", "combo": "Comb4 Max", "location": "Bottom", "pu_t": -390.7, "dc_strong": 1.591, "dc_weak": 0.011},
    ],
    "steel_area_cm2": 351.9,
    "rho": 0.01744186046511628,
    "sign": "as_exported",
    "stories": ["N1", "N2", "N3"],
}
SHEAR = {
    "amplification": 1.456169488519576,
    "vu": 344.95053396591385,
    "alpha_c": 0.53,
    "vc": 176.98974853787436,
    "vs": 228.83440906908314,
    "rho_h": 0.0030523463928115663,
    "spacing_required": 15.507195855885092,
    "spacing_max": 40.0,
    "spacing": 15.0,
    "within_max_strength": True,
    "critical_height": None,
    "amplified": True,
    "mn": 2805.4706982767,
    "governing": {"story": "N1", "combo": "Comb2 Max", "location": "Top", "v2": 236.889, "m3": 1926.61, "p": 128.396},
}
BOUNDARY = {
    "story": "N1",
    "location": "Bottom",
    "sign": "as_exported",
    "ends": [
        {
            "end": "low", "c_max": 206.69909803617549, "governing": "N1 Comb3 Min Bottom", "c_limit": 198.33333333333334,
            "needs_by_displacement": True, "stress_max": 173.65857624244018, "needs_by_stress": True,
            "length": 147.19909803617549, "rho_end": 0.027577964519141008, "rho_ok": True,
        },
        {
            "end": "high", "c_max": 85.14997075149543, "governing": "N1 Comb1 Bottom", "c_limit": 198.33333333333334,
            "needs_by_displacement": False, "stress_max": 109.84285822552906, "needs_by_stress": True,
            "length": 42.574985375747715, "rho_end": 0.0514285714285714, "rho_ok": False,
        },
    ],
}
ARTICLES = [
    {"code": "E060_2009.21.9.7", "description": "Elementos de borde especiales", "verified": False,
     "reference": "E.060-2009, art. 21.9.7 (por contrastar con el texto oficial)"},
    {"code": "E060_2009.9.3.2", "description": "Factor phi", "verified": False,
     "reference": "E.060-2009, art. 9.3.2 (por contrastar con el texto oficial)"},
]
RUNS = [
    {"tool": "check_wall", "run_id": "11111111-aaaa-4bbb-8ccc-222222222222", "fingerprint": "00ff00ff00ff00ff",
     "engine_version": "0.1.0", "norm": "E060_2009", "created_at": "2026-01-02T03:04:05Z"},
    {"tool": "design_shear", "run_id": "33333333-aaaa-4bbb-8ccc-444444444444", "fingerprint": "1234567890abcdef"},
]
APPROVAL = {"id": 7, "engineer": "Ana Torres", "cip": "123456", "created_at": "2026-01-03T10:00:00Z"}


def build(tmp_path, **over):
    args = dict(
        project=PROJECT, wall=WALL, checks=CHECKS, shear=SHEAR, boundary=BOUNDARY,
        articles=ARTICLES, runs=RUNS, approval=APPROVAL,
    )
    args.update(over)
    out = memoria.write_memoria(tmp_path / "out" / "memoria.xlsx", **args)
    return out, load_workbook(out)


def texts(ws):
    return [str(c.value) for row in ws.iter_rows() for c in row if c.value is not None]


def after(ws, label):
    """Value in the cell right of the first cell whose text is `label`."""
    for row in ws.iter_rows():
        for c in row:
            if c.value == label:
                return ws.cell(row=c.row, column=c.column + 1).value
    raise AssertionError(f"label {label!r} not found in {ws.title}")


def table(ws, header_first_cell):
    """Rows below the header row that starts with `header_first_cell`, until the first empty row."""
    for row in ws.iter_rows():
        if row[0].value == header_first_cell:
            rows, r = [], row[0].row + 1
            while ws.cell(row=r, column=1).value not in (None, ""):
                rows.append([ws.cell(row=r, column=c).value for c in range(1, len(row) + 1)])
                r += 1
            return [c.value for c in row], rows
    raise AssertionError(f"table {header_first_cell!r} not found in {ws.title}")


def test_returns_path_creates_folder_and_has_the_five_sheets(tmp_path):
    out, wb = build(tmp_path)
    assert isinstance(out, Path) and out.exists() and out.parent.name == "out"
    assert wb.sheetnames == ["Resumen", "Flexocompresión", "Corte", "Elementos de borde", "Artículos"]


def test_summary_project_materials_and_steel(tmp_path):
    ws = build(tmp_path)[1]["Resumen"]
    assert after(ws, "Proyecto") == "Edificio Demo"
    assert after(ws, "Placa (pier)") == "P1a"
    assert after(ws, "Grupo de pisos") == "N1, N2, N3"
    assert after(ws, "f'c (kg/cm²)") == 350.0
    assert after(ws, "fy (kg/cm²)") == 4200.0
    assert after(ws, "Área de acero (cm²)") == 351.9
    assert after(ws, "Área de concreto (cm²)") == 20175.6
    assert after(ws, "ρ (cuantía)") == pytest.approx(0.01744186046511628)
    assert after(ws, "Barras") == '1" x40, 3/4" x33, 1/2" x42'


def test_summary_verdict_and_max_demand_come_from_the_input_unchanged(tmp_path):
    ws = build(tmp_path)[1]["Resumen"]
    assert after(ws, "Veredicto flexocompresión") == "NO CUMPLE"
    assert after(ws, "Demanda/capacidad máxima") == pytest.approx(1.59101260349826, rel=1e-12)
    assert after(ws, "Combinaciones revisadas") == 90
    ws = build(tmp_path, checks={**CHECKS, "passes": True, "failures": []})[1]["Resumen"]
    assert after(ws, "Veredicto flexocompresión") == "CUMPLE"


def test_summary_lists_runs_with_ids_and_fingerprints(tmp_path):
    ws = build(tmp_path)[1]["Resumen"]
    header, rows = table(ws, "Herramienta")
    assert header[:3] == ["Herramienta", "Corrida (run_id)", "Huella"]
    assert rows[0][:3] == ["check_wall", RUNS[0]["run_id"], "00ff00ff00ff00ff"]
    assert rows[1][:3] == ["design_shear", RUNS[1]["run_id"], "1234567890abcdef"]
    assert "0.1.0" in rows[0] and "E060_2009" in rows[0]


def test_summary_without_runs_says_so(tmp_path):
    ws = build(tmp_path, runs=[])[1]["Resumen"]
    assert any("Sin corridas registradas" in t for t in texts(ws))


def test_unapproved_memoria_shows_a_clear_banner(tmp_path):
    ws = build(tmp_path, approval=None)[1]["Resumen"]
    banner = ws["A3"].value
    assert "SIN APROBAR" in banner
    assert not any("CIP" in t and "123456" in t for t in texts(ws))
    assert ws["A3"].fill.fgColor.rgb.endswith("C00000")


@pytest.mark.parametrize("bad", [{"engineer": "", "cip": "1"}, {"engineer": "Ana", "cip": "  "}, {}])
def test_approval_without_name_and_cip_counts_as_unapproved(tmp_path, bad):
    ws = build(tmp_path, approval=bad)[1]["Resumen"]
    assert "SIN APROBAR" in ws["A3"].value


def test_approved_memoria_shows_engineer_and_cip_and_no_banner(tmp_path):
    ws = build(tmp_path)[1]["Resumen"]
    assert "SIN APROBAR" not in "".join(texts(ws))
    assert after(ws, "Ingeniero responsable") == "Ana Torres"
    assert after(ws, "CIP") == "123456"
    assert "APROBADO" in ws["A3"].value


def test_flexure_sheet_lists_failures(tmp_path):
    ws = build(tmp_path)[1]["Flexocompresión"]
    assert after(ws, "Convención de signos") == "as_exported"
    assert after(ws, "Demanda/capacidad máxima") == pytest.approx(1.59101260349826, rel=1e-12)
    header, rows = table(ws, "Piso")
    assert header == ["Piso", "Combinación", "Ubicación", "Pu (tonf)", "D/C eje fuerte", "D/C eje débil"]
    assert rows == [
        ["N1", "Comb2 Max", "Bottom", -204.4, 1.258, 0.013],
        ["N1", "Comb4 Max", "Bottom", -390.7, 1.591, 0.011],
    ]


def test_flexure_sheet_without_failures(tmp_path):
    ws = build(tmp_path, checks={**CHECKS, "passes": True, "failures": []})[1]["Flexocompresión"]
    assert any("Todas las combinaciones" in t for t in texts(ws))


def test_shear_sheet_values_pass_through(tmp_path):
    ws = build(tmp_path)[1]["Corte"]
    assert after(ws, "Vu amplificado (tonf)") == pytest.approx(SHEAR["vu"], rel=1e-12)
    assert after(ws, "Vc (tonf)") == pytest.approx(SHEAR["vc"], rel=1e-12)
    assert after(ws, "Vs (tonf)") == pytest.approx(SHEAR["vs"], rel=1e-12)
    assert after(ws, "Mn (tonf·m)") == pytest.approx(SHEAR["mn"], rel=1e-12)
    assert after(ws, "Factor de amplificación Mn/Mua") == pytest.approx(SHEAR["amplification"], rel=1e-12)
    assert after(ws, "ρh") == pytest.approx(SHEAR["rho_h"], rel=1e-12)
    assert after(ws, "Espaciamiento usado (cm)") == 15.0
    assert after(ws, "Resistencia máxima respetada") == "Sí"
    assert after(ws, "Altura crítica (m)") == "No calculada"
    assert after(ws, "Combinación gobernante") == "N1 Comb2 Max Top"


def test_shear_sheet_without_shear(tmp_path):
    ws = build(tmp_path, shear=None)[1]["Corte"]
    assert any("No se ejecutó el diseño por corte" in t for t in texts(ws))


def test_boundary_sheet_has_one_row_per_end(tmp_path):
    ws = build(tmp_path)[1]["Elementos de borde"]
    assert after(ws, "Piso") == "N1" and after(ws, "Ubicación") == "Bottom"
    header, rows = table(ws, "Extremo")
    assert header[:3] == ["Extremo", "c máx (cm)", "Combinación gobernante"]
    assert [r[0] for r in rows] == ["Mínimo (low)", "Máximo (high)"]
    low, high = rows
    assert low[1] == pytest.approx(BOUNDARY["ends"][0]["c_max"], rel=1e-12) and low[2] == "N1 Comb3 Min Bottom"
    assert "Sí" in low and "No" in high
    assert high[header.index("ρ cumple mínimo")] == "No"


def test_boundary_sheet_without_boundary(tmp_path):
    ws = build(tmp_path, boundary=None)[1]["Elementos de borde"]
    assert any("No se revisaron elementos de borde" in t for t in texts(ws))


def test_articles_sheet_and_visible_unverified_note(tmp_path):
    ws = build(tmp_path)[1]["Artículos"]
    note = ws["A2"].value
    assert "no han sido contrastados" in note and "texto oficial" in note
    header, rows = table(ws, "Código")
    assert header == ["Código", "Descripción", "Verificado", "Referencia"]
    assert rows[0] == [ARTICLES[0]["code"], ARTICLES[0]["description"], "No", ARTICLES[0]["reference"]]
    assert {r[2] for r in rows} == {"No"}


def test_unverified_note_is_also_on_the_summary(tmp_path):
    ws = build(tmp_path)[1]["Resumen"]
    assert any("artículos sin verificar" in t.lower() for t in texts(ws))


def test_verified_articles_show_yes_and_no_warning(tmp_path):
    arts = [{**a, "verified": True} for a in ARTICLES]
    wb = build(tmp_path, articles=arts)[1]
    ws = wb["Artículos"]
    assert {r[2] for r in table(ws, "Código")[1]} == {"Sí"}
    assert "no han sido contrastados" not in ws["A2"].value
    assert not any("artículos sin verificar" in t.lower() for t in texts(wb["Resumen"]))


def test_articles_accept_spanish_keys_like_the_run_registry(tmp_path):
    arts = [{"id": "E060-11.10.3", "verificado": False, "descripcion": "Corte", "referencia": "ref"}]
    ws = build(tmp_path, articles=arts)[1]["Artículos"]
    assert table(ws, "Código")[1][0] == ["E060-11.10.3", "Corte", "No", "ref"]


def test_no_articles_is_treated_as_unverified(tmp_path):
    ws = build(tmp_path, articles=[])[1]["Artículos"]
    assert "no han sido contrastados" in ws["A2"].value
    assert any("Sin artículos registrados" in t for t in texts(ws))


def test_module_never_computes_design_numbers(tmp_path):
    odd = {**SHEAR, "vu": 1.0, "vc": 99.0, "vs": 7.0}  # inconsistent on purpose: Vs != Vu/phi - Vc
    ws = build(tmp_path, shear=odd)[1]["Corte"]
    assert (after(ws, "Vu amplificado (tonf)"), after(ws, "Vc (tonf)"), after(ws, "Vs (tonf)")) == (1.0, 99.0, 7.0)


def test_real_tool_outputs_produce_a_memoria(tmp_path):
    from placaia import mcp_server as srv

    cdb, xlsx = str(SOURCE / "P1A.CDB"), str(SOURCE / "diseno_P1A.xlsx")
    checks = srv.check_wall(cdb, xlsx, pier="P1a", sign="as_exported")
    out, wb = build(
        tmp_path,
        wall=srv.read_wall(cdb),
        checks=checks,
        shear=srv.design_shear(cdb, xlsx, story="N1", hm=30.0, pier="P1a"),
        boundary=srv.check_boundary_elements(cdb, xlsx, story="N1", delta_u=5.0, hm=30.0, pier="P1a"),
        approval=None,
    )
    assert after(wb["Resumen"], "Veredicto flexocompresión") == "NO CUMPLE"
    assert len(table(wb["Flexocompresión"], "Piso")[1]) == len(checks["failures"]) == 2
    assert len(table(wb["Elementos de borde"], "Extremo")[1]) == 2
