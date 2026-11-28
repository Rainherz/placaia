"""Seismic data checks of the open ETABS model: static versus dynamic base shear per direction.

Only data checks live here (is the static case unidirectional, does the base reaction balance the
load applied, which direction does each case act in). The code rule itself, the E.030-2018 art. 29.4
minimum dynamic shear and its scale factor, is evaluated by placa-core through `core`.
"""

from __future__ import annotations

from . import core

KN_PER_TONF = 9.80665
UNIDIRECTIONAL_LIMIT = 0.05  # orthogonal component over the main one
EQUILIBRIUM_LIMIT = 0.02  # |applied - reaction| over applied, per axis


def _both(prefix: str, forces: dict | None) -> dict:
    if forces is None:
        return {f"{prefix}_kn": None, f"{prefix}_tonf": None}
    return {f"{prefix}_kn": dict(forces), f"{prefix}_tonf": {k: v / KN_PER_TONF for k, v in forces.items()}}


def validate_cases(static: list[str], dynamic: list[str]) -> None:
    """Static and dynamic cases are paired in order, so they must be non-empty and equally many."""
    if not static or not dynamic:
        raise ValueError("indica al menos un caso estático y uno dinámico")
    if len(static) != len(dynamic):
        raise ValueError("los casos estáticos y dinámicos deben ser el mismo número (se emparejan en orden)")


def analyse(static: list[str], dynamic: list[str], regular: bool,
            applied: dict[str, dict], reactions: dict[str, dict]) -> dict:
    """Per direction: applied load, base reactions, warnings and the engine's minimum shear check.

    `applied` and `reactions` map a case to {"fx", "fy"} in kN. The reaction sign convention is not
    assumed: applied loads and reactions are compared by magnitude and both numbers are reported.
    """
    validate_cases(static, dynamic)
    directions, warnings, articles = [], [], []
    for s, d in zip(static, dynamic):
        app, react_s, react_d = applied.get(s), reactions[s], reactions[d]
        basis = app if app is not None else react_s
        fx, fy = abs(basis["fx"]), abs(basis["fy"])
        axis, other = ("fx", "fy") if fx >= fy else ("fy", "fx")
        main, orthogonal = abs(basis[axis]), abs(basis[other])
        if main <= 0.0:
            raise ValueError(f"el caso estático {s} no tiene carga lateral")
        found: list[dict] = []
        if orthogonal / main > UNIDIRECTIONAL_LIMIT:
            found.append({
                "kind": "not_unidirectional", "case": s, "orthogonal_ratio": orthogonal / main,
                "main_kn": main, "orthogonal_kn": orthogonal,
                "message": f"El caso estático {s} no es unidireccional: la componente ortogonal es "
                           f"{orthogonal / main * 100:.1f} % de la principal ({orthogonal:.1f} kN de {main:.1f} kN)",
            })
        if app is not None:
            for ax in ("fx", "fy"):
                a, r = abs(app[ax]), abs(react_s[ax])
                err = abs(a - r) / (a if a > 0.0 else main)
                if err > EQUILIBRIUM_LIMIT:
                    found.append({
                        "kind": "equilibrium_mismatch", "case": s, "axis": ax, "applied_kn": a,
                        "reaction_kn": r, "error": err,
                        "message": f"En {s} la carga aplicada en {ax[1].upper()} ({a:.1f} kN) difiere "
                                   f"{err * 100:.1f} % de la reacción en la base ({r:.1f} kN)",
                    })
        v_static, v_dynamic = main, abs(react_d[axis])
        check = core.dynamic_shear_check(v_static, v_dynamic, regular)  # E.030 29.4: the engine decides
        articles = check["articles"]
        directions.append({
            "direction": "X" if axis == "fx" else "Y", "static_case": s, "dynamic_case": d,
            "applied_source": "user_loads" if app is not None else "base_reactions",
            **_both("applied", app), **_both("static_reaction", react_s), **_both("dynamic_reaction", react_d),
            "v_static_kn": v_static, "v_static_tonf": v_static / KN_PER_TONF,
            "v_dynamic_kn": v_dynamic, "v_dynamic_tonf": v_dynamic / KN_PER_TONF,
            "min_dynamic_shear": {k: v for k, v in check.items() if k != "articles"},
            "warnings": found,
        })
        warnings.extend(found)
    names = [x["direction"] for x in directions]
    for name in sorted({n for n in names if names.count(n) > 1}):
        warnings.append({"kind": "duplicate_direction", "case": name,
                         "message": f"Más de un caso estático actúa en la dirección {name}"})
    return {
        "regular": regular, "ok": all(x["min_dynamic_shear"]["ok"] for x in directions),
        "kn_per_tonf": KN_PER_TONF, "directions": directions, "warnings": warnings, "articles": articles,
        "note": "si el cortante dinámico es menor que el mínimo, el factor de escala se aplica a todos los "
                "resultados dinámicos excepto los desplazamientos (E.030-2018 art. 29.4, por contrastar)",
    }
