"""Thin wrappers over placa-opt: layout search and story grouping. All numbers come from the Rust engine."""

from __future__ import annotations

import json
from typing import Any, Iterable, Literal

from . import _core

Sign = Literal["as_exported", "inverted"]
Strategy = Literal["cost_ordered", "exhaustive"]

ALL_SIGNS: tuple[Sign, ...] = ("as_exported", "inverted")


def _candidate(c: dict) -> dict:
    """Candidate dict with `section` as a plain dict (objects exposing `.section()` are accepted)."""
    sec = c["section"]
    if hasattr(sec, "section"):
        sec = sec.section()
    return {"id": c["id"], "cost": c["cost"], "section": sec}


def optimize(
    candidates: Iterable[dict],
    forces: list[dict],
    material: dict,
    signs: Iterable[Sign] = ALL_SIGNS,
    strategy: Strategy = "cost_ordered",
) -> dict[str, Any]:
    """Cheapest candidate that passes the interaction check under EVERY sign convention in `signs`.

    `candidates` is a list of {"id": str, "cost": float, "section": {"rects", "bars"}}; ties on cost
    break by id. Returns {"strategy", "best", "evaluated", "total", "table"}; `best` is None when no
    candidate passes. "cost_ordered" stops at the first passing candidate, "exhaustive" evaluates all.
    """
    out = _core.optimize(
        json.dumps([_candidate(c) for c in candidates]),
        json.dumps(forces),
        json.dumps(material),
        json.dumps(list(signs)),
        strategy,
    )
    return json.loads(out)


def group_stories(
    heights: list[float],
    candidates: list[dict],
    feasible: list[list[bool]],
    max_groups: int,
) -> dict[str, Any] | None:
    """Group consecutive stories (bottom-up, heights in m) under one shared candidate, minimising sum(cost_per_m * height).

    `candidates` is [{"id": str, "cost_per_m": float}] and `feasible[story][candidate]` says whether a
    candidate can serve a story. Returns {"groups": [{"first", "last", "candidate", "candidate_id",
    "height", "cost"}], "total_cost"} or None when no grouping with at most `max_groups` groups exists.
    """
    data = {"heights": heights, "candidates": candidates, "feasible": feasible, "max_groups": max_groups}
    return json.loads(_core.group_stories(json.dumps(data)))


def evaluate_many(
    candidates: list[tuple[str, float, str]],
    force_sets: list[list[dict]],
    material: dict,
    signs: Iterable[Sign] = ALL_SIGNS,
) -> list[list[list[tuple[bool, float]]]]:
    """Check every candidate against every set of force rows under every sign, in one parallel engine call.

    `candidates` is [(id, cost, section_json)] with the section already serialised ({"rects", "bars"}), so a
    section that is checked again (another story, a retry) is serialised once. Returns
    `[candidate][force set][sign] -> (passes, max_demand_capacity)` in the order given, with the numbers
    `core.verify` gives for that section, rows and sign. The engine builds each candidate's diagrams once for
    all the sets and signs.
    """
    items = ",".join(f'{{"id":{json.dumps(i)},"cost":{c!r},"section":{s}}}' for i, c, s in candidates)
    out = _core.evaluate_many(
        f"[{items}]", json.dumps(force_sets), json.dumps(material), json.dumps(list(signs)),
    )
    return [[[(o["passes"], o["max_demand_capacity"]) for o in per_sign] for per_sign in per_set]
            for per_set in json.loads(out)]
