"""Basements (sótanos): the wall base is the first story above them, shear is not checked below it."""

from pathlib import Path

import pytest

from placaia import cli, etabs_live
from placaia import etabs_section as es
from placaia import mcp_server as srv
from placaia.etabs_section import Segment

STORIES = ["N1", "N2", "N3", "N4"]
RAW = {"N1": [0.0, 3.0], "N2": [3.0, 5.7], "N3": [5.7, 8.4], "N4": [8.4, 11.1]}


def test_rebase_measures_levels_from_the_top_of_the_last_basement():
    out = etabs_live.rebase_to_basements(RAW, 11.1, ["N1"])
    assert out["base_story"] == "N2" and out["basement_stories"] == ["N1"]
    assert out["stories_m"]["N1"] == pytest.approx([-3.0, 0.0])
    assert out["stories_m"]["N2"] == pytest.approx([0.0, 2.7])
    assert out["stories_m"]["N4"] == pytest.approx([5.4, 8.1])
    assert out["hm_m"] == pytest.approx(8.1)
    assert out["two_stories_m"] == pytest.approx(5.4)  # top of the 2nd story above the basements
    assert out["base_level_m"] == pytest.approx(3.0)


def test_rebase_without_basements_changes_nothing():
    out = etabs_live.rebase_to_basements(RAW, 11.1, [])
    assert out["stories_m"] == RAW and out["hm_m"] == 11.1 and out["base_story"] == "N1"
    assert out["two_stories_m"] == pytest.approx(5.7) and out["basement_stories"] == []


def test_rebase_ignores_basements_the_pier_does_not_reach():
    # the wall starts at N3: the building's basements N1-N2 are below it, the pier base stays its own bottom
    pier = {"N3": [0.0, 2.7], "N4": [2.7, 5.4]}
    out = etabs_live.rebase_to_basements(pier, 5.4, ["N1", "N2"])
    assert out["stories_m"] == pier and out["base_story"] == "N3" and out["basement_stories"] == []


def test_rebase_rejects_a_pier_made_only_of_basements():
    with pytest.raises(ValueError, match="sótanos"):
        etabs_live.rebase_to_basements({"N1": [0.0, 3.0], "N2": [3.0, 5.7]}, 5.7, ["N1", "N2"])


def test_relative_peak_subtracts_the_base_level_displacement_step_by_step():
    top = {"J1": {("Max", 1): 3.0, ("Min", 1): -2.0}, "J2": {("Max", 1): 2.5, ("Min", 1): -1.0}}
    base = {"B1": {("Max", 1): 1.0, ("Min", 1): -0.5}, "B2": {("Max", 1): 1.0, ("Min", 1): -0.5}}
    peak, at = etabs_live.relative_peak(top, base)
    assert peak == pytest.approx(2.0) and at["joint"] == "J1"
    # no joint at the base level: the displacement stays the absolute one
    assert etabs_live.relative_peak(top, {})[0] == pytest.approx(3.0)


class FakeModel:
    def GetModelFilename(self, full):
        return "fake.EDB"


@pytest.fixture
def fake_etabs(monkeypatch, tmp_path):
    rows = ["Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3"]
    for k, st in enumerate(STORIES):
        scale = len(STORIES) - k
        for combo, sgn in (("Comb1", 1), ("Comb2 Max", 1), ("Comb2 Min", -1)):
            for loc in ("Top", "Bottom"):
                rows.append(f"{st},PX,{combo},{loc},{-60 * scale},{sgn * 12 * scale},1,0,{sgn * 2},{sgn * 45 * scale}")

    def export(out_path, combos, piers=None):
        Path(out_path).write_text("\n".join(rows) + "\n", encoding="utf-8")
        return {"path": out_path, "rows": len(rows) - 1}

    def displacement(model, pier, output, basements=0):
        basement_names = STORIES[:basements]
        if basements >= len(STORIES):
            raise ValueError("el pier no tiene pisos sobre los sótanos")
        return {"output": output, "axis_angle": 90.0, "top_elastic_displacement_cm": 1.0,
                **etabs_live.rebase_to_basements(RAW, 11.1, basement_names)}

    monkeypatch.setattr(srv, "etabs_export_pier_forces", export)
    monkeypatch.setattr(etabs_live, "connect", lambda: FakeModel())
    monkeypatch.setattr(etabs_live, "wall_height_and_top_displacement", displacement)
    monkeypatch.setattr(es, "read_segments", lambda model, pier, story: ([Segment((0, 0), (0, 300), 25)], 90.0, 20.6))
    return tmp_path


def _design(tmp, **kw):
    return srv.design_pier("PX", str(tmp / "out"), r=4.86, drift_factor=4.131, combos=["Comb1", "Comb2"],
                           seismic_cases=["SDX"], **{"max_groups": 2, **kw})


def test_without_basements_the_base_is_the_first_story(fake_etabs):
    res = _design(fake_etabs)
    assert "basements" not in res and res["base_story"] == "N1" and res["hm_m"] == pytest.approx(11.1)
    assert all(not x.get("basement") for g in res["groups"] for x in g["shear"])


def test_basement_stories_are_not_checked_for_shear(fake_etabs):
    res = _design(fake_etabs, basements=1)
    assert res["basements"] == 1 and res["base_story"] == "N2"
    assert res["basement_stories"] == ["N1"]
    assert res["hm_m"] == pytest.approx(8.1) and res["two_stories_m"] == pytest.approx(5.4)
    assert res["levels_m"]["N2"] == pytest.approx([0.0, 2.7])
    shear = {x["story"]: x for g in res["groups"] for x in g["shear"]}
    assert set(shear) == set(STORIES)
    n1 = shear["N1"]
    assert n1["basement"] is True and "sótano" in n1["status"] and n1["ok"] is True and n1["spacing"] == 0.0
    assert all(not shear[s].get("basement") and shear[s]["spacing"] > 0 for s in ("N2", "N3", "N4"))
    # the first superstructure story is the amplification base
    assert shear["N2"]["amplification"] is not None
    for g in res["groups"]:
        assert g["flexure_ok"] and g["shear_ok"] and Path(g["dxf"]).exists() and Path(g["memoria"]).exists()


def test_a_group_of_only_basements_keeps_its_flexure_design(fake_etabs, monkeypatch):
    real = srv.group_pier_stories

    def split(*args, **kw):  # the basement alone, then the superstructure
        out = real(*args, **kw)
        return {**out, "groups": [{**out["groups"][0], "stories": ["N1"]},
                                  {**out["groups"][0], "stories": ["N2", "N3", "N4"]}]}

    monkeypatch.setattr(srv, "group_pier_stories", split)
    res = _design(fake_etabs, basements=1)
    only, above = res["groups"]
    assert only["stories"] == ["N1"] and only["found"] and only["flexure_ok"]
    assert only["shear_ok"] and "sótano" in only["shear_note"] and Path(only["memoria"]).exists()
    assert [x["basement"] for x in only["shear"]] == [True]
    assert above["shear_ok"] and above["shear_note"] is None and res["found"]


def test_basements_must_leave_stories_above(fake_etabs):
    with pytest.raises(ValueError, match="sótanos"):
        _design(fake_etabs, basements=4)
    with pytest.raises(ValueError, match="sótanos"):
        _design(fake_etabs, basements=-1)


def test_cli_passes_basements(fake_etabs, capsys):
    out = fake_etabs / "cli"
    code = cli.main(["design", "--pier", "PX", "--out", str(out), "--r", "4.86", "--drift", "4.131",
                     "--combos", "Comb1,Comb2", "--seismic", "SDX", "--basements", "1", "--json"])
    assert code == 0
    import json
    res = json.loads(capsys.readouterr().out)
    assert res["basements"] == 1 and res["base_story"] == "N2"


def test_watch_config_carries_basements():
    from placaia import live

    base = {"r": 4.86, "drift_factor": 4.131, "combos": ["C1"], "seismic_cases": ["SDX"]}
    assert "basements" not in live.WatchConfig.from_dict(base).design_kwargs()
    cfg = live.WatchConfig.from_dict({**base, "basements": 2})
    assert cfg.design_kwargs()["basements"] == 2 and cfg.digest() != live.WatchConfig.from_dict(base).digest()
    with pytest.raises(ValueError, match="sótanos|basements"):
        live.WatchConfig.from_dict({**base, "basements": -1})
