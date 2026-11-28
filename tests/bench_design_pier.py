"""Realistic design_pier benchmark without ETABS: 8 stories x 5 combinations (Top/Bottom, Max/Min) on an
H-shaped multi-web pier. Used by the golden regression test and by `python tests/bench_design_pier.py`
(cProfile summary)."""

from __future__ import annotations

import cProfile
import io
import os
import pstats
import sys
import tempfile
import time
from pathlib import Path

from placaia import etabs_live
from placaia import etabs_section as es
from placaia import mcp_server as srv
from placaia.etabs_section import Segment

STORIES = [f"N{k}" for k in range(1, 9)]
LEVELS = {st: [round(2.7 * k, 3), round(2.7 * (k + 1), 3)] for k, st in enumerate(STORIES)}
COMBOS = ["Comb1", "Comb2", "Comb3", "Comb4", "Comb5"]
# Two parallel 4 m webs joined by a 3 m flange at mid-length: an H section with two webs along local 2.
SEGMENTS = [Segment((0, 0), (0, 400), 25), Segment((300, 0), (300, 400), 25), Segment((0, 200), (300, 200), 25)]


class FakeModel:
    def GetModelFilename(self, full):
        return "fake.EDB"


def forces_rows(m2_scale: float = 1.0) -> list[str]:
    rows = ["Story,Pier,Output Case,Location,P,V2,V3,T,M2,M3"]
    n = len(STORIES)
    for k, st in enumerate(STORIES):
        scale = n - k
        for ci, combo in enumerate(("Comb1", "Comb2", "Comb3 Max", "Comb3 Min", "Comb4", "Comb5 Max", "Comb5 Min")):
            sgn = -1 if combo.endswith("Min") else 1
            for loc in ("Top", "Bottom"):
                f = 1.0 + 0.07 * ci + (0.12 if loc == "Bottom" else 0.0)
                rows.append(f"{st},PX,{combo},{loc},{-95 * scale * f:.3f},{sgn * 22 * scale * f:.3f},{2 + ci},0,"
                            f"{float(f'{sgn * (6 + ci) * f:.3f}') * m2_scale:.3f},{sgn * 260 * scale * f:.3f}")
    return rows


def install(monkeypatch) -> None:
    rows = forces_rows()

    def export(out_path, combos, piers=None):
        Path(out_path).write_text("\n".join(rows) + "\n", encoding="utf-8")
        return {"path": out_path, "rows": len(rows) - 1}

    monkeypatch.setattr(srv, "etabs_export_pier_forces", export)
    monkeypatch.setattr(srv, "_save_context", lambda model, folder, *a: {"warnings": []})  # the engine result is what is captured
    monkeypatch.setattr(etabs_live, "connect", lambda: FakeModel())
    monkeypatch.setattr(etabs_live, "wall_height_and_top_displacement", lambda model, pier, output: {
        "output": output, "hm_m": 21.6, "stories_m": LEVELS, "two_stories_m": 10.8,
        "top_elastic_displacement_cm": 3.0 if output == "SDX" else 1.2, "axis_angle": 90.0})
    monkeypatch.setattr(es, "read_segments", lambda model, pier, story: (list(SEGMENTS), 90.0, 24.5))


def call(out_dir: str) -> dict:
    return srv.design_pier("PX", out_dir, r=4.86, drift_factor=4.131, combos=COMBOS,
                           seismic_cases=["SDX", "SDY"], max_groups=3, waste=0.05, project="Bench", criterio="e060")


_NEW_KEYS = ("run_id", "fingerprint", "check_runs", "criterio", "criterio_id", "redundante", "advertencias", "label",
             "hx_limit")


def snapshot(res: dict, out_dir: str) -> dict:
    """The deterministic content of a design_pier result: everything but run ids, fingerprints and the
    temporary output directory (replaced by <OUT>); section JSONs are reduced to their SHA-256 (taken after the
    same replacement) so file contents are compared bit for bit."""
    import hashlib
    import json

    out = str(Path(out_dir))
    variants = {out, out.replace("\\", "/"), json.dumps(out)[1:-1]}

    def scrub(text: str) -> str:
        for v in sorted(variants, key=len, reverse=True):
            text = text.replace(v, "<OUT>")
        return text

    def walk(x):
        if isinstance(x, dict):
            # the criterion block and its companions are new keys the E.060 capture never had
            return {k: walk(v) for k, v in x.items() if k not in _NEW_KEYS}
        if isinstance(x, list):
            return [walk(v) for v in x]
        return x

    snap = json.loads(scrub(json.dumps(walk(res), sort_keys=True)))
    files = {}
    for g in res["groups"]:
        if g.get("section"):
            data = scrub(Path(g["section"]).read_text(encoding="utf-8"))
            files[Path(g["section"]).name] = hashlib.sha256(data.encode("utf-8")).hexdigest()
    snap["section_sha256"] = files
    snap["forces_sha256"] = hashlib.sha256(Path(res["forces"]).read_bytes()).hexdigest()
    return snap


def time_stages(fn):
    """Run `fn()` with inclusive wall-clock timers around the pipeline stages; returns (result, table)."""
    import functools

    from placaia import _core, core, etabs_section, opt, runs

    targets = [(srv, n) for n in ("group_pier_stories", "optimize_layout", "check_wall", "check_wall_biaxial",
                                  "design_shear", "check_boundary_elements", "export_dxf", "export_memoria",
                                  "core_confinement", "etabs_build_section", "_built_wall")]
    targets += [(es, "read_segments"), (etabs_live, "wall_height_and_top_displacement"), (etabs_live, "connect")]
    targets += [(runs, "record"), (etabs_section, "build_wall"), (opt, "optimize"), (core, "check_biaxial"),
                (core, "verify")]
    totals: dict[str, list[float]] = {}
    saved = []
    for mod, name in targets:
        orig = getattr(mod, name)
        saved.append((mod, name, orig))

        def make(orig, key):
            @functools.wraps(orig)
            def w(*a, **k):
                t = time.perf_counter()
                try:
                    return orig(*a, **k)
                finally:
                    e = totals.setdefault(key, [0.0, 0])
                    e[0] += time.perf_counter() - t
                    e[1] += 1
            return w

        setattr(mod, name, make(orig, f"{mod.__name__.split('.')[-1]}.{name}"))
    t0 = time.perf_counter()
    try:
        res = fn()
    finally:
        for mod, name, orig in saved:
            setattr(mod, name, orig)
    total = time.perf_counter() - t0
    lines = [f"{'stage (inclusive)':<34}{'calls':>7}{'seconds':>10}"]
    for k, (sec, n) in sorted(totals.items(), key=lambda kv: -kv[1][0]):
        lines.append(f"{k:<34}{n:>7}{sec:>10.2f}")
    lines.append(f"{'TOTAL design_pier':<34}{1:>7}{total:>10.2f}")
    return res, "\n".join(lines)


def main() -> None:
    from _pytest.monkeypatch import MonkeyPatch  # reuse the fixture's patching without pytest's runner

    tmp = tempfile.mkdtemp(prefix="placaia-bench-")
    os.environ["PLACAIA_RUNS_DB"] = str(Path(tmp) / "runs.sqlite")
    mp = MonkeyPatch()
    install(mp)
    out = str(Path(tmp) / "out")
    if "--golden" in sys.argv:
        import json

        snap = snapshot(call(out), out)
        gp = Path(__file__).parent / "golden" / "design_pier_bench.json"
        gp.parent.mkdir(exist_ok=True)
        gp.write_text(json.dumps(snap, indent=1, sort_keys=True), encoding="utf-8")
        print("golden written", gp)
        return
    if "--time" in sys.argv:
        t0 = time.perf_counter()
        res = call(out)
        print(f"design_pier wall time: {time.perf_counter() - t0:.2f} s found={res['found']} complete={res['complete']}")
        return
    if "--stages" in sys.argv:
        res, table = time_stages(lambda: call(out))
        print(table)
        return
    prof = cProfile.Profile()
    t0 = time.perf_counter()
    prof.enable()
    res = call(out)
    prof.disable()
    wall = time.perf_counter() - t0
    print(f"design_pier wall time (cProfile on): {wall:.2f} s; found={res['found']} complete={res['complete']} "
          f"groups={[(g['stories'], g.get('layout')) for g in res['groups']]}")
    for key in ("cumulative", "tottime"):
        s = io.StringIO()
        pstats.Stats(prof, stream=s).sort_stats(key).print_stats(35)
        print(s.getvalue())
    mp.undo()


if __name__ == "__main__":
    sys.exit(main())
