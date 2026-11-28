"""Desafío 2 validation: simply supported beam, engine (stiffness method) versus an independent
numerical-integration reference. Values below are written by hand (wL/2, wL²/8)."""

import inspect
from pathlib import Path

import openpyxl
import pytest

from placaia import core
from placaia.desafio2 import validation

DATOS = Path(__file__).resolve().parent.parent / "datos"
TEMPLATE = DATOS / "06_Plantilla_Propuesta_Estructural.xlsx"
CASES_XLSX = DATOS / "05_Casos_de_Validacion.xlsx"
# The hackathon workbooks are local data, not part of the repository: CI skips these checks.
needs_datos = pytest.mark.skipif(not (TEMPLATE.exists() and CASES_XLSX.exists()), reason="datos/ del desafío no disponible")

CASES = [
    {"case": "A", "length_m": 6.0, "w_kn_m": 25.0, "b_cm": 30.0, "h_cm": 60.0, "fc_mpa": 28.0},
    {"case": "B", "length_m": 5.0, "w_kn_m": 30.0, "b_cm": 25.0, "h_cm": 50.0, "fc_mpa": 21.0},
    {"case": "C", "length_m": 7.0, "w_kn_m": 35.0, "b_cm": 35.0, "h_cm": 70.0, "fc_mpa": 35.0},
]
# case -> (reaction kN, Vmax kN, Mmax kN·m, x(Mmax) m)
EXPECTED = {
    "A": (75.0, 75.0, 112.5, 3.0),
    "B": (75.0, 75.0, 93.75, 2.5),
    "C": (122.5, 122.5, 214.375, 3.5),
}
HEADER = ["Caso", "Magnitud", "Unidad", "Resultado prototipo", "Referencia independiente",
          "Diferencia", "Tolerancia", "Método y fuente"]


def row(rows, case, key):
    found = [r for r in rows if r["Caso"] == case and r["Magnitud"].endswith(key)]
    assert len(found) == 1, (case, key, [r["Magnitud"] for r in rows])
    return found[0]


def test_core_beam_simple_wrapper_returns_engine_report():
    out = core.beam_simple(length_m=6.0, w_kn_m=25.0, b_cm=30.0, h_cm=60.0, fc_mpa=28.0)
    assert out["reaction_a"] == pytest.approx(75.0, rel=1e-9)
    assert out["m_max"]["value"] == pytest.approx(112.5, rel=1e-9)
    assert out["closed_form"]["m_max"] == 112.5
    assert out["articles"] and all(not a["verified"] for a in out["articles"])


def test_core_beam_simple_rejects_invalid_input():
    with pytest.raises(ValueError):
        core.beam_simple(length_m=-1.0, w_kn_m=25.0, b_cm=30.0, h_cm=60.0, fc_mpa=28.0)


def test_independent_reference_does_not_use_the_engine():
    source = inspect.getsource(validation.independent_reference)
    for forbidden in ("core", "beam_simple", "_engine"):
        assert forbidden not in source, forbidden


def test_independent_reference_values():
    for case in CASES:
        ref = validation.independent_reference(case)
        ra, vmax, mmax, xm = EXPECTED[case["case"]]
        assert ref["reaction_a"] == pytest.approx(ra, rel=1e-9)
        assert ref["reaction_b"] == pytest.approx(ra, rel=1e-9)
        assert ref["v_max"] == pytest.approx(vmax, rel=1e-9)
        assert ref["m_max"] == pytest.approx(mmax, rel=1e-6)
        assert ref["x_m_max"] == pytest.approx(xm, abs=1e-3)
        ei = 4700.0 * case["fc_mpa"] ** 0.5 * 1000.0 * (case["b_cm"] / 100) * (case["h_cm"] / 100) ** 3 / 12
        closed = 5 * case["w_kn_m"] * case["length_m"] ** 4 / (384 * ei) * 1000.0  # mm
        assert ref["deflection_mid_mm"] == pytest.approx(closed, rel=1e-6)


def test_validate_cases_produces_18_rows_within_tolerance():
    rows = validation.validate_cases(CASES)
    assert len(rows) == 18
    assert all(list(r.keys()) == HEADER for r in rows)
    for r in rows:
        assert r["Tolerancia"] == 0.001
        assert r["Diferencia"] < 0.001, r
        assert r["Método y fuente"]
        assert r["Unidad"]


def test_validate_cases_values_for_a_b_c():
    rows = validation.validate_cases(CASES)
    for case, (ra, vmax, mmax, xm) in EXPECTED.items():
        for key, want in (("R_A", ra), ("R_B", ra), ("V_max", vmax), ("M_max", mmax), ("x(M_max)", xm)):
            r = row(rows, case, key)
            assert r["Resultado prototipo"] == pytest.approx(want, rel=1e-6, abs=1e-6), (case, key)
            assert r["Referencia independiente"] == pytest.approx(want, rel=1e-6, abs=1e-3), (case, key)
        defl = row(rows, case, "del vano")
        assert defl["Unidad"] == "mm"
        assert defl["Resultado prototipo"] > 0


def test_difference_is_relative_to_the_reference():
    rows = validation.validate_cases(CASES)
    for r in rows:
        ref = r["Referencia independiente"]
        assert r["Diferencia"] == pytest.approx(abs(r["Resultado prototipo"] - ref) / abs(ref), abs=1e-15)


@needs_datos
def test_load_cases_reads_the_official_workbook():
    cases = validation.load_cases(CASES_XLSX)
    assert [c["case"] for c in cases] == ["A", "B", "C"]
    assert cases[2] == CASES[2]


@needs_datos
def test_write_validation_fills_sheet_and_keeps_the_rest(tmp_path):
    out = tmp_path / "propuesta.xlsx"
    rows = validation.validate_cases(CASES)
    validation.write_validation(TEMPLATE, out, rows)

    wb = openpyxl.load_workbook(out)
    ws = wb["Validacion"]
    assert [c.value for c in ws[1]] == HEADER
    body = [[c.value for c in r] for r in ws.iter_rows(min_row=2, max_row=ws.max_row) if r[0].value is not None]
    assert len(body) == 18
    assert body[0][0] == "A" and body[-1][0] == "C"
    assert body[0][3] == pytest.approx(rows[0]["Resultado prototipo"])

    original = openpyxl.load_workbook(TEMPLATE)
    assert wb.sheetnames == original.sheetnames
    for name in original.sheetnames:
        if name == "Validacion":
            continue
        a = [[c.value for c in r] for r in original[name].iter_rows()]
        b = [[c.value for c in r] for r in wb[name].iter_rows()]
        assert a == b, name


@needs_datos
def test_write_validation_does_not_modify_the_template(tmp_path):
    before = TEMPLATE.read_bytes()
    validation.write_validation(TEMPLATE, tmp_path / "x.xlsx", validation.validate_cases(CASES))
    assert TEMPLATE.read_bytes() == before
