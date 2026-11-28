"""ETABS model generator from a structural proposal, against a recording stand-in for the API."""

import json

import pytest

from placaia import etabs_live, etabs_model
from placaia import mcp_server as srv

PROPOSAL = {
    "format": "placaia-proposal/1",
    "stories": [{"name": "N1", "z_bottom_m": 0, "z_top_m": 3}, {"name": "N2", "z_bottom_m": 3, "z_top_m": 6}],
    "grids": {"x": [{"label": "A", "x_m": 0}, {"label": "B", "x_m": 6}],
              "y": [{"label": "1", "y_m": 0}, {"label": "2", "y_m": 8}]},
    "materials": {"concrete": {"fc_MPa": 28, "E_MPa": 24870, "gamma_kN_m3": 24, "poisson": 0.2},
                  "steel": {"fy_MPa": 420, "E_MPa": 200000}},
    "walls": [{"id": "W1", "pier": "PX1", "x1_m": 0, "y1_m": 0, "x2_m": 3, "y2_m": 0, "t_m": 0.2,
               "stories": ["N1", "N2"]}],
    "columns": [{"id": "C1", "x_m": 6, "y_m": 8, "b_m": 0.3, "h_m": 0.3, "stories": ["N1", "N2"]}],
    "beams": [{"id": "V1", "x1_m": 0, "y1_m": 8, "x2_m": 3, "y2_m": 8, "b_m": 0.25, "h_m": 0.5, "stories": ["N2"]}],
    "slabs": {"type": "maciza", "t_m": 0.15},
    "openings": [{"id": "ESC", "x0_m": 2, "y0_m": 3, "x1_m": 4, "y1_m": 5}],
    "loads": {"dead_kN_m2": {"acabados": 1, "tabiqueria": 1, "instalaciones": 0.25},
              "live_kN_m2": {"tipico": 2, "cubierta": 1}},
}


class Api:
    """Records calls; returns ETABS-shaped values (by-ref outputs first, return code last)."""

    def __init__(self, log, name=""):
        self._log, self._name = log, name

    def __getattr__(self, attr):
        return Api(self._log, f"{self._name}.{attr}" if self._name else attr)

    def __call__(self, *args):
        self._log.append((self._name, args))
        n = len(self._log)
        if self._name == "AreaObj.AddByCoord":
            return [args[1], args[2], args[3], f"A{n}", 0]
        if self._name == "FrameObj.AddByCoord":
            return [f"F{n}", 0]
        if self._name == "Diaphragm.GetNameList":
            return [1, ("D1",), 0]
        if self._name == "PointObj.GetNameList":
            return [3, ("p0", "p1", "p2"), 0]
        if self._name == "PointObj.GetCoordCartesian":
            return [0.0, 0.0, 0.0 if args[0] != "p2" else 3.0, 0]
        if self._name == "DatabaseTables.GetTableForEditingArray":
            return [1, ("Name", "Period", "Value", "DampRatio", "GUID"), 0, (), 0]
        if self._name == "DatabaseTables.ApplyEditedTables":
            return [0, 0, 0, 0, "", 0]
        if self._name == "GetModelIsLocked":
            return True
        return 0


def test_build_translates_every_element_and_load():
    log = []
    created = etabs_model.build(Api(log), PROPOSAL)
    assert created == {"walls": 2, "columns": 2, "beams": 1, "slabs": 2, "openings": 2, "base_joints": 2}
    calls = [c for c, _ in log]
    assert calls.count("AreaObj.SetPier") == 2 and ("PierLabel.SetPier", ("PX1",)) in log
    walls = [a for c, a in log if c == "AreaObj.AddByCoord" and a[5] == "PL20"]
    assert walls[0][1:4] == ([0, 3, 3, 0], [0, 0, 0, 0], [0, 0, 3, 3])  # vertical panel of story N1
    cm = [a for c, a in log if c == "AreaObj.SetLoadUniform" and a[1] == "CM"]
    assert all(a[2] == pytest.approx(2.25) for a in cm)  # 1 + 1 + 0.25 kN/m²
    roof = [a for c, a in log if c == "AreaObj.SetLoadUniform" and a[1] == "CVT"]
    assert len(roof) == 1 and roof[0][2] == 1
    assert calls.count("AreaObj.SetOpening") == 2 and calls.count("PointObj.SetRestraint") == 2
    assert ("PropMaterial.SetWeightAndMass", ("CONC", 1, 24)) in log


def test_create_model_tool_requires_the_engineer_and_uses_the_engine_spectrum(tmp_path, monkeypatch):
    path = tmp_path / "p.json"
    path.write_text(json.dumps(PROPOSAL), encoding="utf-8")
    with pytest.raises(PermissionError, match="CIP"):
        srv.etabs_create_model(str(path), str(tmp_path / "m.EDB"), approved_by="", cip="")
    log = []
    monkeypatch.setattr(etabs_live, "connect", lambda: Api(log))
    factors = {"z": 0.35, "u": 1.0, "s": 1.15, "tp": 0.6, "tl": 2.0, "r": 6.0}
    # Review of #1 (#9): the short-period branch is the engineer's call, never a silent default.
    with pytest.raises(ValueError, match="short_period"):
        srv.etabs_create_model(str(path), str(tmp_path / "m.EDB"), approved_by="Ing. Prueba", cip="12345",
                               seismic=factors)
    res = srv.etabs_create_model(str(path), str(tmp_path / "m.EDB"), approved_by="Ing. Prueba", cip="12345",
                                 seismic={**factors, "short_period": True})
    assert res["analysed"] and res["seismic"] and res["piers"] == ["PX1"] and res["run_id"]
    assert all(not a["verified"] for a in res["articles"])
    rs = [a for c, a in log if c == "LoadCases.ResponseSpectrum.SetLoads"]
    assert {a[2][0] for a in rs} == {"U1", "U2"} and all(a[3] == ["E030"] for a in rs)


def test_loading_a_spectrum_keeps_the_other_user_functions():
    fields = ("Name", "Period", "Value", "DampRatio", "GUID")
    existing = ("UnifRS", "0", "1", "0,05", "g1", None, "1", "1", None, None,
                "ESPXX", "0", "2", "0,05", "g2", None, "1", "2", None, None)
    sent = {}

    class Tables:
        def GetTableForEditingArray(self, key, group):
            return [1, fields, 4, existing, 0]

        def SetTableForEditingArray(self, key, version, flds, n, data):
            sent["n"], sent["data"] = n, list(data)
            return [0]

        def ApplyEditedTables(self, log):
            return [0, 0, 0, 0, "", 0]

    model = type("M", (), {"DatabaseTables": Tables()})()
    etabs_model._set_user_function(model, "ESPYY", [0.0, 1.0], [3.0, 3.0])
    names = [sent["data"][i * 5] for i in range(sent["n"])]
    assert sent["n"] == 6 and names.count("UnifRS") == 1 and names.count("ESPXX") == 1 and names.count("ESPYY") == 2


@pytest.mark.parametrize("point", [".", ","])
def test_spectrum_numbers_follow_the_windows_decimal_separator(monkeypatch, point):
    # Review of #1 (#7): a comma was always written, which an en-US ETABS reads as a thousands separator.
    sent = {}

    class Tables:
        def GetTableForEditingArray(self, key, group):
            return [1, ("Name", "Period", "Value", "DampRatio", "GUID"), 0, (), 0]

        def SetTableForEditingArray(self, key, version, flds, n, data):
            sent["data"] = list(data)
            return [0]

        def ApplyEditedTables(self, log):
            return [0, 0, 0, 0, "", 0]

    monkeypatch.setattr(etabs_model, "_decimal_point", lambda: point)
    etabs_model._set_user_function(type("M", (), {"DatabaseTables": Tables()})(), "E030", [0.02], [2.5])
    period, value, damping = sent["data"][1:4]
    other = "," if point == "." else "."
    assert period == f"0{point}0200000000" and value == f"2{point}5000000000" and damping.startswith(f"0{point}05")
    assert other not in period + value + damping
