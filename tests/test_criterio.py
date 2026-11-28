"""Engineer's criterion (Proyecto_BIM) in the Python adapters.

The engine owns every number (see crates/placa-core/src/criterio.rs); these tests check the wiring:
the profile reaches each tool, "e060" reproduces today's answers exactly (golden files generated with
the engine before the criterion existed), and every result lists the criteria applied and its warnings.
"""

import json
from pathlib import Path

import pytest

from placaia import core, criterio as crit, dxf, etabs_section, runs
from placaia import mcp_server as srv
from placaia.model import Wall

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "fixtures" / "p1a" / "source"
CDB, XLSX = str(SOURCE / "P1A.CDB"), str(SOURCE / "diseno_P1A.xlsx")
GOLDEN = ROOT / "tests" / "golden"


def _golden(name: str) -> dict:
    return json.loads((GOLDEN / name).read_text(encoding="utf-8"))


def _same_keys(new, old, path=""):
    """Every key of the golden value is in `new` with the same value (new keys may exist)."""
    if isinstance(old, dict):
        assert isinstance(new, dict), path
        for k, v in old.items():
            assert k in new, f"{path}.{k} missing"
            _same_keys(new[k], v, f"{path}.{k}")
    elif isinstance(old, list):
        assert len(new) == len(old), path
        for i, (a, b) in enumerate(zip(new, old)):
            _same_keys(a, b, f"{path}[{i}]")
    else:
        assert new == old, f"{path}: {new!r} != {old!r}"


# ---- the profile and its parameters

def test_the_default_profile_is_the_engineers_and_unknown_ones_are_refused():
    assert crit.DEFAULT_CRITERIO == "ingeniero"
    assert crit.check("e060") == "e060"
    with pytest.raises(ValueError, match="criterio desconocido"):
        crit.check("aci")
    with pytest.raises(ValueError):
        core.design_shear(criterio="aci", vua=1, mua=1, mn=1, r=6, hm=1, lm=1, thickness=1, material={"fc": 210, "fy": 4200},
                          bar_area=0.71, layers=2, critical=None)


def test_crit_00_s5_cover_and_s4_spacing_list_come_from_the_engine():
    assert crit.cover("ingeniero") == 5.0 and crit.cover("e060") == 6.0
    assert crit.spacing_list("ingeniero") == [7.5, 10, 12.5, 15, 17.5, 20, 22.5, 25]
    assert crit.spacing_list("e060") == [10, 12.5, 15, 17.5, 20, 25]
    assert crit.min_shear_spacing("ingeniero") == 7.5 and crit.min_shear_spacing("e060") == 10.0


def test_crit_00_s4_areas_two_tables_and_the_catalogue():
    assert crit.bar_area('5/8"', "ingeniero", "predim") == 1.99
    assert crit.bar_area('5/8"', "ingeniero", "final") == pytest.approx(1.9793, abs=5e-5)
    assert crit.bar_area('1/2"', "ingeniero", "predim") == 1.27 and crit.bar_area('1/2"', "e060") == 1.29
    assert crit.bar_diameter('5/8"', "ingeniero") == 1.5875
    # 1 3/8" is not in the engineer's table: the catalogue area is used and the gap is reported.
    assert crit.bar_area('1 3/8"', "ingeniero", "final") == 10.06
    assert crit.outside_table(['1"', '1 3/8"'], "ingeniero") == ['1 3/8"']
    assert crit.table_warnings(['1 3/8"'], "ingeniero")[0]["criterio"] == "CRIT-00-§4.areas"
    assert crit.table_warnings(['1 3/8"'], "e060") == []


def test_crit_00_s6_redundant_wall_scales_every_force_through_the_engine():
    rows = [{"story": "N1", "pier": "P", "combo": "C", "location": "Bottom", "p": -100.0, "v2": 10.0, "v3": 2.0,
             "t": 1.0, "m2": 4.0, "m3": -50.0}]
    scaled = crit.apply_redundancy(rows, True)[0]
    assert (scaled["p"], scaled["v2"], scaled["v3"], scaled["m2"], scaled["m3"], scaled["t"]) == (-125.0, 12.5, 2.5, 5.0, -62.5, 1.25)
    assert scaled["story"] == "N1" and crit.apply_redundancy(rows, False) is rows
    assert crit.params()["factor_redundante"] == 1.25


def test_crit_03_s3_drawing_notation_labels():
    assert crit.spacing_label(17.5, "web") == "0.175" and crit.spacing_label(20, "web") == "0.20"
    assert crit.spacing_label(10, "tie") == ".10" and crit.tie_label(30) == ".30"


def test_registry_lists_every_criterion_with_source_status_and_no_verification_claim():
    reg = crit.registry()
    ids = [c["id"] for c in reg]
    assert len(ids) == len(set(ids)) and all(i.startswith("CRIT-0") for i in ids)
    assert all(not c["verificado"] and c["referencia"].startswith("Proyecto_BIM HACKATHON/criterios/") for c in reg)
    assert {c["estado"] for c in reg} == {"pendiente_de_confirmar", "verificar", "pendiente"}
    pending = {c["id"] for c in reg if not c["implementado"]}
    # What the engine does not decide is listed, never silently assumed.
    assert "CRIT-01-§1.combinacion-critica" not in pending  # applied with a standing pending warning
    assert "CRIT-03-§1.3-3" in pending and "CRIT-04-§1.retorno" in pending and "CRIT-02-§7" in pending


# ---- E.060 golden: exactly today's answers

def test_e060_engine_answers_are_bit_identical_to_the_baseline():
    gold, inp = _golden("e060_engine.json"), _golden("e060_inputs.json")
    s = inp["shear"]
    assert core.design_shear(criterio="e060", **s)["spacing"] == gold["shear_plain"]["spacing"]
    _same_keys(core.design_shear(criterio="e060", **s), gold["shear_plain"])
    _same_keys(core.design_shear(criterio="e060", **{**s, "critical": {"z_bottom": 12.0, "two_stories": 5.6, "base": None}}),
               gold["shear_critical"])
    _same_keys(core.design_shear(criterio="e060", **{**s, "vua": 8.0, "mua": 100.0, "mn": 400.0}), gold["shear_low"])
    c = inp["confinement"]
    _same_keys(core.design_confinement(criterio="e060", **c), gold["confinement"])
    _same_keys(core.design_confinement(criterio="e060", **{**c, "hx": 30.0, "db_long": 0.95}), gold["confinement_tight"])
    _same_keys(core.web_check(criterio="e060", **inp["web"]), gold["web"])
    # takeoff has no profile-dependent number: the engine only echoes the profile
    t = core.takeoff(criterio="e060", longitudinal_area=300.0, height=10.0, horizontal_length=6.0,
                     horizontal=[{"height": 10.0, "bar_area": 0.71, "spacing": 20.0, "layers": 2}],
                     cores=[{"kind": "special", "hoop_perimeter": 150.0, "crossties": 3, "crosstie_length": 25.0,
                             "bar_area": 0.71, "spacing": 10.0}], concrete_area=20000.0, waste=0.05)
    _same_keys(t, gold["takeoff"])
    assert t["criterio"] == "e060" and t["advertencias"] == []


def test_e060_boundary_answers_are_bit_identical_to_the_baseline():
    from placaia import csicol, etabs

    gold = _golden("e060_engine.json")
    wall = csicol.read_cdb(CDB)
    rows = [f for f in etabs.read_pier_forces(XLSX, pier="P1a") if f["story"] == "N1" and f["location"] == "Bottom"]
    for sign, key in (("as_exported", "boundary"), ("inverted", "boundary_inverted")):
        ends = core.check_boundaries(wall, rows, delta_u=21.24, hm=37.25, sign=sign, criterio="e060")
        _same_keys(ends, gold[key])
        assert all(e["criterio"] == "e060" and e["advertencias"] == [] and e["length_initial"] == e["length"] for e in ends)


def test_e060_tool_results_are_bit_identical_to_the_baseline():
    gold = _golden("e060_tools.json")

    def plain(block):  # the criterion block is new; every earlier key must be unchanged
        return {k: v for k, v in block.items() if k not in ("run_id", "fingerprint", "criterio")}

    cases = {
        "check_wall": srv.check_wall(CDB, XLSX, pier="P1a", sign="as_exported", criterio="e060"),
        "check_wall_inverted": srv.check_wall(CDB, XLSX, pier="P1a", sign="inverted", criterio="e060"),
        "check_wall_biaxial": srv.check_wall_biaxial(CDB, XLSX, pier="P1a", sign="as_exported", criterio="e060"),
        "design_shear": srv.design_shear(CDB, XLSX, story="N1", pier="P1a", sign="as_exported", hm=37.25, criterio="e060"),
        "design_shear_critical": srv.design_shear(CDB, XLSX, story="N1", pier="P1a", sign="as_exported", hm=37.25,
                                                  z_bottom_m=0.0, two_stories_m=5.6, base_story="N1", bar='1/2"', r=4.86,
                                                  criterio="e060"),
        "check_boundary_elements": srv.check_boundary_elements(CDB, XLSX, story="N1", delta_u=21.24, hm=37.25,
                                                               pier="P1a", sign="as_exported", criterio="e060"),
        "design_confinement": srv.design_confinement(b=30, h=80, db_long='3/4"', hx=10, tie='1/2"', fc=350, fy=4200,
                                                     criterio="e060"),
    }
    for name, result in cases.items():
        _same_keys(plain(result), gold[name], name)
        block = result["criterio"]
        assert block["perfil"] == "e060" and block["criterios"] == [] and block["pendientes"] == []


# ---- the engineer's profile through the tools

def test_tools_default_to_the_engineers_profile_and_list_the_criteria_applied():
    r = srv.design_shear(CDB, XLSX, story="N1", pier="P1a", sign="as_exported", hm=37.25)
    block = r["criterio"]
    assert block["perfil"] == "ingeniero" and block["redundante"] is False
    ids = {c["id"] for c in block["criterios"]}
    assert {"CRIT-03-§1.2-2", "CRIT-03-§1.s-final", "CRIT-00-§4.areas", "CRIT-00-§7.redondeo"} <= ids
    assert "CRIT-00-§6.redundante" not in ids
    assert all(not c["verificado"] for c in block["criterios"])
    assert {p["id"] for p in block["pendientes"]} >= {"CRIT-03-§1.3-3", "CRIT-03-§1.mua"}
    assert r["criterio"]["advertencias"] == [] or all(w["tipo"] in ("pendiente", "e060", "info") for w in block["advertencias"])
    assert r["alpha_c"] == 0.53 and r["spacing"] in crit.spacing_list("ingeniero") + [0.0]


def test_design_shear_engineer_vs_e060_follow_their_own_expressions():
    kw = dict(story="N1", pier="P1a", sign="as_exported", hm=37.25)
    ing = srv.design_shear(CDB, XLSX, criterio="ingeniero", **kw)
    old = srv.design_shear(CDB, XLSX, criterio="e060", **kw)
    assert ing["alpha_c"] == 0.53 and ing["vc"] != old["vc"]
    # CRIT-03-§1: Vc = 0.53·√f'c·b·d/1000 with b the web thickness and d = 0.8·Lm.
    assert ing["vc"] == pytest.approx(0.53 * 350 ** 0.5 * 0.8 * ing["acw_cm2"] / 1000, rel=1e-9)
    assert ing["amplification"] == pytest.approx(min(ing["mn"] / abs(ing["governing"]["m3"]), 6.0), rel=1e-9)
    assert ing["amplified"] is True


def test_check_wall_redundante_multiplies_the_demands_by_1_25():
    base = srv.check_wall(CDB, XLSX, pier="P1a", sign="inverted", criterio="ingeniero")
    red = srv.check_wall(CDB, XLSX, pier="P1a", sign="inverted", criterio="ingeniero", redundante=True)
    assert red["max_demand_capacity"] > base["max_demand_capacity"]
    assert red["criterio"]["redundante"] is True
    assert "CRIT-00-§6.redundante" in {c["id"] for c in red["criterio"]["criterios"]}
    assert "CRIT-00-§6.redundante" not in {c["id"] for c in base["criterio"]["criterios"]}
    # redundante is an input of the run, so its fingerprint differs
    assert red["fingerprint"] != base["fingerprint"]


def test_check_boundary_elements_under_the_engineers_profile_reports_c_and_warnings():
    r = srv.check_boundary_elements(CDB, XLSX, story="N1", delta_u=21.24, hm=37.25, pier="P1a", sign="as_exported")
    assert r["criterio"]["perfil"] == "ingeniero"
    ids = {c["id"] for c in r["criterio"]["criterios"]}
    assert {"CRIT-01-§2", "CRIT-01-§3a", "CRIT-01-§3b", "CRIT-01-§4.leb-inicial", "CRIT-02-§3"} <= ids
    for e in r["ends"]:
        assert e["criterio"] == "ingeniero"
        assert e["length"] % 5 == 0 and e["length"] >= e["length_initial"] - 1e-9  # CRIT-01-§4: up to 5 cm
        assert e["c_max_strain"] >= 0
    kinds = {w["criterio"] for w in r["criterio"]["advertencias"]}
    assert "CRIT-01-§4.leb-adoptada" in kinds and "CRIT-01-§2" in kinds
    assert all(w["tipo"] in ("pendiente", "e060", "info") for w in r["criterio"]["advertencias"])


def test_design_confinement_tool_profiles():
    ing = srv.design_confinement(b=30, h=80, db_long='3/4"', hx=10, tie='1/2"', fc=350, fy=4200)
    old = srv.design_confinement(b=30, h=80, db_long='3/4"', hx=10, tie='1/2"', fc=350, fy=4200, criterio="e060")
    assert ing["criterio"]["perfil"] == "ingeniero" and old["criterio"]["perfil"] == "e060"
    # so = 10 + (35 - 10)/3 = 18.33 without the 10-15 clamp; s from the list 7.5-25 (CRIT-03-§2)
    assert ing["so"] == pytest.approx(10 + 25 / 3) and old["so"] == 15.0
    assert ing["s"] in crit.spacing_list("ingeniero") + [5.0, 2.5]
    # CRIT-02-§4: 15 cm clear between restrained bars along the wall
    assert ing["hx_limit"] == pytest.approx(min(ing["hx_max"], 15 + 1.905))
    assert old["hx_limit"] == old["hx_max"]
    assert {c["id"] for c in ing["criterio"]["criterios"]} >= {"CRIT-03-§2.so-smax", "CRIT-03-§2.ash", "CRIT-02-§4.15cm"}


def test_the_run_registry_records_the_criteria_beside_the_articles():
    r = srv.design_shear(CDB, XLSX, story="N1", pier="P1a", sign="as_exported", hm=37.25)
    stored = runs.get(r["run_id"])
    codes = {a["code"] for a in stored["articles"]}
    assert "E060_2009.11.10" in codes and "CRIT-03-§1.2-2" in codes
    assert stored["inputs"]["criterio"] == "ingeniero" and stored["inputs"]["redundante"] is False
    crit_rows = [a for a in stored["articles"] if a["code"].startswith("CRIT-")]
    assert crit_rows and all(a["verified"] is False for a in crit_rows)
    old = srv.design_shear(CDB, XLSX, story="N1", pier="P1a", sign="as_exported", hm=37.25, criterio="e060")
    assert not [a for a in runs.get(old["run_id"])["articles"] if a["code"].startswith("CRIT-")]


# ---- sections built under a profile

LAYOUT = dict(core_bar='3/4"', core_length=40.0, core_spacing=12.5, web_bar='3/8"', web_spacing=17.5)
SEGMENTS = [etabs_section.Segment((0.0, 0.0), (300.0, 0.0), 30.0)]


def test_crit_00_s5_s4_a_section_uses_the_cover_and_final_areas_of_its_profile():
    ing = etabs_section.build_wall(SEGMENTS, 0.0, 34.3, 4200.0, etabs_section.Layout(**LAYOUT, cover=5.0, criterio="ingeniero"))
    old = etabs_section.build_wall(SEGMENTS, 0.0, 34.3, 4200.0, etabs_section.Layout(**LAYOUT, cover=6.0))
    assert ing.criterio == "ingeniero" and old.criterio == "e060"
    areas_ing = {b["designation"]: b["area"] for b in ing.bars}
    areas_old = {b["designation"]: b["area"] for b in old.bars}
    assert areas_ing['3/4"'] == pytest.approx(2.8502, abs=1e-3) and areas_old['3/4"'] == 2.84
    assert areas_ing['3/8"'] == pytest.approx(0.7126, abs=1e-3) and areas_old['3/8"'] == 0.71
    xs_ing, xs_old = sorted({b["x"] for b in ing.bars}), sorted({b["x"] for b in old.bars})
    assert xs_ing == [5.0, 25.0] and xs_old == [6.0, 24.0]  # concrete face to bar centre


def test_the_profile_travels_in_the_section_file(tmp_path):
    lay = etabs_section.Layout(**LAYOUT, cover=5.0, criterio="ingeniero")
    wall = etabs_section.build_wall(SEGMENTS, 0.0, 34.3, 4200.0, lay)
    path = etabs_section.save(wall, tmp_path / "s.json", {"stories": ["N1"], "layout": etabs_section.layout_dict(lay)})
    assert etabs_section.load(path).criterio == "ingeniero"
    assert etabs_section.source_layout(path).criterio == "ingeniero"
    web = etabs_section.web_vertical_steel(wall.webs, etabs_section.source_layout(path))
    assert web[0]["bar_area"] == pytest.approx(0.7126, abs=1e-3)
    old = etabs_section.save(etabs_section.build_wall(SEGMENTS, 0.0, 34.3, 4200.0, etabs_section.Layout(**LAYOUT)),
                             tmp_path / "e.json", {"stories": ["N1"]})
    assert "criterio" not in json.loads(old.read_text(encoding="utf-8")), "E.060 section files keep their layout"
    assert etabs_section.load(old).criterio == "e060"


def test_default_grids_follow_the_profile():
    ing = srv._layouts(None, None, "ingeniero")
    old = srv._layouts(None, None, "e060")
    assert {lay.cover for lay in ing} == {5.0} and {lay.cover for lay in old} == {6.0}
    assert {lay.web_spacing for lay in ing} == set(crit.spacing_list("ingeniero"))
    assert {lay.web_spacing for lay in old} == set(crit.spacing_list("e060"))
    assert {lay.criterio for lay in ing} == {"ingeniero"}
    # an explicit cover still wins
    assert {lay.cover for lay in srv._layouts(None, 7.0, "ingeniero")} == {7.0}


def test_vertical_web_minimum_is_0_0025_under_the_engineers_profile():
    kw = dict(vu=5.0, acw=30 * 150.0, thickness=30.0, material={"fc": 350.0, "fy": 4200.0},
              vertical={"bar_area": 0.71, "spacing": 25.0, "layers": 2})
    assert core.web_check(criterio="e060", **kw)["ok"] is True  # E.060 asks 0.0015 at low shear
    assert core.web_check(criterio="ingeniero", **kw)["ok"] is False  # the sheet asks 0.0025: 0.00189 fails


def test_dxf_notation_follows_the_sections_profile():
    import ezdxf  # noqa: F401

    def labels(criterio):
        wall = etabs_section.build_wall(SEGMENTS, 0.0, 34.3, 4200.0,
                                        etabs_section.Layout(**LAYOUT, cover=5.0 if criterio == "ingeniero" else 6.0,
                                                             criterio=criterio))
        ties = [{"bar": '3/8"', "spacing": 10.0, "crossties": [], "detail": "special"}] * len(wall.cores)
        doc = dxf.build_section(wall, "P", ties=ties)
        return [e.dxf.text for e in doc.modelspace().query("TEXT") if "Ø" in e.dxf.text]

    ing, old = labels("ingeniero"), labels("e060")
    assert any('1 []Ø3/8"@.10' in t for t in ing) and not any(" @ " in t for t in ing)
    assert any('[]Ø3/8" @ .10' in t for t in old)


def test_the_wall_object_carries_its_profile_through_diameter_swaps():
    w = Wall(rects=[], bars=[], material={}, criterio="ingeniero")
    assert w.with_diameters({}).criterio == "ingeniero"


# ---- the predimensioning sheet (P4A numbers of the repository)

def test_predim_nucleo_reproduces_the_p4a_sheet_through_python():
    r = core.predim_nucleo(fc=350, fy=4200, lm=180, em=30, hm=34.5, delta_u=4.6, pu=339.6, sigma_etabs_ton_m2=852,
                           rho_req=0.0051, rho_min=0.0025, web_bar_area=0.71, web_layers=2, as_borde=13.36)
    assert r["as_ext"] == pytest.approx(7.02) and (r["arreglo"]["n"], r["arreglo"]["barra"]) == (6, '5/8"')
    assert r["alma"]["s_final"] == 17.5 and r["alma"]["rho_v"] == pytest.approx(0.00270, abs=5e-6)
    assert r["c"] == pytest.approx(51.26, abs=0.01) and r["c_lim"] == pytest.approx(60.0)
    assert r["needs_by_displacement"] is False and r["needs_by_stress"] is True and r["needs_boundary"] is True
    assert r["leb_inicial"] == pytest.approx(33.26, abs=0.01) and r["leb_adoptada"] == 35.0
    assert r["rho_min_borde"] == pytest.approx(0.00713, abs=5e-6) and r["borde_cumple"] is True


# ---- command line and watch configuration

def test_cli_flags_reach_the_tools(monkeypatch, capsys):
    from placaia import cli

    seen = {}

    def fake(*args, **kw):
        seen.update(kw)
        return {"passes": True, "combinations": 1, "max_demand_capacity": 0.5, "failures": [], "run_id": "x",
                "criterio": crit.block(kw["criterio"], ("forces",), redundante=kw["redundante"])}

    monkeypatch.setattr(srv, "check_wall", fake)
    monkeypatch.setattr(srv, "read_wall", lambda *_: {"bars": {"x": 1}, "steel_area_cm2": 1.0, "fc_kg_cm2": 350.0})
    cli.main(["check", "--cdb", CDB, "--etabs", XLSX])
    assert (seen["criterio"], seen["redundante"]) == ("ingeniero", False)
    cli.main(["check", "--cdb", CDB, "--etabs", XLSX, "--criterio", "e060", "--redundante"])
    assert (seen["criterio"], seen["redundante"]) == ("e060", True)
    with pytest.raises(SystemExit):
        cli.main(["check", "--cdb", CDB, "--criterio", "aci"])


def test_watch_config_carries_the_profile():
    from placaia.live import WatchConfig

    base = {"r": 4.86, "drift_factor": 4.1, "combos": ["C1"], "seismic_cases": ["SX"]}
    assert WatchConfig.from_dict(base).design_kwargs()["criterio"] == "ingeniero"
    cfg = WatchConfig.from_dict({**base, "criterio": "e060", "redundante": True})
    assert (cfg.design_kwargs()["criterio"], cfg.design_kwargs()["redundante"]) == ("e060", True)
    assert cfg.digest() != WatchConfig.from_dict(base).digest()
    with pytest.raises(ValueError, match="criterio"):
        WatchConfig.from_dict({**base, "criterio": "aci"})


# ---- the report shows the criterion

def test_memoria_lists_the_criterion_its_warnings_and_the_criteria_among_the_unverified_articles(tmp_path):
    import openpyxl

    r = srv.export_memoria(str(tmp_path / "m.xlsx"), "P1A", CDB, XLSX, pier="P1a", story="N1", hm=37.25,
                           sign="as_exported", delta_u=21.24)
    wb = openpyxl.load_workbook(r["path"])
    summary = [[c.value for c in row] for row in wb["Resumen"].iter_rows()]
    flat = " | ".join(str(v) for row in summary for v in row if v is not None)
    assert "Criterio de diseño" in flat and "Criterio del ingeniero (Proyecto_BIM)" in flat
    assert "CRIT-03-§1.2-2" in flat and "Pendiente" in flat
    articles = " | ".join(str(c.value) for row in wb["Artículos"].iter_rows() for c in row if c.value is not None)
    assert "CRIT-01-§2" in articles and "E060_2009.11.10" in articles
    assert r["unverified_articles"] > 0
    old = srv.export_memoria(str(tmp_path / "e.xlsx"), "P1A", CDB, XLSX, pier="P1a", story="N1", hm=37.25,
                             sign="as_exported", delta_u=21.24, criterio="e060")
    plain = " | ".join(str(c.value) for row in openpyxl.load_workbook(old["path"])["Resumen"].iter_rows()
                       for c in row if c.value is not None)
    assert "CRIT-" not in plain


def test_crit_04_s2_the_pier_local_axis_2_is_the_sections_y_axis():
    # A wall running along plan Y in a pier whose local axis 2 points along plan Y (angle 90°) is vertical
    # in the section (y = local 2); the same wall with axis 2 along plan X is horizontal and must be rotated.
    seg = [etabs_section.Segment((0.0, 0.0), (0.0, 200.0), 30.0)]
    along2 = etabs_section.to_local(seg, 90.0)[0]
    assert abs(along2.b[1] - along2.a[1]) == pytest.approx(200.0) and along2.a[0] == along2.b[0]
    across = etabs_section.to_local(seg, 0.0)[0]
    assert abs(across.b[0] - across.a[0]) == pytest.approx(200.0) and across.a[1] == across.b[1]


def test_the_memoised_engine_calls_never_mix_the_profiles():
    from placaia import csicol, etabs

    wall = csicol.read_cdb(CDB)
    rows = [f for f in etabs.read_pier_forces(XLSX, pier="P1a") if f["story"] == "N1" and f["location"] == "Bottom"]
    core.clear_memo()
    kw = dict(delta_u=21.24, hm=37.25, sign="as_exported")
    old = core.check_boundaries(wall, rows, criterio="e060", **kw)
    ing = core.check_boundaries(wall, rows, criterio="ingeniero", **kw)
    assert [e["criterio"] for e in old] == ["e060"] * 2 and [e["criterio"] for e in ing] == ["ingeniero"] * 2
    assert core.check_boundaries(wall, rows, criterio="e060", **kw) == old
    red = core.check_boundaries(wall, crit.apply_redundancy(rows, True), criterio="ingeniero", **kw)
    assert red != ing


def test_repeated_warnings_of_one_rule_read_as_one_line_with_the_count():
    from placaia import criterio as crit
    w = lambda msg: {"criterio": "CRIT-01-§4.leb-adoptada", "tipo": "pendiente", "articulo": None, "mensaje": msg}
    out = crit.merge_warnings([w("Leb 37.1 cm"), w("Leb 36.1 cm")], [w("Leb 37.1 cm"), w("Leb 22.6 cm")])
    assert len(out) == 1 and out[0]["casos"] == 3
    assert out[0]["mensaje"] == "Leb 37.1 cm (y 2 casos similares más)"
