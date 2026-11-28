"""Desafío 2 validation: simply supported beam under a uniform load.

The "prototype" value of every row comes from placa-core (stiffness method, `core.beam_simple`).
The independent reference defined here never calls the engine: it integrates the load
numerically (w -> V -> M -> curvature -> deflection) with the trapezoidal rule on a fine grid.
Both sides share only the input data and the stiffness formula EI = 4700·√f'c · b·h³/12
(E.060-2009, art. 8.5.5, still not checked line by line against the official text).

Units: m, kN, kN·m, MPa; deflection is reported in mm. Differences are relative to the
reference and the tolerance is 0.1 %.
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Iterable

import openpyxl
from openpyxl.styles import Alignment

from placaia import core

TOLERANCE = 0.001
STEPS = 20_000
ENGINE_ELEMENTS = 8

HEADER = ["Caso", "Magnitud", "Unidad", "Resultado prototipo", "Referencia independiente",
          "Diferencia", "Tolerancia", "Método y fuente"]

_ENGINE_METHOD = "placa-core, método de rigidez (viga Euler-Bernoulli, {n} elementos)"
_SOURCE = "Datos del Desafío 2, p. 8"
_METHOD_BY_KEY = {
    "reaction_a": "R_A = ∫w dx − R_B, con R_B = (∫w·x dx)/L",
    "reaction_b": "R_B = (∫w·x dx)/L",
    "v_max": "V(x) = R_A − ∫₀ˣ w dξ; máximo en valor absoluto",
    "m_max": "M(x) = ∫₀ˣ V dξ; máximo sobre la malla",
    "x_m_max": "posición del máximo de M(x) sobre la malla",
    "deflection_mid_mm": ("δ por doble integración de M/EI con δ(0) = δ(L) = 0; "
                          "Ec = 4700·√f'c (art. 8.5.5 de la E.060, por verificar)"),
}
# key -> (label, unit)
_MAGNITUDES = [
    ("reaction_a", "Reacción R_A", "kN"),
    ("reaction_b", "Reacción R_B", "kN"),
    ("v_max", "Cortante máximo V_max", "kN"),
    ("m_max", "Momento máximo M_max", "kN·m"),
    ("x_m_max", "Posición x(M_max)", "m"),
    ("deflection_mid_mm", "Flecha al centro del vano", "mm"),
]


def _trapezoid_cumulative(y: list[float], dx: float) -> list[float]:
    """Cumulative trapezoidal integral of samples `y` spaced `dx`, starting at 0."""
    out = [0.0] * len(y)
    for i in range(1, len(y)):
        out[i] = out[i - 1] + 0.5 * (y[i - 1] + y[i]) * dx
    return out


def independent_reference(case: dict, steps: int = STEPS) -> dict:
    """Reference magnitudes of a case by direct numerical integration of the load.

    `case` has `length_m`, `w_kn_m`, `b_cm`, `h_cm` and `fc_mpa`. `steps` must be even so that
    midspan is a grid point.
    """
    length, w0 = float(case["length_m"]), float(case["w_kn_m"])
    if not (length > 0 and math.isfinite(w0)) or steps < 2 or steps % 2:
        raise ValueError("luz positiva, carga finita y un número par de pasos")
    dx = length / steps
    xs = [i * dx for i in range(steps + 1)]
    w = [w0 for _ in xs]

    total_load = _trapezoid_cumulative(w, dx)[-1]
    first_moment = _trapezoid_cumulative([wi * xi for wi, xi in zip(w, xs)], dx)[-1]
    reaction_b = first_moment / length
    reaction_a = total_load - reaction_b

    shear = [reaction_a - c for c in _trapezoid_cumulative(w, dx)]
    moment = _trapezoid_cumulative(shear, dx)

    i_peak = max(range(len(moment)), key=lambda i: (moment[i], -i))
    v_max = max(abs(v) for v in shear)

    ec_mpa = 4700.0 * math.sqrt(float(case["fc_mpa"]))
    inertia = (float(case["b_cm"]) / 100.0) * (float(case["h_cm"]) / 100.0) ** 3 / 12.0
    ei = ec_mpa * 1000.0 * inertia  # kN·m²
    slope_rate = _trapezoid_cumulative([m / ei for m in moment], dx)  # θ - θ0
    sag = _trapezoid_cumulative(slope_rate, dx)  # v with θ0 = 0 and v(0) = 0
    # Enforce v(L) = 0 by choosing θ0, then read the midspan value (v is positive upward).
    v_mid = sag[steps // 2] - sag[-1] * xs[steps // 2] / length

    return {
        "reaction_a": reaction_a,
        "reaction_b": reaction_b,
        "v_max": v_max,
        "m_max": moment[i_peak],
        "x_m_max": xs[i_peak],
        "deflection_mid_mm": -v_mid * 1000.0,
    }


def _engine_values(case: dict) -> dict:
    out = core.beam_simple(float(case["length_m"]), float(case["w_kn_m"]), float(case["b_cm"]),
                           float(case["h_cm"]), float(case["fc_mpa"]), elements=ENGINE_ELEMENTS)
    return {
        "reaction_a": out["reaction_a"],
        "reaction_b": out["reaction_b"],
        "v_max": abs(out["v_max"]["value"]),
        "m_max": out["m_max"]["value"],
        "x_m_max": out["m_max"]["x"],
        "deflection_mid_mm": out["deflection_mid"] * 1000.0,
    }


def validate_cases(cases: Iterable[dict]) -> list[dict]:
    """One row per case and magnitude: engine value, independent reference, relative difference
    and tolerance (0.1 %). Keys follow the columns of the "Validacion" sheet of the template."""
    rows = []
    for case in cases:
        engine = _engine_values(case)
        reference = independent_reference(case)
        for key, label, unit in _MAGNITUDES:
            value, ref = engine[key], reference[key]
            rows.append({
                "Caso": case["case"],
                "Magnitud": label,
                "Unidad": unit,
                "Resultado prototipo": value,
                "Referencia independiente": ref,
                "Diferencia": abs(value - ref) / abs(ref),
                "Tolerancia": TOLERANCE,
                "Método y fuente": (
                    f"Prototipo: {_ENGINE_METHOD.format(n=ENGINE_ELEMENTS)}. "
                    f"Referencia: integración trapezoidal ({STEPS} pasos); {_METHOD_BY_KEY[key]}. "
                    f"{_SOURCE}."),
            })
    return rows


def load_cases(path: str | Path) -> list[dict]:
    """Cases of the official workbook (sheet "Entradas" of 05_Casos_de_Validacion.xlsx)."""
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        ws = wb["Entradas"]
        rows = [r for r in ws.iter_rows(min_row=2, values_only=True) if r and r[0] is not None]
    finally:
        wb.close()
    return [{"case": str(r[0]), "length_m": float(r[1]), "w_kn_m": float(r[2]),
             "b_cm": float(r[3]), "h_cm": float(r[4]), "fc_mpa": float(r[5])} for r in rows]


def write_validation(template_path: str | Path, out_path: str | Path, rows: list[dict]) -> Path:
    """Copy the template to `out_path` and fill sheet "Validacion" (header kept, one row per
    entry of `rows` from row 2). The other sheets and the template itself are left untouched."""
    wb = openpyxl.load_workbook(template_path)
    ws = wb["Validacion"]
    header = [c.value for c in ws[1]]
    if header != HEADER:
        raise ValueError(f"encabezado inesperado en la hoja Validacion: {header}")
    ws.delete_rows(2, max(ws.max_row - 1, 0))
    for r, row in enumerate(rows, start=2):
        for c, name in enumerate(HEADER, start=1):
            cell = ws.cell(row=r, column=c, value=row[name])
            if name in ("Diferencia", "Tolerancia"):
                cell.number_format = "0.0000%"
            elif name in ("Resultado prototipo", "Referencia independiente"):
                cell.number_format = "0.000"
            elif name == "Método y fuente":
                cell.alignment = Alignment(wrap_text=True, vertical="top")
    for letter, width in (("A", 8), ("B", 30), ("C", 8), ("D", 20), ("E", 24), ("F", 14),
                          ("G", 12), ("H", 90)):
        ws.column_dimensions[letter].width = width
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    wb.save(out)
    return out
