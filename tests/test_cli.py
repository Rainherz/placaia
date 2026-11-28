"""The no-AI command line uses the same engine tools as the agent."""

from pathlib import Path

from placaia import cli

ROOT = Path(__file__).resolve().parents[1] / "fixtures"


def test_check_accepts_cdb_and_json_sections_with_biaxial(capsys, tmp_path):
    code = cli.main(["check", "--cdb", str(ROOT / "p1a/source/P1A.CDB"), "--etabs",
                     str(ROOT / "p1a/source/diseno_P1A.xlsx"), "--pier", "P1a", "--sign", "inverted", "--biaxial"])
    out = capsys.readouterr().out
    assert code == 0 and "CUMPLE" in out and "Biaxial" in out and "corrida:" in out

    code = cli.main(["check", "--cdb", str(ROOT / "etabs_section/rect.json"), "--etabs",
                     str(ROOT / "etabs_section/forces.csv"), "--dxf", str(tmp_path / "r.dxf")])
    assert code in (0, 1) and (tmp_path / "r.dxf").exists()
