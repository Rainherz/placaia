"""Every engine tool call leaves an immutable run with the articles the engine applied, and the
design report cites those runs; nothing is approved by the tools."""

from pathlib import Path

import openpyxl

from placaia import mcp_server as srv
from placaia import runs

SOURCE = Path(__file__).resolve().parents[1] / "fixtures" / "p1a" / "source"
CDB, XLSX = str(SOURCE / "P1A.CDB"), str(SOURCE / "diseno_P1A.xlsx")


def test_check_wall_records_a_run_with_engine_articles():
    r = srv.check_wall(CDB, XLSX, pier="P1a", sign="inverted")
    stored = runs.get(r["run_id"])
    assert stored["tool"] == "check_wall" and stored["fingerprint"] == r["fingerprint"]
    codes = {a["code"] for a in stored["articles"]}
    assert "E060_2009.9.3.2" in codes and all(not a["verified"] for a in stored["articles"])
    assert srv.check_wall(CDB, XLSX, pier="P1a", sign="inverted")["fingerprint"] == r["fingerprint"]


def test_shear_run_cites_the_critical_height_article():
    r = srv.design_shear(CDB, XLSX, story="N1", hm=37.25, pier="P1a", sign="inverted",
                         z_bottom_m=0.0, two_stories_m=8.35)
    assert "E060_2009.21.9.5.3" in {a["code"] for a in runs.get(r["run_id"])["articles"]}


def test_memoria_without_approval_is_marked_unapproved(tmp_path):
    out = srv.export_memoria(str(tmp_path / "memoria.xlsx"), "Juliaca", CDB, XLSX, pier="P1a", story="N1",
                             hm=37.25, sign="inverted", delta_u=5.0)
    assert out["approved"] is False and len(out["runs"]) == 3 and out["unverified_articles"] > 0
    wb = openpyxl.load_workbook(out["path"])
    assert "SIN APROBAR" in str(wb["Resumen"]["A3"].value)
    assert {"Resumen", "Artículos"} <= set(wb.sheetnames)


def test_biaxial_check_is_traced_and_not_softer_than_the_axis_checks():
    bi = srv.check_wall_biaxial(CDB, XLSX, pier="P1a", sign="inverted")
    uni = srv.check_wall(CDB, XLSX, pier="P1a", sign="inverted")
    assert bi["combinations"] == uni["combinations"] and bi["run_id"]
    assert bi["max_demand_capacity"] >= 0.98 * uni["max_demand_capacity"]
    stored = runs.get(bi["run_id"])
    assert "E060_2009.10.2" in {a["code"] for a in stored["articles"]}
