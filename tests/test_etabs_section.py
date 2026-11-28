"""Wall sections built from ETABS wall panels: exact geometry for known L/T/rectangular shapes,
bar layout from the engineer's parameters, and a section file every engine tool can read."""

import json

import pytest

from placaia import etabs_section as es
from placaia import mcp_server as srv
from placaia.etabs_section import Layout, Segment

LAYOUT = Layout(core_bar='3/4"', core_length=60, core_spacing=15, web_bar='3/8"', web_spacing=20, cover=6)


def test_meshed_panels_merge_into_one_wall_and_a_rectangle_is_exact():
    panels = [Segment((0, 0), (0, 100), 25), Segment((0, 100), (0, 200), 25), Segment((0, 300), (0, 200), 25)]
    assert es.merge(panels) == [Segment((0, 0), (0, 300), 25)]
    wall = es.build_wall(panels, axis_angle=0, fc_mpa=20.59, fy_kg_cm2=4200, layout=LAYOUT)
    # axis 0°: local 2 = global X, so a wall along global Y lies across the section (x).
    assert wall.rects == [{"x": 0.0, "y": 0.0, "w": 300.0, "h": 25.0}]
    assert wall.material == {"fc": pytest.approx(210.0, abs=0.1), "fy": 4200}


def test_axis_angle_puts_the_wall_length_along_section_y():
    wall = es.build_wall([Segment((0, 0), (0, 300), 25)], axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    assert wall.rects == [{"x": 0.0, "y": 0.0, "w": 25.0, "h": 300.0}]
    assert wall.web == 25.0
    assert sorted(wall.polygon) == [(0, 0), (0, 300), (25, 0), (25, 300)]


def test_l_corner_is_filled_once():
    segs = [Segment((0, 0), (0, 300), 30), Segment((0, 0), (200, 0), 30)]
    wall = es.build_wall(segs, axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    assert wall.concrete_area == pytest.approx(30 * 315 + 30 * 215 - 30 * 30)
    assert len(wall.polygon) == 6


def test_t_joint_does_not_double_count_the_flange():
    segs = [Segment((-150, 0), (150, 0), 25), Segment((0, 0), (0, 400), 30)]
    wall = es.build_wall(segs, axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    assert wall.concrete_area == pytest.approx(300 * 25 + 30 * (400 - 12.5))
    assert len(wall.polygon) == 8


def test_non_orthogonal_walls_are_refused():
    with pytest.raises(ValueError, match="ortogonal"):
        es.merge([Segment((0, 0), (100, 50), 25)])


def test_bars_follow_the_layout_with_cores_at_ends_and_no_duplicates_at_joints():
    wall = es.build_wall([Segment((0, 0), (0, 300), 25)], axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    ys = sorted({b["y"] for b in wall.bars})
    assert ys[0] == 6 and ys[-1] == 294  # cover to bar centre
    assert all(b["x"] in (6.0, 19.0) for b in wall.bars)  # two layers
    core = [b for b in wall.bars if b["designation"] == '3/4"']
    assert all(b["y"] <= 60 or b["y"] >= 240 for b in core)
    assert max(b - a for a, b in zip(ys, ys[1:])) <= 20 + 1e-9

    corner = es.build_wall([Segment((0, 0), (0, 300), 30), Segment((0, 0), (200, 0), 30)],
                           axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    pts = [(b["x"], b["y"]) for b in corner.bars]
    assert len(pts) == len(set(pts))
    near = [p for p in pts for q in pts if p < q and abs(p[0] - q[0]) + abs(p[1] - q[1]) < 7.5]
    assert not near


def test_cover_larger_than_half_the_thickness_is_refused():
    with pytest.raises(ValueError, match="recubrimiento"):
        es.place_bars([Segment((0, 0), (0, 300), 10)], LAYOUT)


def test_unknown_diameter_is_refused():
    with pytest.raises(ValueError, match="diámetro"):
        Layout('7/8"', 60, 15, '3/8"', 20)


def test_section_file_feeds_every_engine_tool(tmp_path):
    wall = es.build_wall([Segment((0, 0), (0, 300), 25)], axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    path = es.save(wall, tmp_path / "w.json", source={"pier": "PX", "story": "N1"})
    loaded = es.load(path)
    assert loaded.rects == wall.rects and loaded.bars == wall.bars and loaded.web == 25.0

    forces = tmp_path / "f.csv"
    forces.write_text("Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3\n"
                      "N1,PX,Comb1,Bottom,-50,5,0,0,0,20\n", encoding="utf-8")
    r = srv.check_wall(str(path), str(forces), pier="PX")
    assert r["passes"] is True and r["combinations"] == 1 and 0 < r["max_demand_capacity"] < 1
    assert srv.read_wall(str(path))["steel_area_cm2"] == pytest.approx(wall.steel_area, abs=0.01)


def test_check_wall_covers_only_the_story_group_of_the_section(tmp_path):
    wall = es.build_wall([Segment((0, 0), (0, 300), 25)], axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    path = str(es.save(wall, tmp_path / "w.json", source={"pier": "PX", "story": "N1", "stories": ["N1", "N2"]}))
    forces = tmp_path / "f.csv"
    forces.write_text("Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3\n"
                      "N1,PX,Comb1,Bottom,-50,5,0,0,0,20\n"
                      "N2,PX,Comb1,Bottom,-40,5,0,0,0,15\n"
                      "N3,PX,Comb1,Bottom,-9000,5,0,0,0,9000\n", encoding="utf-8")
    r = srv.check_wall(path, str(forces), pier="PX")
    assert r["stories"] == ["N1", "N2"] and r["combinations"] == 2 and r["passes"] is True
    assert srv.check_wall(path, str(forces), pier="PX", stories=["N2"])["stories"] == ["N2"]
    with pytest.raises(ValueError, match="no para"):
        srv.check_wall(path, str(forces), pier="PX", stories=["N3"])


def test_cdb_sections_keep_checking_every_story_unless_filtered():
    from pathlib import Path

    src = Path(__file__).resolve().parents[1] / "fixtures" / "p1a" / "source"
    cdb, xlsx = str(src / "P1A.CDB"), str(src / "diseno_P1A.xlsx")
    assert srv.check_wall(cdb, xlsx, pier="P1a")["combinations"] == 90
    only = srv.check_wall(cdb, xlsx, pier="P1a", stories=["N1"])
    assert only["stories"] == ["N1"] and only["combinations"] == 18


def test_a_story_group_with_different_geometry_is_refused():
    a = ([Segment((0, 0), (0, 300), 25)], 90.0, 21.0)
    es.require_same(*a, ([Segment((0, 0), (0, 150), 25), Segment((0, 150), (0, 300), 25)], 90.0, 21.0), "N1", "N2")
    with pytest.raises(ValueError, match="difiere"):
        es.require_same(*a, ([Segment((0, 0), (0, 300), 20)], 90.0, 21.0), "N1", "N4")


@pytest.mark.usefixtures("e060_profile")
def test_shear_tool_limits_amplification_to_the_critical_height(tmp_path):
    wall = es.build_wall([Segment((0, 0), (0, 600), 30)], axis_angle=90, fc_mpa=34.3, fy_kg_cm2=4200, layout=LAYOUT)
    path = str(es.save(wall, tmp_path / "w.json", source={"pier": "PX", "story": "N1", "stories": ["N1", "N3"]}))
    forces = tmp_path / "f.csv"
    forces.write_text("Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3\n"
                      "N1,PX,Comb1,Bottom,-300,80,0,0,0,400\n"
                      "N3,PX,Comb1,Bottom,-200,60,0,0,0,150\n", encoding="utf-8")
    base = srv.design_shear(path, str(forces), story="N1", hm=20, pier="PX", r=4.86, z_bottom_m=0.0, two_stories_m=5.5)
    high = srv.design_shear(path, str(forces), story="N3", hm=20, pier="PX", r=4.86, z_bottom_m=11.0, two_stories_m=5.5)
    assert base["amplified"] and base["amplification"] > 1 and base["critical_height"] == pytest.approx(6.0)
    assert not high["amplified"] and high["amplification"] == 1.0 and high["vu"] == pytest.approx(60.0)
    legacy = srv.design_shear(path, str(forces), story="N3", hm=20, pier="PX", r=4.86)
    assert legacy["amplified"] and legacy["vu"] > 60.0


def test_cores_are_stored_and_drawn_with_ties_callouts_and_level_title(tmp_path):
    import ezdxf

    from placaia import dxf

    segs = [Segment((0, 0), (0, 300), 30), Segment((0, 0), (200, 0), 30)]
    wall = es.build_wall(segs, axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    assert len(wall.cores) == 4  # each wall longer than two cores: one core per end
    path = es.save(wall, tmp_path / "w.json", source={"pier": "PX", "story": "N1", "stories": ["N1", "N2", "N3"]})
    assert es.load(path).cores == wall.cores

    out = srv.export_dxf(str(path), str(tmp_path / "w.dxf"), "PX", ties_bar='3/8"', ties_spacing=10)
    assert out["title"] == "PLACA PX (1er @ 3er NIVEL)" and out["cores"] == 4
    msp = ezdxf.readfile(tmp_path / "w.dxf").modelspace()
    assert len(msp.query('LWPOLYLINE[layer=="ESTRIBOS"]')) == 4
    texts = [t.dxf.text for t in msp.query("TEXT")]
    assert "PLACA PX (1er @ 3er NIVEL)" in texts
    assert any('+ []Ø3/8"' in t and t.endswith("@ .10") and 'Ø3/4"' in t for t in texts)
    with pytest.raises(ValueError, match="ties"):
        srv.export_dxf(str(path), str(tmp_path / "x.dxf"), "PX", ties_spacing=10)  # spacing without a bar


@pytest.mark.parametrize("stories, title", [
    (["N1", "N2", "N3"], "PLACA P1 (1er @ 3er NIVEL)"), (["N7", "N12"], "PLACA P1 (7mo @ 12vo NIVEL)"),
    (["N2"], "PLACA P1 (2do NIVEL)"), (["Base"], "PLACA P1"),
    (["Story1", "Story2", "Story3"], "PLACA P1 (1er @ 3er NIVEL)"),
])
def test_level_titles_use_office_ordinals(stories, title):
    from placaia import dxf

    assert dxf.level_title("P1", stories) == title


@pytest.mark.usefixtures("e060_profile")
def test_shear_uses_the_base_factor_inside_the_critical_height(tmp_path):
    wall = es.build_wall([Segment((0, 0), (0, 600), 30)], axis_angle=90, fc_mpa=34.3, fy_kg_cm2=4200, layout=LAYOUT)
    path = str(es.save(wall, tmp_path / "w.json", source={"pier": "PX", "story": "N1", "stories": ["N1", "N2"]}))
    forces = tmp_path / "f.csv"
    forces.write_text("Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3\n"
                      "N1,PX,Comb1,Bottom,-300,80,0,0,0,900\n"
                      "N2,PX,Comb1,Bottom,-250,70,0,0,0,100\n", encoding="utf-8")
    kw = dict(hm=20, pier="PX", r=4.86, z_bottom_m=3.0, two_stories_m=5.5)
    own = srv.design_shear(path, str(forces), story="N2", **kw)
    based = srv.design_shear(path, str(forces), story="N2", base_story="N1", **kw)
    base_n1 = srv.design_shear(path, str(forces), story="N1", **{**kw, "z_bottom_m": 0.0})
    assert own["amplification"] == pytest.approx(4.86)  # N2's own Mn/Mua, capped at R
    assert based["amplification"] == pytest.approx(base_n1["amplification"])
    assert based["amplification"] < own["amplification"] and based["base"]["story"] == "N1"
    assert based["vu"] == pytest.approx(70 * based["amplification"])
    with pytest.raises(ValueError, match="piso base"):
        srv.design_shear(path, str(forces), story="N2", base_story="N9", **kw)


def test_each_core_gets_its_own_engine_designed_ties(tmp_path):
    import ezdxf

    segs = [Segment((0, 0), (0, 400), 40), Segment((0, 0), (200, 0), 20)]  # thick web, thin flange
    wall = es.build_wall(segs, axis_angle=90, fc_mpa=34.3, fy_kg_cm2=4200,
                         layout=Layout('1"', 80, 15, '3/8"', 20, cover=5))
    path = es.save(wall, tmp_path / "w.json", source={"pier": "PX", "story": "N1", "stories": ["N1"]})
    out = srv.export_dxf(str(path), str(tmp_path / "w.dxf"), "PX", ties_bar='3/8"')
    conf = out["confinement"]
    assert len(conf) == len(wall.cores) and all(c["run_id"] for c in conf if c["s"] is not None)
    by_b = {c["b"]: c["s"] for c in conf if c["s"] is not None}
    assert by_b[40.0] >= by_b[20.0]  # wider core, larger (or equal) tie spacing
    labels = [t.dxf.text for t in ezdxf.readfile(tmp_path / "w.dxf").modelspace().query("TEXT") if "[]Ø3/8" in t.dxf.text]
    assert len({lbl.split("@")[-1] for lbl in labels}) >= 2  # different spacings drawn per core
    assert isinstance(out["cores_failing_hx"], list)


def test_crossties_are_the_fewest_that_keep_supported_bars_within_hx_max():
    supported, closer = srv._supported_stations([0, 15, 30, 45, 60, 75, 90], hx_max=20)
    assert supported == [0, 15, 30, 45, 60, 75, 90] and not closer  # 15 cm bars, 20 cm limit: tie all
    supported, closer = srv._supported_stations([0, 10, 20, 30, 40], hx_max=20)
    assert supported == [0, 20, 40] and not closer  # every other bar
    supported, closer = srv._supported_stations([0, 15, 30], hx_max=13.3)
    assert closer  # bars 15 cm apart can never meet 13.3 cm: needs closer bars
    assert srv._supported_stations([0, 12], hx_max=13.3) == ([0, 12], False)


@pytest.mark.usefixtures("e060_profile")
def test_cores_get_crossties_drawn_and_flagged_when_bars_must_be_closer(tmp_path):
    import ezdxf

    segs = [Segment((0, 0), (0, 400), 30), Segment((0, 0), (200, 0), 20)]
    wall = es.build_wall(segs, axis_angle=90, fc_mpa=34.3, fy_kg_cm2=4200, layout=Layout('1"', 90, 15, '3/8"', 20, cover=5))
    path = es.save(wall, tmp_path / "w.json", source={"pier": "PX", "story": "N1", "stories": ["N1"]})
    out = srv.export_dxf(str(path), str(tmp_path / "w.dxf"), "PX", ties_bar='3/8"')
    by_b = {}
    for c in out["confinement"]:
        if c["s"] is not None:
            by_b.setdefault(c["b"], []).append(c)
    assert all(c["hx_ok"] and c["crossties"] > 0 for c in by_b[30.0])  # 30 cm cores: crossties fix hx
    assert all(c["needs_closer_bars"] for c in by_b[20.0])  # 20 cm cores: 15 cm bars exceed 13.3 cm
    assert set(out["cores_needing_closer_bars"]) == {c["core"] for c in by_b[20.0]}
    ties_layer = ezdxf.readfile(tmp_path / "w.dxf").modelspace().query('LWPOLYLINE[layer=="ESTRIBOS"]')
    assert len(ties_layer) > len(wall.cores)  # hoops plus crossties


class _IndexModel:
    """Minimal ETABS stand-in counting COM calls, to check the area index is read once."""

    def __init__(self):
        self.calls = 0
        self.prop = "PL30"
        self.AreaObj = self
        self.PointObj = self
        self.PropArea = self
        self.PropMaterial = self
        self.DatabaseTables = self

    def GetModelFilename(self, full):
        return "m.EDB"

    def GetPresentUnits(self):
        return 9

    def GetNameList(self):
        return [2, ("A1", "A2"), 0]

    def GetPier(self, a):
        self.calls += 1
        return ["PX", 0]

    def GetLabelFromName(self, a):
        return [a, "N1", 0]

    def GetPoints(self, a):
        return [4, (f"{a}a", f"{a}b"), 0]

    def GetCoordCartesian(self, q):
        y = {"A1a": 0, "A1b": 1500, "A2a": 1500, "A2b": 3000}[q]
        return [0.0, float(y), 0.0, 0]

    def GetProperty(self, a):
        return [self.prop, 0]

    def GetWall(self, prop):
        return [1, 1, "C", 250.0 if prop == "PL30" else 400.0, 0, "", "", 0]

    def GetTableForDisplayArray(self, *a):
        return [0, 1, ("Story", "Pier", "AxisAngle"), 1, ("N1", "PX", "90"), 0]

    def GetOConcrete_1(self, mat):
        return [21.0, 0]


def test_area_index_is_read_once_and_properties_stay_live():
    es.clear_cache()
    m = _IndexModel()
    segs, angle, fc = es.read_segments(m, "PX", "N1")
    assert len(segs) == 2 and angle == 90 and fc == 21.0 and segs[0].t == 25.0
    calls = m.calls
    es.read_segments(m, "PX", "N1")
    assert m.calls == calls  # geometry served from the index
    m.prop = "PL40"
    assert es.read_segments(m, "PX", "N1")[0][0].t == 40.0  # thickness read live
    es.clear_cache()


def test_wall_inclined_in_plan_is_orthogonal_in_its_pier_axes():
    import math

    a = math.radians(33.7)
    end = (450 * math.cos(a), 450 * math.sin(a))  # 4.5 m wall at 33.7° in plan
    wall = es.build_wall([Segment((0, 0), end, 30)], axis_angle=33.7, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    assert wall.rects == [{"x": 0.0, "y": 0.0, "w": 30.0, "h": 450.0}]
    with pytest.raises(ValueError, match="ortogonal"):  # axis not along the wall: still refused
        es.build_wall([Segment((0, 0), end, 30)], axis_angle=0.0, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)


@pytest.mark.usefixtures("e060_profile")
def test_upper_group_uses_the_base_group_section_for_the_factor(tmp_path):
    lay = LAYOUT
    base_wall = es.build_wall([Segment((0, 0), (0, 600), 30)], axis_angle=90, fc_mpa=34.3, fy_kg_cm2=4200, layout=lay)
    top_wall = es.build_wall([Segment((0, 0), (0, 600), 25)], axis_angle=90, fc_mpa=34.3, fy_kg_cm2=4200, layout=lay)
    base = str(es.save(base_wall, tmp_path / "b.json", source={"pier": "PX", "story": "N1", "stories": ["N1"]}))
    top = str(es.save(top_wall, tmp_path / "t.json", source={"pier": "PX", "story": "N2", "stories": ["N2"]}))
    forces = tmp_path / "f.csv"
    forces.write_text("Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3\n"
                      "N1,PX,Comb1,Bottom,-300,80,0,0,0,900\n"
                      "N2,PX,Comb1,Bottom,-250,70,0,0,0,100\n", encoding="utf-8")
    kw = dict(hm=20, pier="PX", r=4.86, z_bottom_m=3.0, two_stories_m=5.5, base_story="N1")
    with pytest.raises(ValueError, match="base_cdb_path"):
        srv.design_shear(top, str(forces), story="N2", **kw)
    upper = srv.design_shear(top, str(forces), story="N2", base_cdb_path=base, **kw)
    at_base = srv.design_shear(base, str(forces), story="N1", **{**kw, "z_bottom_m": 0.0})
    assert upper["amplification"] == pytest.approx(at_base["amplification"])


def test_middle_layer_of_core_bars_fixes_hx_across_thick_walls(tmp_path):
    segs = [Segment((0, 0), (0, 300), 40)]
    two = es.build_wall(segs, axis_angle=90, fc_mpa=34.3, fy_kg_cm2=4200, layout=Layout('1"', 60, 10, '3/8"', 20, cover=6))
    three = es.build_wall(segs, axis_angle=90, fc_mpa=34.3, fy_kg_cm2=4200,
                          layout=Layout('1"', 60, 10, '3/8"', 20, cover=6, core_layers=3))
    xs = lambda w: sorted({b["x"] for b in w.bars if b["designation"] == '1"'})  # noqa: E731
    assert xs(two) == [6.0, 34.0] and xs(three) == [6.0, 20.0, 34.0]
    assert {b["x"] for b in three.bars if b["designation"] == '3/8"'} == {6.0, 34.0}  # web keeps 2 layers
    conf2 = srv.core_confinement(two, '3/8"')
    conf3 = srv.core_confinement(three, '3/8"')
    assert all(c["needs_middle_layer"] for c in conf2 if c["s"] is not None)  # 28 cm > hx_max 26.7 cm
    assert all(c["hx_ok"] and not c["needs_middle_layer"] for c in conf3 if c["s"] is not None)
    with pytest.raises(ValueError, match="capas"):
        Layout('1"', 60, 10, '3/8"', 20, core_layers=4)


def test_one_section_file_carries_its_forces_for_every_check(tmp_path):
    wall = es.build_wall([Segment((0, 0), (0, 600), 30)], axis_angle=90, fc_mpa=34.3, fy_kg_cm2=4200, layout=LAYOUT)
    path = es.save(wall, tmp_path / "w.json", source={"pier": "PX", "story": "N1", "stories": ["N1", "N2"]})
    rows = [{"story": s, "pier": "PX", "combo": "Comb1", "location": "Bottom", "p": -300.0, "v2": 80.0, "v3": 0.0,
             "t": 0.0, "m2": 0.0, "m3": m3} for s, m3 in (("N1", 900.0), ("N2", 100.0), ("N3", 9999.0))]
    es.attach_forces(path, rows, {"file": "f.csv", "combos": ["Comb1"]})
    stored = json.loads(path.read_text(encoding="utf-8"))
    assert [r["story"] for r in stored["forces"]] == ["N1", "N2"]  # only its story group
    one = srv.check_wall(str(path), pier="PX")  # no forces table needed
    two = srv.check_wall(str(path), str(path), pier="PX")
    assert one["combinations"] == 2 and one["max_demand_capacity"] == two["max_demand_capacity"]
    assert srv.check_wall_biaxial(str(path), pier="PX")["combinations"] == 2
    shear = srv.design_shear(str(path), str(path), story="N1", hm=20, pier="PX", r=4.86)
    assert shear["vu"] > 0
    bare = es.save(wall, tmp_path / "bare.json", source={"pier": "PX", "story": "N1"})
    with pytest.raises(ValueError, match="fuerzas"):
        srv.check_wall(str(bare), pier="PX")


@pytest.mark.usefixtures("e060_profile")
def test_base_factor_uses_the_critical_bottom_section_of_the_governing_combination(tmp_path):
    wall = es.build_wall([Segment((0, 0), (0, 600), 30)], axis_angle=90, fc_mpa=34.3, fy_kg_cm2=4200, layout=LAYOUT)
    path = str(es.save(wall, tmp_path / "w.json", source={"pier": "PX", "story": "N1", "stories": ["N1", "N2"]}))
    forces = tmp_path / "f.csv"
    # |V2| peaks at the TOP of N1 where M3 is small; the bottom of the same combination has the real Mua.
    forces.write_text("Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3\n"
                      "N1,PX,Comb1,Top,-300,90,0,0,0,50\n"
                      "N1,PX,Comb1,Bottom,-310,85,0,0,0,600\n"
                      "N2,PX,Comb1,Bottom,-250,70,0,0,0,100\n", encoding="utf-8")
    r = srv.design_shear(path, str(forces), story="N2", hm=20, pier="PX", r=10, z_bottom_m=3.0,
                         two_stories_m=5.5, base_story="N1")
    mn = srv.core.capacity(srv._wall(path), 310, 1.0, axis="strong", kind="nominal")
    assert r["base"]["mua"] == pytest.approx(600) and r["base"]["vua"] == pytest.approx(90)
    assert r["amplification"] == pytest.approx(mn / 600)


def test_shear_of_a_section_with_two_parallel_webs_uses_their_summed_area(tmp_path):
    # Two 4 m webs (25 and 30 cm) along the length joined by a flange: an H in plan.
    segs = [Segment((0, 0), (0, 400), 25), Segment((300, 0), (300, 400), 30), Segment((0, 200), (300, 200), 20)]
    wall = es.build_wall(segs, axis_angle=90, fc_mpa=34.3, fy_kg_cm2=4200, layout=LAYOUT)
    assert wall.web is None and sorted(w["t"] for w in wall.webs) == [25.0, 30.0]
    path = str(es.save(wall, tmp_path / "h.json", source={"pier": "PH", "story": "N1", "stories": ["N1"]}))
    assert es.load(path).webs == wall.webs
    forces = tmp_path / "f.csv"
    forces.write_text("Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3\nN1,PH,Comb1,Bottom,-300,120,0,0,0,900\n",
                      encoding="utf-8")
    r = srv.design_shear(path, str(forces), story="N1", hm=15, pier="PH", r=4.86)
    assert r["acw_cm2"] == pytest.approx(sum(w["t"] * w["l"] for w in wall.webs))
    assert r["vc"] > 0 and r["spacing_required"] > 0


@pytest.mark.usefixtures("e060_profile")
def test_mua_criterion_for_walls_in_reverse_curvature(tmp_path):
    wall = es.build_wall([Segment((0, 0), (0, 300), 30)], axis_angle=90, fc_mpa=34.3, fy_kg_cm2=4200, layout=LAYOUT)
    path = str(es.save(wall, tmp_path / "w.json", source={"pier": "PX", "story": "N1", "stories": ["N1"]}))
    forces = tmp_path / "f.csv"
    forces.write_text("Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3\n"
                      "N1,PX,Comb2,Top,-250,100,0,0,0,240\n"
                      "N1,PX,Comb2,Bottom,-260,100,0,0,0,-120\n", encoding="utf-8")
    kw = dict(story="N1", hm=16.6, pier="PX", r=4.86, z_bottom_m=0.0, two_stories_m=5.6, base_story="N1")
    base = srv.design_shear(path, str(forces), mua_at="base", **kw)
    top = srv.design_shear(path, str(forces), mua_at="critical_max", **kw)
    assert base["base"]["mua"] == pytest.approx(120) and top["base"]["mua"] == pytest.approx(240)
    assert top["amplification"] < base["amplification"] and top["mua_at"] == "critical_max"


def test_trapezoidal_vertical_panels_keep_their_full_extent():
    # Base 1.30 m, top 1.25 m (a few cm of modelling imprecision): still a vertical wall panel.
    assert es._plan_ends([(0.0, 1335.0), (0.0, 1460.0), (0.0, 1465.0)]) == ((0.0, 1335.0), (0.0, 1465.0))
    assert es._plan_ends([(0.0, 0.0), (300.0, 0.0)]) == ((0.0, 0.0), (300.0, 0.0))
    assert es._plan_ends([(0.0, 0.0), (300.0, 0.0), (300.0, 200.0)]) is None  # a slab, not a wall


def test_thin_walls_keep_both_curtains():
    # 15 cm wall, cover 6 cm to bar centre: the two curtains are 3 cm apart but are two layers.
    wall = es.build_wall([Segment((0, 0), (0, 300), 15)], axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    assert sorted({b["x"] for b in wall.bars}) == [6.0, 9.0]
    assert all("_seg" not in b for b in wall.bars)


@pytest.mark.usefixtures("e060_profile")
def test_core_at_a_t_joint_uses_the_flange_thickness_inside_the_flange():
    # P2-like: 15 cm web between two 25 cm flanges. The web core's widest gap (13 cm) lies across
    # the flange thickness, where hx_max comes from the 25 cm flange (2·25/3), not the 15 cm web.
    layout = Layout(core_bar='1"', core_length=100, core_spacing=10, web_bar='3/8"', web_spacing=25)
    segs = [Segment((25, 12.5), (25, 452.5), 15), Segment((0, 12.5), (32.5, 12.5), 25),
            Segment((0, 452.5), (32.5, 452.5), 25)]
    wall = es.build_wall(segs, axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=layout)
    res = srv.core_confinement(wall, '3/8"')
    assert all(c["hx_ok"] and not c["needs_closer_bars"] for c in res)
    assert all(c["hx"] <= c["hx_max"] + 1e-9 for c in res)


# ---------- placement of the local section in plan (for the 3D building model) ----------

def test_section_records_where_it_sits_in_plan_and_maps_back_to_global_coordinates():
    wall = es.build_wall([Segment((100, 200), (100, 500), 25)], axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    assert wall.placement == {"axis_angle_deg": 90, "offset_cm": [-112.5, 200.0]}
    plan = [es.to_plan(p, wall.placement) for p in wall.polygon]
    xs, ys = [p[0] for p in plan], [p[1] for p in plan]
    assert (min(xs), max(xs)) == (pytest.approx(87.5), pytest.approx(112.5))
    assert (min(ys), max(ys)) == (pytest.approx(200.0), pytest.approx(500.0))
    bar_plan = [es.to_plan((b["x"], b["y"]), wall.placement) for b in wall.bars]
    assert all(87.5 <= x <= 112.5 and 200 <= y <= 500 for x, y in bar_plan)


def test_placement_round_trips_through_the_section_file_and_old_files_still_load(tmp_path):
    wall = es.build_wall([Segment((0, 0), (259.8076, 150.0), 25)], axis_angle=30, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    path = es.save(wall, tmp_path / "w.json", {"pier": "P1"})
    assert es.load(path).placement == wall.placement
    assert json.loads(path.read_text(encoding="utf-8"))["placement"] == wall.placement
    old = json.loads(path.read_text(encoding="utf-8"))
    del old["placement"]
    path.write_text(json.dumps(old), encoding="utf-8")
    assert es.load(path).placement is None


def test_missing_pier_row_retries_then_fails_with_a_clear_message():
    calls = []

    class Tables:
        def GetTableForDisplayArray(self, key, fields, group):
            calls.append(key)
            if len(calls) < 2:  # ETABS busy: empty table once
                return [1, (), (), 0, (), 0]
            f = ("Story", "Pier", "AxisAngle")
            return [1, f, f, 1, ("Story1", "P4", "90"), 0]

    model = type("M", (), {"DatabaseTables": Tables()})()
    assert es._pier_axis_angle(model, "P4", "Story1") == 90.0
    with pytest.raises(ValueError, match="P4 en el piso Story9"):
        es._pier_axis_angle(model, "P4", "Story9")
