"""The visual model of everything designed: sections placed globally, story elevations, status and one
IFC4 file for the whole building. Built from a synthetic design output folder (no ETABS needed)."""

import json
import shutil
import sqlite3
from pathlib import Path

import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.util.element
import ifcopenshell.util.shape
import ifcopenshell.validate
import pytest

from placaia import approvals, building_model, cli, etabs_context
from placaia import etabs_section as es
from placaia.etabs_section import Layout, Segment

LAYOUT = Layout(core_bar='3/4"', core_length=60, core_spacing=15, web_bar='3/8"', web_spacing=20, cover=6)
LEVELS = {"N1": [0.0, 3.0], "N2": [3.0, 6.0], "N3": [6.0, 9.0]}


def _group(stories, section, ok=True, spacing=10.0):
    return {"title": stories[0] if len(stories) == 1 else f"{stories[0]}-{stories[-1]}", "stories": stories,
            "found": True, "layout": es.layout_dict(LAYOUT), "flexure_ok": ok, "biaxial_ok": True,
            "shear": [{"story": s, "bar": '3/8"', "spacing": 15.0, "ok": True} for s in stories], "shear_ok": True,
            "cores_failing_hx": [], "boundary_needed_cm": 40.0,
            "max_demand_capacity": {"as_exported": 0.8 if ok else 1.2},
            "core_details": [{"core": 0, "detail": "special", "s": spacing}, {"core": 1, "detail": "special", "s": 12.0}],
            "steel": {"total_kg": 1500.0}, "section": str(section), "dxf": str(section.with_suffix(".dxf"))}


@pytest.fixture
def design(tmp_path):
    out = tmp_path / "edificio"
    p1 = es.build_wall([Segment((100, 200), (100, 500), 25)], 90, 21, 4200, LAYOUT)
    s1 = es.save(p1, out / "P1" / "P1_N1-N2.json", {"pier": "P1", "stories": ["N1", "N2"], "axis_angle": 90})
    s2 = es.save(p1, out / "P1" / "P1_N3.json", {"pier": "P1", "stories": ["N3"], "axis_angle": 90})
    # L-shaped pier that starts on top of N1 (its own base is at +3 m) and is placed at 30 degrees
    segs = [Segment((0, 0), (259.8076, 150.0), 25), Segment((0, 0), (-75.0, 129.9038), 25)]
    p2 = es.build_wall(segs, 30, 21, 4200, LAYOUT)
    s3 = es.save(p2, out / "P2" / "P2_N2-N3.json", {"pier": "P2", "stories": ["N2", "N3"], "axis_angle": 30})
    designed = {
        "P1": {"complete": False, "found": True, "hm_m": 9.0, "delta_u_cm": 5.0, "seismic_case": "SDX",
               "stories": ["N1", "N2", "N3"], "stories_m": LEVELS, "base_m": 0.0, "tie_bar": '3/8"',
               "steel_total_kg": 3000.0, "groups": [_group(["N1", "N2"], s1), _group(["N3"], s2, ok=False, spacing=8.0)]},
        "P2": {"complete": True, "found": True, "hm_m": 6.0, "delta_u_cm": 3.0, "seismic_case": "SDX",
               "stories": ["N2", "N3"], "stories_m": {"N2": [0.0, 3.0], "N3": [3.0, 6.0]}, "base_m": 3.0,
               "tie_bar": '3/8"', "steel_total_kg": 1500.0, "groups": [_group(["N2", "N3"], s3)]},
        "P3": {"complete": False, "found": False, "stories": ["N1"], "stories_m": {"N1": [0.0, 3.0]}, "base_m": 0.0,
               "steel_total_kg": 0.0, "groups": [{"title": None, "stories": ["N1"], "found": False,
                                                    "reason": "ningún armado cumple", "boundary_needed_cm": 80.0}]},
    }
    out.mkdir(exist_ok=True)
    (out / "resultado_building.json").write_text(
        json.dumps({"model": "edificio.EDB", "designed": designed, "skipped": {"C1": "no es un muro"}}), encoding="utf-8")
    return out


def _db(path: Path, section: Path, engineer="Ing. Perez", passes=1) -> Path:
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE approvals (id INTEGER PRIMARY KEY, engineer TEXT, cip TEXT, pier TEXT, cdb_name TEXT, "
                 "cdb_sha256 TEXT, etabs_sha256 TEXT, passes INTEGER, created_at TEXT)")
    conn.execute("INSERT INTO approvals (engineer, cip, pier, cdb_name, cdb_sha256, etabs_sha256, passes, created_at) "
                 "VALUES (?, '12345', 'P2', ?, ?, '', ?, '2026-01-01')",
                 (engineer, section.name, approvals.sha256_file(section), passes))
    conn.commit()
    conn.close()
    return path


def _group_of(model, pier, stories):
    return next(g for p in model["piers"] if p["pier"] == pier for g in p["groups"] if g["stories"] == stories)


def test_stories_are_global_and_ascending(design):
    m = building_model.build(design)
    assert m["format"] == "placaia-model3d/1"
    assert [(s["name"], s["z_bottom"], s["z_top"]) for s in m["stories"]] == [
        ("N1", 0.0, 3.0), ("N2", 3.0, 6.0), ("N3", 6.0, 9.0)]
    assert m["skipped"] == {"C1": "no es un muro"}
    assert m["bounds"]["max"][2] == pytest.approx(9.0)


def test_group_plan_polygon_and_bars_are_placed_in_global_metres(design):
    g = _group_of(building_model.build(design), "P1", ["N1", "N2"])
    xs, ys = [p[0] for p in g["polygon"]], [p[1] for p in g["polygon"]]
    assert (min(xs), max(xs)) == (pytest.approx(0.875), pytest.approx(1.125))
    assert (min(ys), max(ys)) == (pytest.approx(2.0), pytest.approx(5.0))
    assert (g["z_bottom"], g["z_top"]) == (0.0, 6.0)
    area = sum(x0 * y1 - x1 * y0 for (x0, y0), (x1, y1) in zip(g["polygon"], g["polygon"][1:] + g["polygon"][:1]))
    assert area > 0  # counter-clockwise, the orientation the 3D view and IFC extrusion expect
    wall = es.load(design / "P1" / "P1_N1-N2.json")
    assert len(g["bars"]) == len(wall.bars)
    assert all(b["z0"] == 0.0 and b["z1"] == 6.0 for b in g["bars"])
    assert all(0.875 <= b["x"] <= 1.125 and 2.0 <= b["y"] <= 5.0 for b in g["bars"])
    assert {round(b["diameter"], 4) for b in g["bars"]} == {0.0191, 0.0095}


def test_a_pier_that_starts_higher_gets_the_elevation_of_its_base_and_its_axis_angle(design):
    m = building_model.build(design)
    g = _group_of(m, "P2", ["N2", "N3"])
    assert (g["z_bottom"], g["z_top"]) == (3.0, 9.0)
    assert [(s["name"], s["z_bottom"], s["z_top"]) for s in g["story_levels"]] == [("N2", 3.0, 6.0), ("N3", 6.0, 9.0)]
    wall = es.load(design / "P2" / "P2_N2-N3.json")
    plan = [es.to_plan(p, wall.placement) for p in wall.polygon]
    expected = {(round(x / 100, 4), round(y / 100, 4)) for x, y in plan}
    assert {(round(x, 4), round(y, 4)) for x, y in g["polygon"]} == expected  # same corners, possibly reordered
    assert len(g["cores"]) == len(wall.cores) and all(len(c) == 4 for c in g["cores"])


def test_status_labels_ties_and_summary(design, tmp_path):
    db = _db(tmp_path / "placaia.sqlite", design / "P2" / "P2_N2-N3.json")
    m = building_model.build(design, approvals_db=db)
    assert _group_of(m, "P1", ["N1", "N2"])["status"] == "complete"
    assert _group_of(m, "P1", ["N3"])["status"] == "revisar"
    p2 = _group_of(m, "P2", ["N2", "N3"])
    assert p2["status"] == "aprobado" and p2["approval"]["engineer"] == "Ing. Perez"
    g = _group_of(m, "P1", ["N3"])
    assert g["ties"] == {"bar": '3/8"', "core_spacings_cm": [8.0, 12.0], "min_spacing_cm": 8.0}
    assert g["layout_label"] == 'núcleos 3/4" @ 15 en 60 cm · alma 3/8" @ 20'
    assert g["max_dc"] == pytest.approx(1.2) and g["steel_kg"] == 1500.0
    assert g["hm_m"] == 9.0 and g["delta_u_cm"] == 5.0
    assert m["summary"] == {"groups": 4, "complete": 1, "revisar": 2, "aprobado": 1}


def test_an_unsigned_or_failing_approval_does_not_count(design, tmp_path):
    section = design / "P2" / "P2_N2-N3.json"
    for name, kwargs in (("unsigned", {"engineer": "  "}), ("failing", {"passes": 0})):
        db = _db(tmp_path / f"{name}.sqlite", section, **kwargs)
        assert _group_of(building_model.build(design, approvals_db=db), "P2", ["N2", "N3"])["status"] == "complete"


def test_a_group_without_armado_is_listed_but_not_drawn(design):
    g = _group_of(building_model.build(design), "P3", ["N1"])
    assert g["found"] is False and g["status"] == "revisar" and g["reason"] == "ningún armado cumple"
    assert g["polygon"] is None and g["bars"] == []


def test_a_section_without_recorded_placement_is_placed_at_the_origin_with_a_warning(design):
    path = design / "P1" / "P1_N3.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    del data["placement"]
    path.write_text(json.dumps(data), encoding="utf-8")
    m = building_model.build(design)
    assert any("P1" in w and "ubicación" in w for w in m["warnings"])
    assert _group_of(m, "P1", ["N3"])["polygon"] is not None


def test_a_moved_output_folder_still_finds_its_sections(design, tmp_path):
    moved = tmp_path / "otro_lugar" / "copia"
    shutil.copytree(design, moved)
    shutil.rmtree(design)
    g = _group_of(building_model.build(moved), "P1", ["N1", "N2"])
    assert g["polygon"] is not None and Path(g["section"]).is_relative_to(moved)


def test_a_single_pier_design_folder_is_read_too(design):
    doc = json.loads((design / "resultado_building.json").read_text(encoding="utf-8"))["designed"]["P1"]
    (design / "resultado_building.json").unlink()
    (design / "resultado_design.json").write_text(json.dumps({"pier": "P1", **doc}), encoding="utf-8")
    m = building_model.build(design)
    assert [p["pier"] for p in m["piers"]] == ["P1"] and len(m["piers"][0]["groups"]) == 2


def test_stories_without_recorded_elevations_use_the_default_height_and_say_so(design):
    doc = json.loads((design / "resultado_building.json").read_text(encoding="utf-8"))
    for p in doc["designed"].values():
        p.pop("stories_m")
        p.pop("base_m")
    (design / "resultado_building.json").write_text(json.dumps(doc), encoding="utf-8")
    m = building_model.build(design, story_height=3.2)
    assert any("alturas" in w for w in m["warnings"])
    assert _group_of(m, "P1", ["N1", "N2"])["z_top"] == pytest.approx(6.4)


def test_a_folder_without_results_is_refused(tmp_path):
    with pytest.raises(ValueError, match="resultado"):
        building_model.build(tmp_path)


# ---------- IFC ----------

@pytest.fixture
def ifc_file(design, tmp_path):
    db = _db(tmp_path / "placaia.sqlite", design / "P2" / "P2_N2-N3.json")
    model = building_model.build(design, approvals_db=db)
    out = tmp_path / "edificio.ifc"
    info = building_model.write_ifc(model, out)
    return ifcopenshell.open(str(out)), model, info


def test_ifc_is_valid_with_storeys_walls_and_bars_per_pier_story(ifc_file):
    f, model, info = ifc_file
    log = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(f, log, express_rules=True)
    assert [s.get("message") for s in log.statements] == []
    storeys = {s.Name: s.Elevation for s in f.by_type("IfcBuildingStorey")}
    assert storeys == {"N1": 0.0, "N2": 3.0, "N3": 6.0}
    walls = {w.Name: w for w in f.by_type("IfcWall")}
    assert sorted(walls) == ["P1-N1", "P1-N2", "P1-N3", "P2-N2", "P2-N3"]  # P3 has no design
    for name, w in walls.items():
        assert ifcopenshell.util.element.get_container(w).Name == name.split("-")[1]
    per_wall = {name: len([b for b in f.by_type("IfcReinforcingBar") if ifcopenshell.util.element.get_aggregate(b) == w])
                for name, w in walls.items()}
    p1 = len(es.load(_group_of(model, "P1", ["N1", "N2"])["section"]).bars)
    p1_n3 = len(es.load(_group_of(model, "P1", ["N3"])["section"]).bars)
    p2 = len(es.load(_group_of(model, "P2", ["N2", "N3"])["section"]).bars)
    assert per_wall == {"P1-N1": p1, "P1-N2": p1, "P1-N3": p1_n3, "P2-N2": p2, "P2-N3": p2}
    assert len(f.by_type("IfcReinforcingBar")) == sum(per_wall.values())
    assert info["storeys"] == 3 and info["walls"] == 5 and info["bars"] == sum(per_wall.values())


def test_ifc_geometry_is_in_global_metres_at_the_story_elevation(ifc_file):
    f, *_ = ifc_file
    settings = ifcopenshell.geom.settings()
    wall = next(w for w in f.by_type("IfcWall") if w.Name == "P1-N2")
    shape = ifcopenshell.geom.create_shape(settings, wall)
    verts = ifcopenshell.util.shape.get_vertices(shape.geometry)
    xs, ys, zs = verts[:, 0], verts[:, 1], verts[:, 2]
    assert (xs.min(), xs.max()) == (pytest.approx(0.875, abs=1e-6), pytest.approx(1.125, abs=1e-6))
    assert (ys.min(), ys.max()) == (pytest.approx(2.0, abs=1e-6), pytest.approx(5.0, abs=1e-6))
    assert (zs.min(), zs.max()) == (pytest.approx(3.0), pytest.approx(6.0))
    bar = next(b for b in f.by_type("IfcReinforcingBar") if ifcopenshell.util.element.get_aggregate(b) == wall)
    assert bar.BarLength == pytest.approx(3.0)


def test_ifc_carries_the_status_and_never_calls_an_unapproved_wall_approved(ifc_file):
    f, *_ = ifc_file
    state = {w.Name: ifcopenshell.util.element.get_psets(w)["PlacaIA_Grupo"]["Estado"] for w in f.by_type("IfcWall")}
    assert state["P2-N2"] == "aprobado" and state["P1-N1"] == "complete" and state["P1-N3"] == "revisar"
    assert "SIN APROBAR" in f.by_type("IfcProject")[0].Description


def test_the_single_wall_writer_still_works_after_sharing_its_code(tmp_path):
    from placaia import ifc

    wall = es.build_wall([Segment((0, 0), (0, 300), 25)], 90, 21, 4200, LAYOUT)
    f = ifcopenshell.open(str(ifc.write_wall(wall, tmp_path / "w.ifc", name="W", height=3.0, storey="N1")))
    assert len(f.by_type("IfcWall")) == 1 and len(f.by_type("IfcReinforcingBar")) == len(wall.bars)


# ---------- command line ----------

def test_cli_model3d_json_and_ifc(design, tmp_path, capsys):
    out = tmp_path / "e.ifc"
    code = cli.main(["model3d", "--from", str(design), "--ifc", str(out), "--json"])
    doc = json.loads(capsys.readouterr().out)
    assert code == 0 and out.exists()
    assert doc["format"] == "placaia-model3d/1" and doc["ifc"]["walls"] == 5 and doc["ifc"]["path"] == str(out)


def test_cli_model3d_reports_a_bad_folder_as_json_error(tmp_path, capsys):
    code = cli.main(["model3d", "--from", str(tmp_path), "--json"])
    doc = json.loads(capsys.readouterr().out)
    assert code == 2 and "resultado" in doc["error"]


def test_older_designs_without_recorded_section_paths_are_found_by_name(tmp_path):
    from placaia import building_model
    (tmp_path / "P4").mkdir()
    target = tmp_path / "P4" / "P4_Story1-Story2.json"
    target.write_text("{}", encoding="utf-8")
    assert building_model._resolve(tmp_path, "P4", None, ["Story1", "Story2"]) == target
    assert building_model._resolve(tmp_path, "P4", None, ["Story3"]) is None


# ---------- context geometry of the whole ETABS model ----------

CONTEXT = {
    "format": "placaia-context/1", "model": "edificio.EDB", "units": {"length": "m"}, "beam_alignment": "top",
    "stories": [{"name": "N1", "z_bottom": 0.0, "z_top": 3.0}, {"name": "N2", "z_bottom": 3.0, "z_top": 6.0},
                {"name": "N3", "z_bottom": 6.0, "z_top": 9.0}, {"name": "AZ", "z_bottom": 9.0, "z_top": 12.0}],
    "columns": [{"name": "C1", "section": "C30x50", "x": 0.0, "y": 0.0, "z0": 0.0, "z1": 3.0, "b": 0.3, "h": 0.5,
                 "angle_deg": 0.0, "nominal": False},
                {"name": "C2", "section": "CIRC", "x": 4.0, "y": 0.0, "z0": 3.0, "z1": 6.0, "b": 0.3, "h": 0.3,
                 "angle_deg": 30.0, "nominal": True}],
    "beams": [{"name": "B1", "section": "V25x50", "p1": [0.0, 0.0, 3.0], "p2": [4.0, 0.0, 3.0], "b": 0.25, "h": 0.5,
               "nominal": False}],
    "slabs": [{"name": "F1", "story": "N1", "polygon": [[0.0, 0.0], [4.0, 0.0], [4.0, 4.0], [0.0, 4.0]], "z": 3.0,
               "thickness": 0.2, "nominal": False}],
    "walls": [{"name": "W9", "pier": None, "story": "N1", "a": [4.0, 0.0], "b": [4.0, 3.0], "z0": 0.0, "z1": 3.0,
               "thickness": 0.2, "nominal": False}],
    "bounds": {"min": [-0.15, -0.25, 0.0], "max": [4.15, 4.0, 6.0]}, "warnings": [],
}


@pytest.fixture
def with_context(design):
    etabs_context.save(CONTEXT, design)
    return design


def test_without_the_saved_geometry_the_model_has_no_context_and_says_how_to_get_it(design):
    m = building_model.build(design)
    assert m["context"] is None
    assert any("modelo_etabs.json" in w and "geometría" in w for w in m["warnings"])


def test_the_saved_geometry_is_merged_as_context_without_touching_the_designed_walls(design):
    plain = building_model.build(design)
    etabs_context.save(CONTEXT, design)
    m = building_model.build(design)
    assert m["context"]["format"] == "placaia-context/1"
    assert [c["name"] for c in m["context"]["columns"]] == ["C1", "C2"] and len(m["context"]["slabs"]) == 1
    assert not any("modelo_etabs.json" in w for w in m["warnings"])
    assert m["piers"] == plain["piers"] and m["stories"] == plain["stories"] and m["bounds"] == plain["bounds"]


def test_an_unreadable_geometry_file_is_a_warning_not_a_failure(design):
    (design / "modelo_etabs.json").write_text("{roto", encoding="utf-8")
    m = building_model.build(design)
    assert m["context"] is None and any("válido" in w for w in m["warnings"])


def _entity_counts(f) -> dict[str, int]:
    names = {e.is_a() for e in f}
    return {n: len(f.by_type(n)) for n in sorted(names)}


def test_ifc_without_the_flag_is_the_same_even_when_the_geometry_exists(design, tmp_path):
    base = tmp_path / "a.ifc"
    info_base = building_model.write_ifc(building_model.build(design), base)  # no geometry saved yet
    etabs_context.save(CONTEXT, design)
    off = tmp_path / "b.ifc"
    info_off = building_model.write_ifc(building_model.build(design), off, with_context=False)
    assert set(info_off) == {"path", "storeys", "walls", "bars"} and set(info_base) == set(info_off)
    assert {k: v for k, v in info_off.items() if k != "path"} == {k: v for k, v in info_base.items() if k != "path"}
    fa, fb = ifcopenshell.open(str(base)), ifcopenshell.open(str(off))
    assert _entity_counts(fa) == _entity_counts(fb)
    assert not fb.by_type("IfcColumn") and not fb.by_type("IfcBeam") and not fb.by_type("IfcSlab")
    assert {s.Name for s in fb.by_type("IfcBuildingStorey")} == {"N1", "N2", "N3"}


def test_ifc_with_context_adds_columns_beams_and_slabs_in_their_storeys_and_stays_valid(with_context, tmp_path):
    out = tmp_path / "c.ifc"
    info = building_model.write_ifc(building_model.build(with_context), out, with_context=True)
    assert info["columns"] == 2 and info["beams"] == 1 and info["slabs"] == 1 and info["walls"] == 5
    f = ifcopenshell.open(str(out))
    log = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(f, log, express_rules=True)
    assert [s.get("message") for s in log.statements] == []
    assert {s.Name: s.Elevation for s in f.by_type("IfcBuildingStorey")} == {"N1": 0.0, "N2": 3.0, "N3": 6.0, "AZ": 9.0}

    def storey(e):
        return ifcopenshell.util.element.get_container(e).Name

    assert {c.Name: storey(c) for c in f.by_type("IfcColumn")} == {"C1": "N1", "C2": "N2"}
    assert storey(f.by_type("IfcBeam")[0]) == "N1" and storey(f.by_type("IfcSlab")[0]) == "N1"  # at the top level of N1
    assert ifcopenshell.util.element.get_psets(f.by_type("IfcColumn")[1])["PlacaIA_Contexto"]["Origen"] == "ETABS"
    settings = ifcopenshell.geom.settings()

    def verts(e):
        return ifcopenshell.util.shape.get_vertices(ifcopenshell.geom.create_shape(settings, e).geometry)

    v = verts(next(c for c in f.by_type("IfcColumn") if c.Name == "C1"))
    assert (v[:, 0].min(), v[:, 0].max()) == (pytest.approx(-0.15), pytest.approx(0.15))
    assert (v[:, 1].min(), v[:, 1].max()) == (pytest.approx(-0.25), pytest.approx(0.25))
    assert (v[:, 2].min(), v[:, 2].max()) == (pytest.approx(0.0), pytest.approx(3.0))
    v = verts(f.by_type("IfcBeam")[0])  # hangs below its line at z = 3
    assert (v[:, 0].min(), v[:, 0].max()) == (pytest.approx(0.0), pytest.approx(4.0))
    assert (v[:, 1].min(), v[:, 1].max()) == (pytest.approx(-0.125), pytest.approx(0.125))
    assert (v[:, 2].min(), v[:, 2].max()) == (pytest.approx(2.5), pytest.approx(3.0))
    v = verts(f.by_type("IfcSlab")[0])
    assert (v[:, 2].min(), v[:, 2].max()) == (pytest.approx(2.8), pytest.approx(3.0))


def test_ifc_with_context_needs_the_geometry(design, tmp_path):
    with pytest.raises(ValueError, match="modelo_etabs.json"):
        building_model.write_ifc(building_model.build(design), tmp_path / "x.ifc", with_context=True)


def test_cli_model3d_ifc_con_contexto(with_context, tmp_path, capsys):
    out = tmp_path / "e.ifc"
    code = cli.main(["model3d", "--from", str(with_context), "--ifc", str(out), "--con-contexto", "--json"])
    doc = json.loads(capsys.readouterr().out)
    assert code == 0 and doc["ifc"]["columns"] == 2 and doc["context"]["format"] == "placaia-context/1"
    code = cli.main(["model3d", "--from", str(with_context), "--con-contexto", "--json"])
    assert code == 2 and "--ifc" in json.loads(capsys.readouterr().out)["error"]
