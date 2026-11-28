"""Regression tests for the findings of the external review of the PR (one section per finding)."""

import pytest

from placaia import core
from placaia import etabs_section as es
from placaia import mcp_server as srv
from placaia.etabs_section import Layout, Segment

LAYOUT = Layout(core_bar='3/4"', core_length=60, core_spacing=15, web_bar='3/8"', web_spacing=20, cover=6)
HEADER = "Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3\n"


def _section(tmp_path):
    wall = es.build_wall([Segment((0, 0), (0, 300), 25)], axis_angle=90, fc_mpa=21, fy_kg_cm2=4200, layout=LAYOUT)
    return wall, str(es.save(wall, tmp_path / "w.json", source={"pier": "PX", "story": "N1"}))


# ---------- 2. non-finite D/C never reaches Python as null ----------

def test_combination_above_pure_compression_is_flagged_not_null(tmp_path):
    wall, sec = _section(tmp_path)
    forces = [{"story": "N1", "pier": "PX", "combo": "C", "location": "Bottom", "p": -1e5, "v2": 0.0, "v3": 0.0,
               "t": 0.0, "m2": 5.0, "m3": 20.0}]
    bi = core.check_biaxial(wall, forces)
    assert bi["checks"][0]["demand_capacity"] == 999.0 and bi["checks"][0]["out_of_range"] is True
    assert bi["max_demand_capacity"] == 999.0 and bi["passes"] is False and bi["out_of_range"] is True
    uni = core.verify(wall, forces)
    assert uni["max_demand_capacity"] == 999.0 and uni["checks"][0]["strong"]["out_of_range"] is True


def test_check_tools_fail_the_combination_instead_of_crashing(tmp_path):
    _, sec = _section(tmp_path)
    csv = tmp_path / "f.csv"
    csv.write_text(HEADER + "N1,PX,Ok,Bottom,-50,5,0,0,0,20\nN1,PX,Crush,Bottom,-100000,5,0,0,5,20\n",
                   encoding="utf-8")
    bi = srv.check_wall_biaxial(sec, str(csv), pier="PX")
    assert bi["passes"] is False and bi["out_of_range"] is True and bi["failures"] == 1
    assert bi["governing"][0]["combo"] == "Crush" and bi["governing"][0]["out_of_range"] is True
    assert bi["governing"][0]["dc"] == 999.0
    uni = srv.check_wall(sec, str(csv), pier="PX")
    assert uni["passes"] is False and uni["out_of_range"] is True
    assert uni["failures"][0]["combo"] == "Crush" and uni["failures"][0]["out_of_range"] is True

