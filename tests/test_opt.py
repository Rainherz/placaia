"""Layout search and story grouping exposed to Python. All numbers come from placa-opt/placa-core."""

import pytest

from placaia import opt

MATERIAL = {"fc": 210.0, "fy": 4200.0}
BOTH = ["as_exported", "inverted"]


def section(n: int, area: float) -> dict:
    """L-shaped wall (asymmetric along y) with n bars of `area` at the web end and flange tip."""
    rects = [
        {"x": 0.0, "y": 0.0, "w": 20.0, "h": 250.0},
        {"x": 20.0, "y": 0.0, "w": 80.0, "h": 20.0},
    ]
    bars = []
    for i in range(n):
        bars.append({"x": 10.0, "y": 250.0 - (5.0 + 6.0 * i), "area": area, "designation": ""})
        bars.append({"x": 10.0 + 6.0 * i, "y": 10.0, "area": area, "designation": ""})
    return {"rects": rects, "bars": bars}


def candidate(cid: str, n: int, area: float) -> dict:
    sec = section(n, area)
    return {"id": cid, "cost": sum(b["area"] for b in sec["bars"]), "section": sec}


def force(p: float, m3: float, m2: float = 0.0) -> dict:
    return {"story": "N1", "pier": "P1", "combo": "C", "location": "Bottom",
            "p": p, "v2": 0.0, "v3": 0.0, "t": 0.0, "m2": m2, "m3": m3}


LADDER = [
    candidate("c6", 6, 5.0), candidate("c2", 2, 2.0), candidate("c8", 8, 5.0),
    candidate("c4", 4, 2.85), candidate("c3", 3, 2.0), candidate("c5", 5, 5.0),
]
FORCES = [force(-120.0, 180.0, 8.0)]


@pytest.mark.parametrize("scale", [0.1, 1.0, 2.0, 4.0, 9.0, 40.0])
def test_both_strategies_agree(scale):
    forces = [force(-120.0, 90.0 * scale, 4.0 * scale), force(-60.0, -70.0 * scale, 2.0)]
    a = opt.optimize(LADDER, forces, MATERIAL, BOTH, "cost_ordered")
    b = opt.optimize(LADDER, forces, MATERIAL, BOTH, "exhaustive")
    best = lambda r: r["best"]["id"] if r["best"] else None  # noqa: E731
    assert best(a) == best(b)
    assert a["total"] == b["total"] == len(LADDER)
    assert b["evaluated"] == len(LADDER)
    assert a["evaluated"] <= b["evaluated"]


def test_result_shape_and_cost_order():
    r = opt.optimize(LADDER, FORCES, MATERIAL, BOTH, "exhaustive")
    assert r["strategy"] == "exhaustive"
    assert [e["cost"] for e in r["table"]] == sorted(e["cost"] for e in r["table"])
    assert set(r["table"][0]) == {"id", "cost", "passes", "max_demand_capacity", "per_sign"}
    assert [s["sign"] for s in r["table"][0]["per_sign"]] == BOTH
    assert set(r["table"][0]["per_sign"][0]) == {"sign", "passes", "max_demand_capacity"}
    assert r["best"] == next(e for e in r["table"] if e["passes"])


def test_cost_ordered_stops_early():
    r = opt.optimize(LADDER, FORCES, MATERIAL, BOTH, "cost_ordered")
    assert r["best"] is not None
    assert r["evaluated"] == len(r["table"]) < r["total"]
    assert r["table"][-1]["id"] == r["best"]["id"]


def test_ties_break_by_id():
    sec = section(4, 2.85)
    cands = [{"id": i, "cost": 10.0, "section": sec} for i in ("b", "a", "c")]
    for strategy in ("cost_ordered", "exhaustive"):
        r = opt.optimize(cands, [force(-100.0, 10.0, 1.0)], MATERIAL, BOTH, strategy)
        assert r["best"]["id"] == "a"


def test_infeasible_has_no_best():
    r = opt.optimize(LADDER, [force(-120.0, 5000.0)], MATERIAL, BOTH, "exhaustive")
    assert r["best"] is None
    assert all(not e["passes"] for e in r["table"])


def test_accepts_objects_with_a_section_method():
    class Wall:
        def __init__(self, sec):
            self._sec = sec

        def section(self):
            return self._sec

    cands = [{"id": c["id"], "cost": c["cost"], "section": Wall(c["section"])} for c in LADDER]
    assert opt.optimize(cands, FORCES, MATERIAL, BOTH)["best"] == opt.optimize(LADDER, FORCES, MATERIAL, BOTH)["best"]


def test_invalid_input_raises_value_error_in_spanish():
    with pytest.raises(ValueError, match="convención"):
        opt.optimize(LADDER, FORCES, MATERIAL, [], "cost_ordered")
    with pytest.raises(ValueError, match="repetido"):
        opt.optimize(LADDER + [LADDER[0]], FORCES, MATERIAL, BOTH, "cost_ordered")
    with pytest.raises(ValueError, match="strategy"):
        opt.optimize(LADDER, FORCES, MATERIAL, BOTH, "greedy")
    with pytest.raises(ValueError, match="sign"):
        opt.optimize(LADDER, FORCES, MATERIAL, ["sideways"], "cost_ordered")


def test_group_stories_two_groups():
    cands = [{"id": "light", "cost_per_m": 10.0}, {"id": "heavy", "cost_per_m": 25.0}]
    feasible = [[s >= 6, True] for s in range(12)]
    g = opt.group_stories([3.0] * 12, cands, feasible, max_groups=4)
    assert [(x["first"], x["last"], x["candidate_id"]) for x in g["groups"]] == [(0, 5, "heavy"), (6, 11, "light")]
    assert g["total_cost"] == 25.0 * 18 + 10.0 * 18
    assert set(g["groups"][0]) == {"first", "last", "candidate", "candidate_id", "height", "cost"}


def test_group_stories_infeasible_returns_none():
    cands = [{"id": "a", "cost_per_m": 1.0}]
    assert opt.group_stories([3.0, 3.0], cands, [[True], [False]], 2) is None


def test_group_stories_validation():
    cands = [{"id": "a", "cost_per_m": 1.0}]
    with pytest.raises(ValueError, match="matriz"):
        opt.group_stories([3.0, 3.0], cands, [[True]], 2)
    with pytest.raises(ValueError, match="máximo"):
        opt.group_stories([3.0], cands, [[True]], 0)


def test_articles_are_unverified_and_cover_shear():
    from placaia import core

    everything = core.articles()
    assert everything and everything == core.articles("all") == core.articles("")
    assert all(a["verified"] is False for a in everything)
    assert set(everything[0]) == {"code", "description", "verified", "reference"}
    shear = core.articles("shear")
    assert "E060_2009.21.9.5.3" in {a["code"] for a in shear}
    assert core.articles("no_such_module") == []
