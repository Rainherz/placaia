"""The speed-ups of the design flow change no result: each shortcut is checked against the plain computation
it replaces (the engine called directly, the original bar de-duplication, the per-pier ETABS reads)."""

import json
import math
import random
from pathlib import Path

import pytest

from placaia import _core, core, etabs_live, opt
from placaia import etabs_section as es
from placaia import mcp_server as srv
from placaia.etabs_section import Layout, Segment

H_SECTION = [Segment((0, 0), (0, 400), 25), Segment((300, 0), (300, 400), 25), Segment((0, 200), (300, 200), 25)]
SIGNS = ("as_exported", "inverted")


def _layouts():
    grid = {"core_bars": ['5/8"', '3/4"'], "core_lengths": [60, 90], "core_spacings": [10, 15],
            "web_bars": ['3/8"', '1/2"'], "web_spacings": [20, 25], "core_layers": [2]}
    return srv._layouts(grid, 6.0)


def _forces(scale: float) -> list[dict]:
    rows = []
    for story, k in (("N1", 1.0), ("N2", 0.7)):
        for combo, sgn in (("C1", 1), ("C2 Max", 1), ("C2 Min", -1)):
            for loc in ("Top", "Bottom"):
                rows.append({"story": story, "pier": "PX", "combo": combo, "location": loc,
                             "p": -90.0 * k * scale, "v2": 20.0 * k, "v3": 1.0, "t": 0.0,
                             "m2": sgn * 5.0 * k, "m3": sgn * 260.0 * k * scale})
    return rows


def _walls():
    return {srv._layout_id(lay): es.build_wall(list(H_SECTION), 90.0, 24.5, 4200.0, lay) for lay in _layouts()}


# ---- the engine: batch evaluation and the shared biaxial contours ------------------------------------------


def test_evaluate_many_matches_verify_for_every_section_story_and_sign():
    walls = _walls()
    forces = _forces(1.0)
    sets = [[f for f in forces if f["story"] == s] for s in ("N1", "N2")]
    items = [(k, w.steel_area, json.dumps(w.section())) for k, w in walls.items()]
    got = opt.evaluate_many(items, sets, next(iter(walls.values())).material, SIGNS)
    for (k, _, _), per_set in zip(items, got):
        for rows, per_sign in zip(sets, per_set):
            for sg, (passes, worst) in zip(SIGNS, per_sign):
                v = core.verify(walls[k], rows, sign=sg)
                assert passes == v["passes"] and worst == v["max_demand_capacity"]


def test_check_biaxial_signs_equals_one_call_per_sign_and_is_remembered(monkeypatch):
    wall = next(iter(_walls().values()))
    forces = _forces(1.0)
    core.clear_memo()
    both = core.check_biaxial_signs(wall, forces, SIGNS)
    core.clear_memo()
    for sg in SIGNS:
        assert core.check_biaxial(wall, forces, sign=sg) == both[sg]
    calls = []
    real = _core.check_biaxial_signs
    monkeypatch.setattr(_core, "check_biaxial_signs", lambda *a: calls.append(a) or real(*a))
    core.clear_memo()
    core.check_biaxial_signs(wall, forces, SIGNS)
    assert core.check_biaxial(wall, forces, sign="inverted") == both["inverted"]  # served from the memory
    assert len(calls) == 1


def test_the_design_memory_is_keyed_by_content(monkeypatch):
    wall = next(iter(_walls().values()))
    forces = _forces(1.0)
    core.clear_memo()
    calls = []
    real = _core.verify
    monkeypatch.setattr(_core, "verify", lambda *a: calls.append(a) or real(*a))
    first = core.verify(wall, forces)
    assert core.verify(wall, [dict(f) for f in forces]) == first and len(calls) == 1  # equal content: no new call
    core.verify(wall, [{**f, "m3": f["m3"] * 1.01} for f in forces])
    assert len(calls) == 2  # other forces: computed
    first["passes"] = "tampered"
    assert core.verify(wall, forces)["passes"] != "tampered"  # callers get their own copy


# ---- the layout search: the lazy memoised scan equals the engine's own search -----------------------------


@pytest.mark.parametrize("scale", [0.4, 1.0, 1.6])
def test_cost_ordered_scan_equals_the_engine_search(scale):
    walls = _walls()
    forces = _forces(scale)
    material = next(iter(walls.values())).material
    cands = [{"id": k, "cost": round(w.steel_area * srv.STEEL_KG_PER_CM2_M, 6), "section": w} for k, w in walls.items()]
    sets = srv._row_sets(forces)
    progress: dict = {}
    scan = list(srv._passing_in_cost_order(cands, sets, SIGNS, progress))
    engine = opt.optimize([{**c, "section": c["section"]} for c in cands], forces, material, SIGNS, "exhaustive")
    passing = [r for r in engine["table"] if r["passes"]]
    assert [r["id"] for r in scan] == [r["id"] for r in passing]
    for mine, theirs in zip(scan, passing):
        assert mine["max_demand_capacity"] == theirs["max_demand_capacity"] and mine["per_sign"] == theirs["per_sign"]
    assert progress["evaluated"] == len(cands)
    cost_ordered = opt.optimize(cands, forces, material, SIGNS, "cost_ordered")
    first = next(srv._passing_in_cost_order(cands, sets, SIGNS, progress), None)
    assert (first and first["id"]) == (cost_ordered["best"] and cost_ordered["best"]["id"])
    assert progress["evaluated"] == cost_ordered["evaluated"]


def test_a_story_group_is_the_combination_of_its_stories():
    walls = _walls()
    forces = _forces(1.0)
    sets = srv._row_sets(forces)
    assert len(sets) == 2
    for w in list(walls.values())[:6]:
        group = srv._pm_outcome(w, sets, SIGNS)
        for k, sg in enumerate(SIGNS):
            direct = core.verify(w, forces, sign=sg)
            assert group[k] == (direct["passes"], direct["max_demand_capacity"])


# ---- bars and webs ----------------------------------------------------------------------------------------


def _reference_dedupe(bars, tol):
    """The de-duplication as it was before the bounding-box shortcut."""
    out: list[dict] = []
    cells: dict[tuple[int, int], list[dict]] = {}
    for b in sorted(bars, key=lambda b: (-b["area"], b["y"], b["x"])):
        i, j = math.floor(b["x"] / tol), math.floor(b["y"] / tol)
        near = (o for di in (-1, 0, 1) for dj in (-1, 0, 1) for o in cells.get((i + di, j + dj), ()))
        if all(math.hypot(b["x"] - o["x"], b["y"] - o["y"]) > tol or b.get("_seg") == o.get("_seg") for o in near):
            out.append(b)
            cells.setdefault((i, j), []).append(b)
    return sorted(out, key=lambda b: (b["y"], b["x"]))


def test_dedupe_equals_the_original_on_random_overlapping_walls():
    rng = random.Random(7)  # seeded: the test is deterministic
    for _ in range(60):
        bars = [{"x": round(rng.uniform(0, 60), 1), "y": round(rng.uniform(0, 60), 1),
                 "area": rng.choice([0.71, 1.99, 2.84]), "_seg": rng.randint(1, 3)} for _ in range(rng.randint(5, 120))]
        tol = rng.choice([2.5, 5.0, 7.5])
        assert es._dedupe([dict(b) for b in bars], tol) == _reference_dedupe([dict(b) for b in bars], tol)


def test_wall_webs_are_those_of_the_built_wall():
    for segs, angle in ((H_SECTION, 90.0), ([Segment((0, 0), (0, 300), 25)], 90.0),
                        ([Segment((-150, 0), (150, 0), 25), Segment((0, 0), (0, 400), 30)], 90.0),
                        ([Segment((0, 0), (300, 0), 25), Segment((0, 0), (0, 500), 30)], 0.0)):
        wall = es.build_wall(list(segs), angle, 24.5, 4200.0, Layout('3/4"', 80, 12.5, '3/8"', 20))
        assert es.wall_webs(list(segs), angle) == wall.webs


# ---- ETABS reads ------------------------------------------------------------------------------------------


def test_design_pier_reads_each_wall_story_and_displacement_once(monkeypatch, tmp_path):
    import bench_design_pier as bench

    bench.install(monkeypatch)
    counts = {"segments": 0, "displacement": 0, "connect": 0}
    real_seg, real_disp, real_conn = es.read_segments, etabs_live.wall_height_and_top_displacement, etabs_live.connect

    def seg(*a):
        counts["segments"] += 1
        return real_seg(*a)

    def disp(*a):
        counts["displacement"] += 1
        return real_disp(*a)

    def conn():
        counts["connect"] += 1
        return real_conn()

    monkeypatch.setattr(es, "read_segments", seg)
    monkeypatch.setattr(etabs_live, "wall_height_and_top_displacement", disp)
    monkeypatch.setattr(etabs_live, "connect", conn)
    res = srv.design_pier("PX", str(tmp_path / "o"), r=4.86, drift_factor=4.131, combos=bench.COMBOS,
                          seismic_cases=["SDX", "SDY"], max_groups=3, project="Bench")
    assert res["found"]
    assert counts == {"segments": len(bench.STORIES), "displacement": 2, "connect": 1}


def test_a_shared_scope_reads_the_forces_table_once_for_all_piers(monkeypatch, tmp_path):
    rows = [{"story": "N1", "pier": p, "combo": "C1", "location": "Bottom", "p": -10.0 * (k + 1), "v2": 1.0, "v3": 0.0,
             "t": 0.0, "m2": 0.0, "m3": 5.0} for k, p in enumerate(["PA", "PB", "PA", "PC"])]
    calls = []

    def read(model, combos, piers=None):
        calls.append(piers)
        return [r for r in rows if not piers or r["pier"] in piers]

    monkeypatch.setattr(etabs_live, "connect", lambda: object())
    monkeypatch.setattr(etabs_live, "read_pier_forces", read)
    alone = srv.etabs_export_pier_forces(str(tmp_path / "alone.csv"), ["C1"], ["PA"])
    with srv._reads_scope(shared=True):
        a = srv.etabs_export_pier_forces(str(tmp_path / "a.csv"), ["C1"], ["PA"])
        b = srv.etabs_export_pier_forces(str(tmp_path / "b.csv"), ["C1"], ["PB"])
    assert calls == [["PA"], None]  # one read of the whole table inside the scope
    assert Path(tmp_path / "a.csv").read_bytes() == Path(tmp_path / "alone.csv").read_bytes()  # same rows, same order
    assert a["rows"] == alone["rows"] == 2 and b["rows"] == 1 and b["piers"] == ["PB"]


def test_the_biaxial_screen_agrees_with_the_full_check():
    walls = list(_walls().values())[:10]
    for scale, m2 in ((1.0, 1.0), (1.4, 30.0)):
        forces = [{**f, "m2": f["m2"] * m2} for f in _forces(scale)]
        sections = [json.dumps(w.section()) for w in walls]
        screened = core.biaxial_first_failures(sections, walls[0].material, forces, SIGNS)
        for w, first, alone in zip(walls, screened, [core.biaxial_first_failure(w, forces, SIGNS) for w in walls]):
            full = core.check_biaxial_signs(w, forces, SIGNS)
            failing = [i for i in range(len(forces)) if any(not full[sg]["checks"][i]["inside"] for sg in SIGNS)]
            assert first == alone == (failing[0] if failing else None)
            assert (first is None) == all(full[sg]["passes"] for sg in SIGNS)
