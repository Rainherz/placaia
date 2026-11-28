"""The no-AI command line uses the same engine tools as the agent."""

import json
from pathlib import Path

import pytest

from placaia import cli, etabs_live
from placaia import mcp_server as srv
from test_design_pier import LEVELS, STORIES, fake_etabs  # noqa: F401  (fixture: ETABS simulated)
from test_seismic import fake as fake_seismic  # noqa: F401  (fixture: ETABS with seismic cases)

ROOT = Path(__file__).resolve().parents[1] / "fixtures"


def test_check_accepts_cdb_and_json_sections_with_biaxial(capsys, tmp_path):
    code = cli.main(["check", "--cdb", str(ROOT / "p1a/source/P1A.CDB"), "--etabs",
                     str(ROOT / "p1a/source/diseno_P1A.xlsx"), "--pier", "P1a", "--sign", "inverted", "--biaxial"])
    out = capsys.readouterr().out
    assert code == 0 and "CUMPLE" in out and "Biaxial" in out and "corrida:" in out

    code = cli.main(["check", "--cdb", str(ROOT / "etabs_section/rect.json"), "--etabs",
                     str(ROOT / "etabs_section/forces.csv"), "--dxf", str(tmp_path / "r.dxf")])
    assert code in (0, 1) and (tmp_path / "r.dxf").exists()


# --- machine-readable output for the desktop app (`--json`) -------------------------------------


def _json_out(capsys) -> dict:
    out = capsys.readouterr().out
    assert out.isascii()  # safe on any console code page (cp1252 pipes on Windows)
    return json.loads(out)  # the WHOLE stdout must be one JSON document


def _status(**over) -> dict:
    base = {"model": "edificio.EDB", "version": "22.1", "units": 12, "analysed": True,
            "piers": ["P1", "P2"], "stories": ["N3", "N2", "N1"], "combos": ["Comb1", "Comb2"]}
    return {**base, **over}


def test_status_json_prints_only_the_model_summary(capsys, monkeypatch):
    monkeypatch.setattr(etabs_live, "connect", lambda: object())
    monkeypatch.setattr(etabs_live, "status", lambda m: _status())
    assert cli.main(["status", "--json"]) == 0
    assert _json_out(capsys) == _status()


def test_status_without_json_is_human_text(capsys, monkeypatch):
    monkeypatch.setattr(etabs_live, "connect", lambda: object())
    monkeypatch.setattr(etabs_live, "status", lambda m: _status(analysed=False))
    assert cli.main(["status"]) == 0
    out = capsys.readouterr().out
    assert "edificio.EDB" in out and "P1" in out
    with pytest.raises(json.JSONDecodeError):
        json.loads(out)


def test_status_json_reports_etabs_closed_as_json_error(capsys, monkeypatch):
    def closed():
        raise etabs_live.EtabsNotOpen("ETABS no está abierto (o no expone su API)")

    monkeypatch.setattr(etabs_live, "connect", closed)
    assert cli.main(["status", "--json"]) == 2
    res = _json_out(capsys)
    assert res["kind"] == "etabs_not_open" and "ETABS no está abierto" in res["error"]


def test_displacement_json_picks_the_larger_case(capsys, monkeypatch):
    monkeypatch.setattr(etabs_live, "connect", lambda: object())
    monkeypatch.setattr(etabs_live, "wall_height_and_top_displacement", lambda model, pier, output: {
        "pier": pier, "output": output, "hm_m": 11.1, "stories_m": LEVELS, "two_stories_m": 5.7,
        "top_elastic_displacement_cm": 1.0 if output == "SX" else 0.4, "axis_angle": 90.0})
    assert cli.main(["displacement", "--pier", "P1", "--cases", "SX,SY", "--json"]) == 0
    res = _json_out(capsys)
    assert res["pier"] == "P1" and res["seismic_case"] == "SX"
    assert res["hm_m"] == 11.1 and res["two_stories_m"] == 5.7 and res["stories_m"] == LEVELS
    assert res["top_elastic_displacement_cm"] == 1.0
    assert res["per_case"] == {"SX": 1.0, "SY": 0.4}


def test_displacement_json_error_is_json_with_nonzero_exit(capsys, monkeypatch):
    monkeypatch.setattr(etabs_live, "connect", lambda: object())

    def boom(model, pier, output):
        raise ValueError(f"el pier {pier} no tiene muros")

    monkeypatch.setattr(etabs_live, "wall_height_and_top_displacement", boom)
    assert cli.main(["displacement", "--pier", "PZ", "--cases", "SX", "--json"]) == 2
    assert "no tiene muros" in _json_out(capsys)["error"]


def test_design_json_prints_the_summary_and_keeps_stdout_clean(fake_etabs, capsys):  # noqa: F811
    out = fake_etabs / "out"
    code = cli.main(["design", "--pier", "PX", "--out", str(out), "--r", "4.86", "--drift", "4.131",
                     "--combos", "Comb1,Comb2", "--seismic", "SDX,SDY", "--json"])
    res = _json_out(capsys)
    assert code == 0 and res["complete"] and res["pier"] == "PX"
    assert res["hm_m"] == pytest.approx(11.1) and res["delta_u_cm"] == pytest.approx(4.131)
    assert all(g["found"] and Path(g["section"]).exists() for g in res["groups"])
    assert json.loads((out / "resultado_design.json").read_text(encoding="utf-8"))["pier"] == "PX"


def test_design_without_json_keeps_the_human_report(fake_etabs, capsys):  # noqa: F811
    cli.main(["design", "--pier", "PX", "--out", str(fake_etabs / "out"), "--r", "4.86", "--drift", "4.131",
              "--combos", "Comb1,Comb2", "--seismic", "SDX"])
    assert "SIN APROBAR" in capsys.readouterr().out


def test_design_json_forwards_signs_and_mua_and_silences_stray_prints(monkeypatch, tmp_path, capsys):
    seen = {}

    def fake(pier, out_dir, **kw):
        seen.update(kw, pier=pier)
        print("stray print inside the design")  # must go to stderr, never to stdout
        return {"pier": pier, "found": True, "complete": True, "groups": [], "steel_total_kg": 0.0}

    monkeypatch.setattr(srv, "design_pier", fake)
    code = cli.main(["design", "--pier", "P1", "--out", str(tmp_path), "--r", "4.86", "--drift", "4.131",
                     "--combos", "A", "--seismic", "SX", "--sign", "inverted", "--mua", "critical_max", "--json"])
    res = _json_out(capsys)
    assert code == 0 and res["pier"] == "P1"
    assert seen["signs"] == ["inverted"] and seen["mua_at"] == "critical_max" and seen["r"] == 4.86


def test_design_json_incomplete_exits_1_with_the_summary(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(srv, "design_pier", lambda pier, out_dir, **kw: {
        "pier": pier, "found": False, "complete": False, "groups": [], "steel_total_kg": 0.0})
    code = cli.main(["design", "--pier", "P1", "--out", str(tmp_path), "--r", "4", "--drift", "3",
                     "--combos", "A", "--seismic", "SX", "--json"])
    assert code == 1 and _json_out(capsys)["complete"] is False


def test_design_json_etabs_closed_is_a_json_error(monkeypatch, tmp_path, capsys):
    def closed(pier, out_dir, **kw):
        raise etabs_live.EtabsNotOpen("ETABS no está abierto (o no expone su API)")

    monkeypatch.setattr(srv, "design_pier", closed)
    code = cli.main(["design", "--pier", "P1", "--out", str(tmp_path), "--r", "4", "--drift", "3",
                     "--combos", "A", "--seismic", "SX", "--json"])
    res = _json_out(capsys)
    assert code == 2 and res["kind"] == "etabs_not_open"


def test_building_json_lists_every_group_with_its_section_file(fake_etabs, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setattr(etabs_live, "status", lambda model: {
        "model": "fake.EDB", "piers": ["PX"], "stories": list(reversed(STORIES))})
    code = cli.main(["building", "--out", str(fake_etabs / "edificio"), "--r", "4.86", "--drift", "4.131",
                     "--combos", "Comb1,Comb2", "--seismic", "SDX", "--json"])
    res = _json_out(capsys)
    assert code == 0 and set(res["designed"]) == {"PX"} and res["skipped"] == {}
    pier = res["designed"]["PX"]
    assert pier["hm_m"] == pytest.approx(11.1) and pier["delta_u_cm"] == pytest.approx(4.131)
    for g in pier["groups"]:
        assert Path(g["section"]).exists() and g["flexure_ok"] and g["shear"] and g["dxf"] and g["memoria"]


def test_seismic_json_reports_both_directions_and_exits_1_when_scaling_is_needed(fake_seismic, capsys):  # noqa: F811
    code = cli.main(["seismic", "--static", "SISMOX,SISMOY", "--dynamic", "SX,SY", "--regular", "no", "--json"])
    res = _json_out(capsys)
    assert code == 1 and res["ok"] is False and res["regular"] is False and res["run_id"]
    x, y = res["directions"]
    assert (x["direction"], y["direction"]) == ("X", "Y")
    assert x["min_dynamic_shear"]["ok"] and x["min_dynamic_shear"]["ratio"] == pytest.approx(0.9606, abs=1e-4)
    assert y["min_dynamic_shear"]["scale_factor"] == pytest.approx(0.9 * 2300.0 / 1500.0)
    assert {w["kind"] for w in res["warnings"]} == {"not_unidirectional", "equilibrium_mismatch"}


def test_seismic_json_exits_0_when_every_direction_complies(fake_seismic, capsys):  # noqa: F811
    code = cli.main(["seismic", "--static", "SISMOX", "--dynamic", "SX", "--regular", "yes", "--json"])
    res = _json_out(capsys)
    assert code == 0 and res["ok"] is True and res["regular"] is True
    assert res["directions"][0]["min_dynamic_shear"]["required_ratio"] == 0.80


def test_seismic_without_json_is_human_text(fake_seismic, capsys):  # noqa: F811
    code = cli.main(["seismic", "--static", "SISMOX,SISMOY", "--dynamic", "SX,SY", "--regular", "no"])
    out = capsys.readouterr().out
    assert code == 1 and "SISMOX" in out and "kN" in out and "tonf" in out and "AVISO" in out
    with pytest.raises(json.JSONDecodeError):
        json.loads(out)


def test_seismic_json_errors_are_json_with_exit_2(fake_seismic, capsys, monkeypatch):  # noqa: F811
    assert cli.main(["seismic", "--static", "SISMOX,SISMOY", "--dynamic", "SX", "--regular", "no", "--json"]) == 2
    assert "mismo número" in _json_out(capsys)["error"]

    def closed():
        raise etabs_live.EtabsNotOpen("ETABS no está abierto (o no expone su API)")

    monkeypatch.setattr(etabs_live, "connect", closed)
    assert cli.main(["seismic", "--static", "SISMOX", "--dynamic", "SX", "--regular", "no", "--json"]) == 2
    assert _json_out(capsys)["kind"] == "etabs_not_open"


def test_seismic_requires_the_regularity_choice():
    with pytest.raises(SystemExit):
        cli.main(["seismic", "--static", "SISMOX", "--dynamic", "SX"])
    with pytest.raises(SystemExit):
        cli.main(["seismic", "--static", "SISMOX", "--dynamic", "SX", "--regular", "maybe"])


# --- placaia improve: alternatives of a designed pier (engine only, never applied) ---------------


def _comparison(**over):
    entry = {"id": "actual", "label": "Diseño actual", "kind": "baseline", "changes": [], "applicable": True,
             "requires_engineer_decision": False, "decision": None, "note": None, "found": True, "complete": True,
             "shear_ok": True, "steel_total_kg": 120.0, "max_demand_capacity": 0.8, "delta_steel_kg": 0.0,
             "delta_max_demand_capacity": 0.0, "rank": 2, "files": {"sections": [], "dxf": [], "memoria": []},
             "run_id": "r0", "design": {"pier": "P4", "groups": []}}
    alt = {**entry, "id": "groups_3", "label": "3 grupos de pisos", "kind": "groups", "steel_total_kg": 100.0,
           "delta_steel_kg": -20.0, "rank": 1, "changes": ["De 2 a 3 grupos de pisos"]}
    doc = {"pier": "P4", "mua_at": "base", "max_groups": 2, "baseline": entry, "alternatives": [alt],
           "ranking": ["groups_3", "actual"], "suggested": "groups_3", "notes": [], "section_change": None}
    return {**doc, **over}


def test_improve_json_forwards_the_design_options_and_writes_the_comparison(monkeypatch, tmp_path, capsys):
    seen = {}

    def fake(pier, out_dir, **kw):
        seen.update(kw, pier=pier, out_dir=out_dir)
        print("stray print inside the improvement")  # must go to stderr
        return _comparison()

    monkeypatch.setattr(srv, "improve_pier", fake)
    code = cli.main(["improve", "--pier", "P4", "--out", str(tmp_path), "--r", "4.86", "--drift", "4.131",
                     "--combos", "A,B", "--seismic", "SX", "--sign", "inverted", "--mua", "critical_max",
                     "--max-groups", "2", "--baseline", str(tmp_path / "resultado_design.json"), "--json"])
    res = _json_out(capsys)
    assert code == 0 and res["suggested"] == "groups_3" and res["alternatives"][0]["id"] == "groups_3"
    assert seen["pier"] == "P4" and seen["signs"] == ["inverted"] and seen["mua_at"] == "critical_max"
    assert seen["combos"] == ["A", "B"] and seen["baseline_path"].endswith("resultado_design.json")
    assert json.loads((tmp_path / "resultado_improve.json").read_text(encoding="utf-8"))["pier"] == "P4"


def test_improve_without_baseline_designs_from_scratch_and_the_human_report_lists_the_ranking(monkeypatch, tmp_path, capsys):
    seen = {}
    monkeypatch.setattr(srv, "improve_pier", lambda pier, out_dir, **kw: seen.update(kw) or _comparison())
    code = cli.main(["improve", "--pier", "P4", "--out", str(tmp_path), "--r", "4", "--drift", "3",
                     "--combos", "A", "--seismic", "SX"])
    out = capsys.readouterr().out
    assert code == 0 and seen["baseline_path"] is None
    assert "3 grupos de pisos" in out and "-20" in out and "SIN APROBAR" in out


def test_improve_exits_1_when_even_the_best_option_is_incomplete(monkeypatch, tmp_path, capsys):
    best = {**_comparison()["alternatives"][0], "complete": False}
    monkeypatch.setattr(srv, "improve_pier", lambda pier, out_dir, **kw: _comparison(alternatives=[best]))
    code = cli.main(["improve", "--pier", "P4", "--out", str(tmp_path), "--r", "4", "--drift", "3",
                     "--combos", "A", "--seismic", "SX", "--json"])
    assert code == 1 and _json_out(capsys)["pier"] == "P4"


def test_improve_etabs_closed_is_a_json_error(monkeypatch, tmp_path, capsys):
    def closed(pier, out_dir, **kw):
        raise etabs_live.EtabsNotOpen("ETABS no está abierto (o no expone su API)")

    monkeypatch.setattr(srv, "improve_pier", closed)
    code = cli.main(["improve", "--pier", "P4", "--out", str(tmp_path), "--r", "4", "--drift", "3",
                     "--combos", "A", "--seismic", "SX", "--json"])
    assert code == 2 and _json_out(capsys)["kind"] == "etabs_not_open"


def test_context_json_reads_the_open_model_and_saves_modelo_etabs(monkeypatch, tmp_path, capsys):
    from placaia import etabs_context

    monkeypatch.setattr(etabs_live, "connect", lambda: object())
    seen = {}

    def write_for(model, folder, **kw):
        seen["folder"], seen["kw"] = folder, kw
        return {"format": "placaia-context/1", "path": str(Path(folder) / "modelo_etabs.json"), "warnings": ["x"],
                "counts": {"stories": 2, "columns": 3, "beams": 4, "slabs": 1, "walls": 2}}

    monkeypatch.setattr(etabs_context, "write_for", write_for)
    code = cli.main(["context", "--out", str(tmp_path), "--json"])
    res = _json_out(capsys)
    assert code == 0 and res["counts"]["columns"] == 3 and Path(seen["folder"]) == tmp_path
    assert seen["kw"] == {"sismo": True, "drift_factor": None}  # the seismic response is read by default
    assert cli.main(["context", "--out", str(tmp_path), "--sin-sismo", "--drift-factor", "6.8", "--json"]) == 0
    _json_out(capsys)
    assert seen["kw"] == {"sismo": False, "drift_factor": 6.8}
    assert cli.main(["context", "--out", str(tmp_path)]) == 0
    assert "3 columnas" in capsys.readouterr().out


def test_context_json_reports_etabs_closed_as_json_error(monkeypatch, tmp_path, capsys):
    def closed():
        raise etabs_live.EtabsNotOpen("ETABS no está abierto (o no expone su API)")

    monkeypatch.setattr(etabs_live, "connect", closed)
    code = cli.main(["context", "--out", str(tmp_path), "--json"])
    assert code == 2 and _json_out(capsys)["kind"] == "etabs_not_open"
