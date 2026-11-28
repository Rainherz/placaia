"""MCP tools exposed to the LLM. They only read files and call the Rust engine; none approves a design."""

import asyncio
from pathlib import Path

import pytest

from placaia import mcp_server as srv

SOURCE = Path(__file__).resolve().parents[1] / "fixtures" / "p1a" / "source"
CDB = str(SOURCE / "P1A.CDB")
XLSX = str(SOURCE / "diseno_P1A.xlsx")


def test_tool_catalogue_has_no_approval_tool():
    names = {t.name for t in asyncio.run(srv.mcp.list_tools())}
    assert names == {
        "read_wall", "check_wall", "design_shear", "check_boundary_elements", "design_confinement",
        "export_dxf", "export_ifc", "etabs_status", "etabs_export_pier_forces", "etabs_build_section", "etabs_wall_displacement", "etabs_check_seismic", "autocad_draw_detail",
        "optimize_layout", "group_pier_stories", "export_memoria", "design_pier", "design_building", "check_wall_biaxial", "etabs_create_model", "improve_pier",
    }
    assert not any("approv" in n or "aprob" in n for n in names)


def test_read_wall_summary():
    w = srv.read_wall(CDB)
    assert w["bars"] == {'1"': 40, '3/4"': 33, '1/2"': 42}
    assert w["steel_area_cm2"] == pytest.approx(351.9, abs=0.1)
    assert w["rho"] == pytest.approx(0.01744, abs=1e-4)


def test_check_wall_reports_failures_and_accepts_alternatives():
    r = srv.check_wall(CDB, XLSX, pier="P1a", sign="as_exported")
    assert r["passes"] is False and r["combinations"] == 90 and len(r["failures"]) == 2
    assert {f["story"] for f in r["failures"]} == {"N1"}

    lighter = srv.check_wall(CDB, XLSX, pier="P1a", sign="inverted", replace_diameters={'1"': '3/4"'})
    assert lighter["steel_area_cm2"] == pytest.approx(351.9 - 40 * (5.10 - 2.84), abs=0.1)
    assert lighter["max_demand_capacity"] > srv.check_wall(CDB, XLSX, pier="P1a", sign="inverted")["max_demand_capacity"]


def test_check_wall_rejects_unknown_diameter():
    with pytest.raises(ValueError, match="unknown"):
        srv.check_wall(CDB, XLSX, pier="P1a", replace_diameters={'1"': '7/8"'})


def test_design_shear_requires_height_and_matches_core():
    r = srv.design_shear(CDB, XLSX, story="N1", pier="P1a", sign="as_exported", hm=37.25, criterio="e060")
    assert r["vu"] == pytest.approx(345.0, abs=2.0)
    assert r["spacing"] == 15.0
    assert r["governing"]["story"] == "N1"


def test_design_shear_default_is_the_engineers_criterion_and_the_list_spacing():
    r = srv.design_shear(CDB, XLSX, story="N1", pier="P1a", sign="as_exported", hm=37.25)
    assert r["criterio"]["perfil"] == "ingeniero"
    # Vu_d = Vu·min(Mn/Mua, R) with the default R = 6; the governing demand and moment come from the file
    assert r["amplification"] == pytest.approx(min(r["mn"] / abs(r["governing"]["m3"]), 6.0))
    assert r["vu"] == pytest.approx(r["governing"]["v2"] * r["amplification"], rel=1e-9) or         r["vu"] == pytest.approx(abs(r["governing"]["v2"]) * r["amplification"], rel=1e-9)
    assert r["spacing"] in (7.5, 10, 12.5, 15, 17.5, 20, 22.5, 25, 0.0)


def test_exports_write_files(tmp_path):
    d = srv.export_dxf(CDB, str(tmp_path / "w.dxf"), name="P1A")
    i = srv.export_ifc(CDB, str(tmp_path / "w.ifc"), name="P1A", height=3.0)
    assert Path(d["path"]).stat().st_size > 0 and Path(i["path"]).stat().st_size > 0
    assert i["bars"] == 115


def test_boundary_elements_need_displacement_from_engineer():
    r = srv.check_boundary_elements(CDB, XLSX, story="N1", delta_u=21.24, hm=37.25, pier="P1a", sign="as_exported",
                                    criterio="e060")
    by_end = {e["end"]: e for e in r["ends"]}
    assert by_end["low"]["needs_by_displacement"] is True
    assert by_end["low"]["c_max"] == pytest.approx(206.7, abs=0.5)
    assert by_end["low"]["length"] == pytest.approx(147.2, abs=0.5)
    assert by_end["high"]["needs_by_displacement"] is False
    assert r["location"] == "Bottom"


def test_design_confinement_matches_office_template():
    r = srv.design_confinement(b=30, h=80, db_long='3/4"', hx=10, tie='1/2"', fc=350, fy=4200)
    assert r["s"] == 10.0
    assert (r["legs_across_b"], r["legs_across_h"]) == (2, 5)
