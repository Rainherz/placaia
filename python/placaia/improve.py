"""Bookkeeping for `improve_pier`: summaries, ranking and de-duplication of design alternatives.

Nothing here computes structural quantities. Every number it handles was produced by the engine
(`design_pier`, `design_shear`); this module only reads them, orders them and describes what changed.
Everything is deterministic: the same designs always give the same ranking.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from typing import Any

BASELINE = "actual"


def _found(design: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    return [g for g in design.get("groups", []) if g.get("found")]


def max_demand_capacity(design: Mapping[str, Any]) -> float:
    """Largest D/C (uniaxial or biaxial, any sign) of the groups that have a layout."""
    values = [v for g in _found(design)
              for key in ("max_demand_capacity", "biaxial_demand_capacity") for v in (g.get(key) or {}).values()]
    return round(max(values, default=0.0), 6)


def summarise(design: Mapping[str, Any]) -> dict[str, Any]:
    """The figures the comparison ranks by."""
    found = bool(design.get("found")) and bool(_found(design))
    return {
        "found": found,
        "complete": bool(design.get("complete")),
        "shear_ok": found and all(g.get("shear_ok") for g in _found(design)),
        "steel_total_kg": round(float(design.get("steel_total_kg") or 0.0), 3),
        "max_demand_capacity": max_demand_capacity(design),
    }


def signature(design: Mapping[str, Any]) -> str:
    """What a design is, independent of where its files were written: groups, layouts and shear bars."""
    groups = [{"stories": g["stories"], "found": bool(g.get("found")),
               "layout": g.get("layout"), "kg": (g.get("steel") or {}).get("total_kg"),
               "shear": [(s["story"], s["bar"], s["spacing"]) for s in g.get("shear", [])]}
              for g in design.get("groups", [])]
    return json.dumps(groups, sort_keys=True)


def _key(entry: Mapping[str, Any]) -> tuple:
    s = entry.get("summary", entry)
    return (not s["complete"], not s["shear_ok"], s["steel_total_kg"], s["max_demand_capacity"])


def rank(entries: Iterable[Mapping[str, Any]]) -> list[str]:
    """Ids ordered best first: complete, shear ok, least steel, lowest D/C. On a tie the current
    design comes first (no change is better than a change that gains nothing), then by id."""
    return [e["id"] for e in sorted(entries, key=lambda e: (_key(e), e["id"] != BASELINE, e["id"]))]


def better_than(entry: Mapping[str, Any], baseline: Mapping[str, Any]) -> bool:
    return _key(entry) < _key(baseline)


def union_grid(base: Mapping[str, list], extra: Mapping[str, list]) -> dict[str, list]:
    """The default grid plus the extended values: the search can only improve. Bars keep the default
    order with new ones after; numbers are sorted."""
    out: dict[str, list] = {}
    for key in {**base, **extra}:
        merged = list(base.get(key, [])) + [v for v in extra.get(key, []) if v not in base.get(key, [])]
        out[key] = merged if any(isinstance(v, str) for v in merged) else sorted(merged)
    return out


def files_of(design: Mapping[str, Any]) -> dict[str, list[str]]:
    """Files a design leaves for the engineer's review."""
    g = _found(design)
    return {"sections": [x["section"] for x in g if x.get("section")],
            "dxf": [x["dxf"] for x in g if x.get("dxf")],
            "memoria": [x["memoria"] for x in g if x.get("memoria")]}


def _title(g: Mapping[str, Any]) -> str:
    return g.get("title") or "-".join([g["stories"][0], g["stories"][-1]] if len(g["stories"]) > 1 else g["stories"])


def describe_groups(before: Mapping[str, Any], after: Mapping[str, Any]) -> list[str]:
    """Plain-language list of what differs between two designs of the same pier."""
    out = []
    n0, n1 = len(before.get("groups", [])), len(after.get("groups", []))
    if n0 != n1:
        out.append(f"De {n0} a {n1} grupos de pisos")
    old = {tuple(g["stories"]): g for g in before.get("groups", [])}
    changed = [_title(g) for g in after.get("groups", [])
               if tuple(g["stories"]) in old and old[tuple(g["stories"])].get("layout") != g.get("layout")]
    if changed:
        out.append(f"Armado distinto en {', '.join(changed)}")
    return out


def describe_shear(before: Mapping[str, Any], after: Mapping[str, Any]) -> list[str]:
    """Stories whose horizontal bars or spacing differ between two designs with the same groups."""
    def table(d):
        return {x["story"]: (x["bar"], x["spacing"]) for g in d.get("groups", []) for x in g.get("shear", [])}

    a, b = table(before), table(after)
    diff = [s for s in b if s in a and a[s] != b[s]]
    return [f"Corte horizontal distinto en {', '.join(diff)}"] if diff else []
