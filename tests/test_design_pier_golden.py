"""Regression: the optimised design_pier returns bit-identical results to the capture taken before the
speed-up work (8 stories x 5 combinations on a two-web H section). Regenerate the golden file ONLY for an
intentional engine change: `python tests/bench_design_pier.py --golden`."""

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
import bench_design_pier as bench  # noqa: E402

GOLDEN = Path(__file__).parent / "golden" / "design_pier_bench.json"


def test_design_pier_matches_the_golden_capture(monkeypatch, tmp_path):
    bench.install(monkeypatch)
    out = str(tmp_path / "out")
    snap = bench.snapshot(bench.call(out), out)
    golden = json.loads(GOLDEN.read_text(encoding="utf-8"))
    assert snap == golden


OPT_GOLDEN = Path(__file__).parent / "golden" / "optimize_layout_bench.json"
RETRY_SCENARIOS = {  # name: (weak-axis moment scale, story, stories); the biaxial check rejects the P-M winner
    "g12_25": (25, "N1", ["N1", "N2"]),
    "g56_40": (40, "N5", ["N5", "N6", "N7", "N8"]),
    "g12_60": (60, "N1", ["N1", "N2"]),  # no layout passes the biaxial check at all
    "g56_60": (60, "N5", ["N5", "N6", "N7", "N8"]),
}


@pytest.mark.parametrize("name", sorted(RETRY_SCENARIOS))
def test_optimize_layout_biaxial_retries_match_the_golden_capture(monkeypatch, tmp_path, name):
    """The captured results come from the code before the speed-up: same layout, same biaxial tries, same
    counts, same section file (hash), also when the search has to go past the first P-M winner."""
    import hashlib

    from placaia import mcp_server as srv

    bench.install(monkeypatch)
    m2, story, stories = RETRY_SCENARIOS[name]
    forces = tmp_path / f"f{m2}.csv"  # the section file records the name of its forces file
    forces.write_text("\n".join(bench.forces_rows(m2)) + "\n", encoding="utf-8")
    section = tmp_path / f"{name}.json"
    res = srv.optimize_layout("PX", story, str(forces), str(section), stories=stories, criterio="e060")
    got = {k: v for k, v in res.items() if k not in ("run_id", "fingerprint", "section", "criterio")}
    got["file_sha256"] = (hashlib.sha256(section.read_text(encoding="utf-8").replace(str(tmp_path), "<OUT>")
                                         .encode("utf-8")).hexdigest() if section.exists() else None)
    expected = json.loads(OPT_GOLDEN.read_text(encoding="utf-8"))[name]
    assert got == expected
