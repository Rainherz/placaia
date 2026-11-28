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
