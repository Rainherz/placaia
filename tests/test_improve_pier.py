"""Improving a designed pier: alternatives are generated and evaluated only through the engine
(design_pier / design_shear), compared in a deterministic ranking, and never applied to ETABS."""

import copy
import json
from pathlib import Path

import pytest

from placaia import improve
from placaia import mcp_server as srv
from test_design_pier import LEVELS, STORIES, fake_etabs  # noqa: F401  (fixture: ETABS simulated)


# --- pure bookkeeping ---------------------------------------------------------------------------


def group(stories, kg, dc=0.5, bi=0.6, shear_ok=True, found=True, bar='3/4"', spacing=15.0):
    if not found:
        return {"stories": stories, "found": False, "reason": "sin armado", "boundary_needed_cm": 0.0}
    return {"stories": stories, "found": True, "title": "-".join(stories), "section": f"{stories[0]}.json",
            "dxf": f"{stories[0]}.dxf", "memoria": f"{stories[0]}.xlsx",
            "layout": {"core_bar": bar, "core_length": 60.0, "core_spacing": 10.0, "web_bar": '3/8"', "web_spacing": 20.0},
            "max_demand_capacity": {"as_exported": dc, "inverted": dc - 0.1},
            "biaxial_demand_capacity": {"as_exported": bi, "inverted": bi - 0.1},
            "flexure_ok": True, "biaxial_ok": True, "shear_ok": shear_ok, "cores_failing_hx": [],
            "shear": [{"story": s, "bar": '3/8"', "spacing": spacing, "ok": shear_ok} for s in stories],
            "steel": {"total_kg": kg}}


def design(groups, complete=True):
    found = [g for g in groups if g["found"]]
    return {"pier": "PX", "found": len(found) == len(groups), "complete": complete,
            "steel_total_kg": sum(g["steel"]["total_kg"] for g in found), "groups": groups}


def test_summary_takes_the_worst_ratio_of_every_group_sign_and_check():
    d = design([group(["N1", "N2"], 100.0, dc=0.5, bi=0.7), group(["N3"], 50.0, dc=0.9, bi=0.6)])
    s = improve.summarise(d)
    assert s == {"found": True, "complete": True, "shear_ok": True, "steel_total_kg": 150.0, "max_demand_capacity": 0.9}


def test_summary_of_a_failed_or_shear_failing_design():
    assert improve.summarise(design([group(["N1"], 0, found=False)], complete=False))["shear_ok"] is False
    assert improve.summarise(design([group(["N1"], 80.0, shear_ok=False)], complete=False))["shear_ok"] is False


def test_ranking_puts_complete_then_shear_ok_then_steel_then_ratio_and_ties_keep_the_current_design_first():
    mk = lambda i, kg, dc=0.5, complete=True, shear=True: {  # noqa: E731
        "id": i, "summary": {"complete": complete, "shear_ok": shear, "steel_total_kg": kg, "max_demand_capacity": dc}}
    entries = [mk("b", 90.0), mk("actual", 100.0), mk("c", 80.0, complete=False), mk("a", 90.0, dc=0.4),
               mk("d", 70.0, shear=False), mk("e", 100.0)]
    assert improve.rank(entries) == ["a", "b", "actual", "e", "d", "c"]


def test_extended_grid_is_the_union_of_the_default_and_the_extended_values():
    g = improve.union_grid({"core_bars": ['1/2"', '1"'], "core_lengths": [30, 60]},
                           {"core_bars": ['1"', '1 3/8"'], "core_lengths": [60, 250]})
    assert g["core_lengths"] == [30, 60, 250]
    assert g["core_bars"] == ['1/2"', '1"', '1 3/8"']  # the default order first, new values after


def test_signature_ignores_files_and_ids_but_sees_layout_and_shear():
    a = design([group(["N1", "N2"], 100.0)])
    b = copy.deepcopy(a)
    b["groups"][0]["section"] = "otro/dir/N1.json"
    assert improve.signature(a) == improve.signature(b)
    c = copy.deepcopy(a)
    c["groups"][0]["shear"][0]["spacing"] = 12.5
    assert improve.signature(a) != improve.signature(c)


# --- the tool, with design_pier stubbed (the engine itself is covered by the end-to-end test) ---


@pytest.fixture
def stub(monkeypatch, tmp_path):
    calls = []

    def fake(pier, out_dir, **kw):
        calls.append({"out_dir": out_dir, **kw})
        g, mua, grid = kw["max_groups"], kw["mua_at"], kw.get("grid")
        kg = {2: 120.0, 3: 100.0, 4: 100.0}[g] - (10.0 if grid else 0.0) + (5.0 if mua == "critical_max" else 0.0)
        stories = [["N1", "N2"], ["N3", "N4"]] if g == 2 else [["N1"], ["N2", "N3"], ["N4"]]
        if g == 4:
            stories = [["N1"], ["N2"], ["N3"], ["N4"]]
        gs = [group(s, kg / len(stories), spacing=15.0 if mua == "base" else 12.5) for s in stories]
        d = design(gs)
        d.update(pier=pier, run_id=f"run-{len(calls)}", hm_m=11.1, delta_u_cm=4.1, seismic_case="SDX")
        for x in gs:
            Path(out_dir).mkdir(parents=True, exist_ok=True)
        return d

    monkeypatch.setattr(srv, "design_pier", fake)
    return calls


def request(tmp_path, **kw):
    return dict(pier="PX", out_dir=str(tmp_path / "out"), r=4.86, drift_factor=4.131, combos=["Comb1"],
                seismic_cases=["SDX"], **kw)


def test_improve_generates_the_engine_alternatives_and_ranks_them(stub, tmp_path):
    res = srv.improve_pier(**request(tmp_path, max_groups=2))
    by_id = {a["id"]: a for a in res["alternatives"]}
    assert set(by_id) == {"groups_3", "groups_4", "grid", "mua_critical_max"}
    assert res["baseline"]["id"] == "actual" and res["baseline"]["steel_total_kg"] == 120.0
    # more groups / extended grid use the engineer's own Mua; the other Mua criterion changes only the Mua
    ours = [c for c in stub if c["max_groups"] == 3 and not c.get("grid")][0]
    assert ours["mua_at"] == "base"
    assert by_id["groups_3"]["steel_total_kg"] == 100.0 and by_id["groups_3"]["delta_steel_kg"] == -20.0
    assert by_id["grid"]["delta_steel_kg"] == -10.0 and by_id["grid"]["requires_engineer_decision"] is False
    assert by_id["grid"]["changes"] and "grilla" in by_id["grid"]["changes"][0]
    assert by_id["groups_3"]["changes"] == ["De 2 a 3 grupos de pisos"]
    # ranking: cheapest complete first; the baseline is part of it
    assert res["ranking"][0] in ("groups_3", "groups_4") and "actual" in res["ranking"]
    assert [a["rank"] for a in sorted(res["alternatives"], key=lambda a: a["rank"])] == sorted(a["rank"] for a in res["alternatives"])
    # files of every alternative for the review
    assert by_id["groups_3"]["files"]["sections"] == ["N1.json", "N2.json", "N4.json"]
    assert by_id["groups_3"]["design"]["groups"][0]["section"] == "N1.json"


def test_every_alternative_leaves_its_design_on_disk_and_says_which_mua_it_used(stub, tmp_path):
    res = srv.improve_pier(**request(tmp_path, max_groups=2))
    for e in [res["baseline"], *res["alternatives"]]:
        saved = json.loads(Path(e["design_file"]).read_text(encoding="utf-8"))
        assert saved["steel_total_kg"] == e["steel_total_kg"] and saved["pier"] == "PX"
    by_id = {a["id"]: a for a in res["alternatives"]}
    assert by_id["mua_critical_max"]["mua_at"] == "critical_max" and by_id["groups_3"]["mua_at"] == "base"
    assert res["baseline"]["mua_at"] == "base"


def test_both_mua_criteria_are_shown_side_by_side_and_never_chosen(stub, tmp_path):
    res = srv.improve_pier(**request(tmp_path, max_groups=2))
    mua = {a["id"]: a for a in res["alternatives"]}["mua_critical_max"]
    assert mua["requires_engineer_decision"] is True and mua["decision"] == "mua_criterion"
    assert "ingeniero" in mua["note"] and "Mua" in mua["changes"][0]
    assert res["suggested"] not in ("mua_critical_max", "actual") and res["suggested"] is not None
    # starting from critical_max the other criterion offered is "base"
    res2 = srv.improve_pier(**request(tmp_path, max_groups=2, mua_at="critical_max"))
    assert {a["id"] for a in res2["alternatives"]} >= {"mua_base"}
    assert "mua_critical_max" not in {a["id"] for a in res2["alternatives"]}


def test_a_suggestion_is_never_one_that_needs_the_engineers_decision(stub, tmp_path, monkeypatch):
    cheaper_mua = srv.design_pier

    def only_mua_better(pier, out_dir, **kw):
        d = cheaper_mua(pier, out_dir, **kw)
        if kw["mua_at"] == "critical_max":
            d = {**d, "steel_total_kg": 1.0, "groups": [{**g, "steel": {"total_kg": 0.5}} for g in d["groups"]]}
        elif kw["max_groups"] > 2 or kw.get("grid"):
            d = {**d, "steel_total_kg": 500.0, "groups": [{**g, "steel": {"total_kg": 100.0}} for g in d["groups"]]}
        return d

    monkeypatch.setattr(srv, "design_pier", only_mua_better)
    res = srv.improve_pier(**request(tmp_path, max_groups=2))
    assert res["ranking"][0] == "mua_critical_max"  # it is the cheapest...
    assert res["suggested"] is None  # ...but only the engineer may choose it


def test_identical_alternatives_are_reported_not_listed(stub, tmp_path, monkeypatch):
    same = srv.design_pier

    def collapse(pier, out_dir, **kw):
        return same(pier, out_dir, **{**kw, "max_groups": 2}) if kw["max_groups"] > 2 else same(pier, out_dir, **kw)

    monkeypatch.setattr(srv, "design_pier", collapse)
    res = srv.improve_pier(**request(tmp_path, max_groups=2))
    ids = {a["id"] for a in res["alternatives"]}
    assert "groups_3" not in ids and "groups_4" not in ids
    assert any("3" in n and "mismo" in n for n in res["notes"])


def test_alternatives_with_at_least_the_baseline_groups_are_not_generated(stub, tmp_path):
    res = srv.improve_pier(**request(tmp_path, max_groups=3))
    assert {a["id"] for a in res["alternatives"]} == {"groups_4", "grid", "mua_critical_max"}


def test_results_are_deterministic(stub, tmp_path):
    def clean(r):
        return json.loads(json.dumps(r, sort_keys=True), object_hook=lambda d: {k: v for k, v in d.items()
                                                                                if k not in ("run_id", "out_dir", "section", "dxf", "memoria", "sections")})

    a = srv.improve_pier(**request(tmp_path, max_groups=2))
    b = srv.improve_pier(**request(tmp_path, max_groups=2))
    assert clean(a) == clean(b)


def test_a_baseline_file_is_reused_instead_of_designing_again(stub, tmp_path):
    base = design([group(["N1", "N2"], 60.0), group(["N3", "N4"], 60.0)])
    (tmp_path / "PX_forces.csv").write_text("Story,Pier\n", encoding="utf-8")
    base.update(pier="PX", levels_m=LEVELS, two_stories_m=5.7, hm_m=11.1, run_id="r0",
                forces=str(tmp_path / "PX_forces.csv"))
    path = tmp_path / "resultado_design.json"
    path.write_text(json.dumps(base), encoding="utf-8")
    res = srv.improve_pier(**request(tmp_path, max_groups=2), baseline_path=str(path))
    assert res["baseline"]["steel_total_kg"] == 120.0 and res["baseline"]["run_id"] == "r0"
    assert res["baseline"]["design_file"] == str(path)
    assert not any(c["max_groups"] == 2 and not c.get("grid") and c["mua_at"] == "base" for c in stub)
    other = tmp_path / "otra.json"  # another pier's file is never trusted
    other.write_text(json.dumps({**base, "pier": "OTRA"}), encoding="utf-8")
    res = srv.improve_pier(**request(tmp_path, max_groups=2), baseline_path=str(other))
    assert any(c["max_groups"] == 2 and not c.get("grid") and c["mua_at"] == "base" for c in stub)
    assert res["baseline"]["steel_total_kg"] == 120.0


# --- the engine end to end ------------------------------------------------------------------------


def test_design_pier_reports_the_levels_the_improvement_needs(fake_etabs):
    res = srv.design_pier("PX", str(fake_etabs / "out"), r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"],
                          seismic_cases=["SDX"], max_groups=2)
    assert res["levels_m"] == LEVELS and res["two_stories_m"] == 5.7
    assert res["base_story"] == "N1"


def test_thicker_web_enlarges_the_shear_area_and_the_maximum_strength(fake_etabs):
    res = srv.design_pier("PX", str(fake_etabs / "base"), r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"],
                          seismic_cases=["SDX"], max_groups=2)
    g = res["groups"][0]
    kw = dict(story=g["stories"][0], hm=11.1, pier="PX", r=4.86, z_bottom_m=0.0, two_stories_m=5.7)
    now = srv._shear_design(g["section"], res["forces"], **kw)
    thick = srv._shear_design(g["section"], res["forces"], web_extra_cm=5.0, **kw)
    assert thick["acw_cm2"] == pytest.approx(now["acw_cm2"] * 30 / 25)
    assert srv.design_shear(g["section"], res["forces"], **kw)["acw_cm2"] == pytest.approx(now["acw_cm2"])
    assert thick["vc"] > now["vc"]


@pytest.fixture
def heavy_shear(fake_etabs, monkeypatch):
    """Same wall, but with a shear the 25 cm web cannot carry (Vn max, E.060 11.10.3) and a flexure it can."""
    rows = ["Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3"]
    for k, st in enumerate(STORIES):
        scale = len(STORIES) - k
        for combo, sgn in (("Comb1", 1), ("Comb2 Max", 1), ("Comb2 Min", -1)):
            for loc in ("Top", "Bottom"):
                rows.append(f"{st},PX,{combo},{loc},{-60 * scale},{sgn * 62 * scale},1,0,{sgn * 2},{sgn * 45 * scale}")

    def export(out_path, combos, piers=None):
        Path(out_path).write_text("\n".join(rows) + "\n", encoding="utf-8")
        return {"path": out_path, "rows": len(rows) - 1}

    monkeypatch.setattr(srv, "etabs_export_pier_forces", export)
    return fake_etabs


def test_a_shear_over_the_maximum_strength_suggests_the_thickness_the_engine_accepts(heavy_shear):
    base = srv.design_pier("PX", str(heavy_shear / "base"), r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"],
                           seismic_cases=["SDX"], max_groups=2)
    assert improve.summarise(base)["shear_ok"] is False
    sc = srv._section_change(base, "PX", 4.86, "base")
    assert sc["found"] is True and sc["requires_engineer_decision"] is True and sc["applied"] is False
    assert sc["decision"] == "section_change" and sc["step_cm"] == 5
    g = sc["groups"][0]
    assert g["current_thickness_cm"] == 25.0 and g["needed_thickness_cm"] > 25.0
    assert g["needed_thickness_cm"] % 5 == 0
    # the engine accepts that thickness and rejects one step less
    grp = next(x for x in base["groups"] if x["stories"] == g["stories"])
    kw = dict(hm=base["hm_m"], pier="PX", r=4.86, two_stories_m=base["two_stories_m"], base_story=base["base_story"],
              base_cdb_path=base["groups"][0]["section"])

    def within(extra):
        return [srv._shear_design(grp["section"], base["forces"], story=s, z_bottom_m=base["levels_m"][s][0],
                                  web_extra_cm=extra, **kw)["within_max_strength"] for s in g["failing_stories"]]

    assert all(within(g["needed_thickness_cm"] - 25.0))
    assert not all(within(g["needed_thickness_cm"] - 25.0 - 5.0))
    assert "ETABS" in sc["note"]


def test_no_section_change_when_shear_is_within_the_maximum_strength(fake_etabs):
    base = srv.design_pier("PX", str(fake_etabs / "base"), r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"],
                           seismic_cases=["SDX"], max_groups=2)
    assert improve.summarise(base)["shear_ok"] is True
    assert srv._section_change(base, "PX", 4.86, "base") is None


def test_improve_pier_end_to_end_with_the_engine_never_ranks_a_section_change(heavy_shear, monkeypatch):
    monkeypatch.setattr(srv, "IMPROVE_GROUPS", (3,))
    monkeypatch.setattr(srv, "EXTENDED_GRID", {"core_lengths": [60]})  # keep the search small: the logic is what is tested
    res = srv.improve_pier(pier="PX", out_dir=str(heavy_shear / "mejora"), r=4.86, drift_factor=4.131,
                           combos=["Comb1", "Comb2"], seismic_cases=["SDX"], max_groups=2)
    assert res["baseline"]["shear_ok"] is False and res["section_change"]["found"] is True
    assert {a["kind"] for a in res["alternatives"]} <= {"groups", "grid", "mua"}
    assert Path(res["baseline"]["design"]["groups"][0]["dxf"]).exists()
    assert all(Path(f).exists() for a in res["alternatives"] for f in a["files"]["sections"])
    assert res["ranking"] == sorted(res["ranking"], key=lambda i: ({a["id"]: a for a in [res["baseline"], *res["alternatives"]]}[i]["rank"]))
