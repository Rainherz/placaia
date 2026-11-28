"""Live mode: the watcher polls the open model, waits for a stable new analysis and re-designs
only the piers whose forces changed. ETABS and the engine are simulated (scripted model, injected
clock, no sleeps); the watcher must survive ETABS closing, one pier failing and a restart."""

import json
from pathlib import Path

import pytest

from placaia import cli, etabs_live, live
from placaia.etabs_live import EtabsNotOpen

CFG = live.WatchConfig(r=4.86, drift_factor=4.131, combos=("Comb1", "Comb2"), seismic_cases=("SDX",))


def design_result(pier: str, kg: float = 100.0, shear_ok: bool = True, complete: bool = True) -> dict:
    return {
        "pier": pier, "found": True, "complete": complete, "run_id": f"run-{pier}", "steel_total_kg": kg,
        "groups": [{
            "stories": ["N1", "N2"], "found": True, "title": f"{pier} N1-N2",
            "max_demand_capacity": {"as_exported": 0.62, "inverted": 0.71},
            "biaxial_demand_capacity": {"as_exported": 0.55, "inverted": 0.8},
            "shear_ok": shear_ok, "steel": {"total_kg": kg}, "dxf": f"{pier}.dxf", "memoria": f"memoria_{pier}.xlsx",
        }],
    }


class FakeEtabs:
    """Scripted ETABS: `step` is the current state of the world; tests advance it between polls."""

    def __init__(self):
        self.step: dict | None = {"model": "edificio.EDB", "analysed": True, "mtime": 1.0,
                                  "piers": {"P1": "a1", "P2": "b1"}}
        self.designed: list[str] = []
        self.fail: dict[str, Exception] = {}
        self.columns: dict[str, str] = {}
        self.kg = 100.0
        self.writes: list[str] = []  # anything that would touch the model: must stay empty

    def connect(self):
        if self.step is None:
            raise EtabsNotOpen("ETABS no está abierto")
        return self

    def probe(self, model, cfg):
        if self.step is None:
            raise OSError("COM: server unavailable")  # a stale handle after ETABS closed
        s = self.step
        return live.Probe(model=s["model"], analysed=s["analysed"], mtime=s["mtime"], counts={"areas": 10},
                          pier_hashes=dict(s["piers"]) if s["analysed"] else {})

    def classify(self, model, pier):
        return self.columns.get(pier)

    def design(self, pier, out_dir, cfg):
        if pier in self.fail:
            raise self.fail[pier]
        self.designed.append(pier)
        return design_result(pier, self.kg)


class Clock:
    def __init__(self):
        self.t = 1_700_000_000.0

    def __call__(self):
        return self.t


def make(tmp_path, fake=None, cfg=CFG, **kw):
    fake = fake or FakeEtabs()
    events: list[dict] = []
    clock = kw.pop("clock", Clock())
    w = live.Watcher(cfg, tmp_path / "out", backend=fake, emit=events.append, clock=clock, interval=10,
                     heartbeat_every=kw.pop("heartbeat_every", 1e9), **kw)
    return w, fake, events


def names(events):
    return [e["event"] for e in events]


def settle(w, n=2):
    for _ in range(n):
        w.poll()


# --- stable analysis -> re-design ---------------------------------------------------------------


def test_designs_every_pier_only_after_two_stable_polls(tmp_path):
    w, fake, events = make(tmp_path)
    w.poll()
    assert names(events) == ["model_opened"] and fake.designed == []  # one sighting is not stable
    w.poll()
    assert names(events)[1:] == ["analysis_detected", "pier_designed", "pier_designed"]
    assert fake.designed == ["P1", "P2"]
    detected = events[1]
    assert detected["piers"] == 2 and detected["changed"] == 2


def test_pier_designed_carries_the_compact_summary_and_files(tmp_path):
    w, fake, events = make(tmp_path)
    settle(w)
    ev = next(e for e in events if e["event"] == "pier_designed" and e["pier"] == "P1")
    assert ev["complete"] is True and ev["found"] is True and ev["shear_ok"] is True
    assert ev["kg"] == 100.0 and ev["rev"] == 1 and ev["run_id"] == "run-P1"
    assert ev["groups"] == [{"stories": ["N1", "N2"], "found": True, "title": "P1 N1-N2", "dc": 0.71,
                             "dc_biaxial": 0.8, "shear_ok": True, "kg": 100.0}]
    assert ev["files"]["dxf"] == ["P1.dxf"] and ev["files"]["memoria"] == ["memoria_P1.xlsx"]
    saved = Path(ev["files"]["result"])
    assert saved.parent == tmp_path / "out" / "P1" / "rev001" and json.loads(saved.read_text())["pier"] == "P1"


def test_summary_carries_what_the_panel_needs_to_open_a_group_for_review():
    res = design_result("P1")
    res.update(hm_m=11.1, delta_u_cm=4.131, seismic_case="SDX")
    res["groups"][0]["section"] = "C:/out/P1/P1_N1-N2.json"
    s = live.summarize("P1", res, 3, "C:/out/P1/rev003/resultado_design.json")
    assert (s["hm_m"], s["delta_u_cm"], s["seismic_case"]) == (11.1, 4.131, "SDX")
    assert s["groups"][0]["section"] == "C:/out/P1/P1_N1-N2.json"
    bare = live.summarize("P1", design_result("P1"), 1, "r.json")
    assert "hm_m" not in bare and "section" not in bare["groups"][0]


def test_same_fingerprint_never_redesigns(tmp_path):
    w, fake, events = make(tmp_path)
    settle(w, 6)
    assert fake.designed == ["P1", "P2"]
    assert names(events).count("pier_designed") == 2


def test_only_the_changed_pier_is_redesigned_when_a_new_analysis_settles(tmp_path):
    w, fake, events = make(tmp_path)
    settle(w)
    fake.designed.clear()
    del events[:]
    fake.step = {**fake.step, "piers": {"P1": "a2", "P2": "b1"}}  # analysis re-run: P1 forces moved
    w.poll()
    assert fake.designed == [] and events == []  # first sighting of the new analysis: wait
    w.poll()
    assert fake.designed == ["P1"]
    assert names(events) == ["analysis_detected", "pier_designed"]
    assert events[0]["changed"] == 1 and events[1]["rev"] == 2  # a new revision folder, nothing overwritten
    assert (tmp_path / "out" / "P1" / "rev001").exists() and (tmp_path / "out" / "P1" / "rev002").exists()


def test_an_analysis_still_changing_is_not_designed_until_it_stops(tmp_path):
    w, fake, events = make(tmp_path)
    settle(w)
    fake.designed.clear()
    for h in ("a2", "a3", "a4"):  # engineer keeps re-running: each poll sees something new
        fake.step = {**fake.step, "piers": {"P1": h, "P2": "b1"}}
        w.poll()
    assert fake.designed == []
    w.poll()
    assert fake.designed == ["P1"]


def test_model_saved_without_new_results_designs_nothing_and_stays_quiet(tmp_path):
    w, fake, events = make(tmp_path)
    settle(w)
    del events[:]
    fake.designed.clear()
    fake.step = {**fake.step, "mtime": 2.0}  # Ctrl+S: file time moves, forces do not
    settle(w)
    assert fake.designed == [] and events == []


def test_unanalysed_model_waits_for_results(tmp_path):
    w, fake, events = make(tmp_path)
    fake.step = {**fake.step, "analysed": False}
    settle(w, 3)
    assert names(events) == ["model_opened"] and events[0]["analysed"] is False and w.state == "no_results"
    fake.step = {**fake.step, "analysed": True}
    settle(w)
    assert fake.designed == ["P1", "P2"]


def test_unlocking_between_polls_resets_the_stability_count(tmp_path):
    w, fake, events = make(tmp_path)
    w.poll()  # sighting 1
    fake.step = {**fake.step, "analysed": False}  # the engineer edits the model: results discarded
    w.poll()
    fake.step = {**fake.step, "analysed": True}
    w.poll()  # sighting 1 again, not 2
    assert fake.designed == []
    w.poll()
    assert fake.designed == ["P1", "P2"]


# --- robustness --------------------------------------------------------------------------------


def test_one_failing_pier_does_not_stop_the_others_and_is_not_retried_until_it_changes(tmp_path):
    w, fake, events = make(tmp_path)
    fake.fail["P1"] = ValueError("sección no ortogonal")
    settle(w)
    assert fake.designed == ["P2"]
    err = next(e for e in events if e["event"] == "error")
    assert err["pier"] == "P1" and err["kind"] == "design" and "ortogonal" in err["message"]
    del events[:]
    settle(w, 4)
    assert events == []  # no retry loop on an unchanged pier
    fake.fail.clear()
    fake.step = {**fake.step, "piers": {"P1": "a2", "P2": "b1"}}
    settle(w)
    assert fake.designed == ["P2", "P1"]


def test_unexpected_exception_in_design_is_reported_not_raised(tmp_path):
    w, fake, events = make(tmp_path)
    fake.fail["P2"] = ZeroDivisionError("boom")
    settle(w)
    assert fake.designed == ["P1"] and any(e["event"] == "error" and e["pier"] == "P2" for e in events)
    assert w.state == "up_to_date"


def test_columns_are_skipped_once_with_the_reason(tmp_path):
    w, fake, events = make(tmp_path)
    fake.columns["P2"] = "el pier P2 no es una placa ortogonal"
    settle(w, 5)
    skipped = [e for e in events if e["event"] == "error"]
    assert len(skipped) == 1 and skipped[0]["kind"] == "skipped" and skipped[0]["pier"] == "P2"
    assert fake.designed == ["P1"]


def test_etabs_closing_is_reported_once_and_retried_with_backoff(tmp_path):
    w, fake, events = make(tmp_path)
    settle(w)
    fake.step = None  # ETABS closed
    delays = [w.poll() for _ in range(5)]
    assert names(events).count("etabs_closed") == 1
    assert delays == [10, 20, 40, 60, 60] and w.state == "closed"  # exponential, capped at 60 s


def test_etabs_not_open_from_the_start_then_opening(tmp_path):
    fake = FakeEtabs()
    fake.step = None
    w, fake, events = make(tmp_path, fake)
    w.poll()
    w.poll()
    assert names(events) == ["etabs_closed"]
    fake.step = {"model": "edificio.EDB", "analysed": True, "mtime": 1.0, "piers": {"P1": "a1"}}
    assert w.poll() == 10  # backoff resets once connected
    assert names(events) == ["etabs_closed", "model_opened"]


def test_reopening_with_the_same_results_does_not_redesign(tmp_path):
    w, fake, events = make(tmp_path)
    settle(w)
    fake.designed.clear()
    live_step = fake.step
    fake.step = None
    w.poll()
    fake.step = live_step  # ETABS reopened on the same model, same analysis
    del events[:]
    settle(w)
    assert fake.designed == []
    assert names(events) == ["model_opened", "analysis_detected", "pier_unchanged", "pier_unchanged"]
    assert events[2]["kg"] == 100.0 and events[2]["groups"][0]["dc"] == 0.71  # rows can refill in place


def test_reopening_with_new_results_redesigns_the_changed_pier(tmp_path):
    w, fake, events = make(tmp_path)
    settle(w)
    fake.designed.clear()
    fake.step = None
    w.poll()
    fake.step = {"model": "edificio.EDB", "analysed": True, "mtime": 5.0, "piers": {"P1": "a9", "P2": "b1"}}
    settle(w)
    assert fake.designed == ["P1"]


def test_closing_in_the_middle_of_a_design_retries_the_batch_after_reopening(tmp_path):
    w, fake, events = make(tmp_path)
    fake.fail["P1"] = EtabsNotOpen("ETABS se cerró")
    settle(w)
    assert "etabs_closed" in names(events) and fake.designed == []
    fake.fail.clear()
    settle(w, 3)  # first poll reconnects, then two stable polls
    assert fake.designed == ["P1", "P2"]


def test_a_switched_model_is_announced_again(tmp_path):
    w, fake, events = make(tmp_path)
    settle(w)
    fake.step = {"model": "otro.EDB", "analysed": True, "mtime": 3.0, "piers": {"P1": "a1"}}
    w.poll()
    assert [e["model"] for e in events if e["event"] == "model_opened"] == ["edificio.EDB", "otro.EDB"]


def test_a_bug_in_one_poll_is_reported_and_the_loop_survives(tmp_path):
    w, fake, events = make(tmp_path)

    def boom(model, cfg):
        raise ZeroDivisionError("bug")

    fake.probe = boom
    w.poll()
    w.poll()
    assert [e["kind"] for e in events if e["event"] == "error"] == ["poll"]  # reported once, not every poll
    del fake.probe  # back to the working method
    settle(w)
    assert fake.designed == ["P1", "P2"]


def test_a_probe_error_is_reported_once(tmp_path):
    w, fake, events = make(tmp_path)

    def bad(model, cfg):
        raise ValueError("combinaciones inexistentes en el modelo: ['X']")

    fake.probe = bad
    settle(w, 3)
    errors = [e for e in events if e["event"] == "error"]
    assert len(errors) == 1 and errors[0]["kind"] == "probe" and "inexistentes" in errors[0]["message"]


# --- persistence, config, log ------------------------------------------------------------------


def test_restart_reuses_cached_designs_when_the_config_is_the_same(tmp_path):
    w, fake, events = make(tmp_path)
    settle(w)
    w2, fake2, events2 = make(tmp_path)  # new process, same folder, same config
    settle(w2)
    assert fake2.designed == [] and names(events2) == ["model_opened", "analysis_detected",
                                                       "pier_unchanged", "pier_unchanged"]


def test_a_different_config_invalidates_the_cache(tmp_path):
    w, fake, events = make(tmp_path)
    settle(w)
    other = live.WatchConfig(r=6.0, drift_factor=5.1, combos=("Comb1", "Comb2"), seismic_cases=("SDX",))
    w2, fake2, events2 = make(tmp_path, cfg=other)
    settle(w2)
    assert fake2.designed == ["P1", "P2"]


def test_log_is_append_only_and_matches_the_emitted_events(tmp_path):
    w, fake, events = make(tmp_path)
    settle(w)
    lines = (tmp_path / "out" / "watch_log.jsonl").read_text(encoding="utf-8").splitlines()
    assert [json.loads(x) for x in lines] == events
    first = list(lines)
    w2, _, events2 = make(tmp_path)
    settle(w2)
    again = (tmp_path / "out" / "watch_log.jsonl").read_text(encoding="utf-8").splitlines()
    assert again[:len(first)] == first and len(again) == len(first) + len(events2)  # appended, never rewritten


def test_every_event_line_is_ascii_json_with_a_timestamp(tmp_path):
    w, fake, events = make(tmp_path)
    fake.step = {**fake.step, "model": "edificio ñandú.EDB"}
    settle(w)
    raw = (tmp_path / "out" / "watch_log.jsonl").read_text(encoding="utf-8")
    assert raw.isascii()
    assert all(e["ts"].endswith("+00:00") for e in events)


def test_heartbeat_follows_the_injected_clock_and_reports_the_state(tmp_path):
    clock = Clock()
    w, fake, events = make(tmp_path, clock=clock, heartbeat_every=60)
    settle(w)
    assert "heartbeat" not in names(events)
    clock.t += 61
    w.poll()
    beat = events[-1]
    assert beat["event"] == "heartbeat" and beat["state"] == "up_to_date" and beat["model"] == "edificio.EDB"
    assert beat["designed"] == 2
    w.poll()
    assert names(events).count("heartbeat") == 1  # next one only after another 60 s
    fake.step = None
    clock.t += 61
    w.poll()
    assert events[-1]["event"] == "heartbeat" and events[-1]["state"] == "closed"


def test_run_loop_sleeps_the_returned_delays_and_stops(tmp_path):
    w, fake, events = make(tmp_path)
    slept = []
    w.run(sleep=slept.append, max_polls=4)
    assert slept == [10, 10, 10] and fake.designed == ["P1", "P2"]


def test_run_loop_honours_should_stop(tmp_path):
    w, fake, events = make(tmp_path)
    calls = iter([False, False, True])
    w.run(sleep=lambda s: None, should_stop=lambda: next(calls))
    assert names(events)[0] == "model_opened"


def test_a_failing_emit_callback_does_not_stop_the_watcher(tmp_path):
    fake = FakeEtabs()

    def broken(ev):
        raise BrokenPipeError

    w = live.Watcher(CFG, tmp_path / "out", backend=fake, emit=broken, clock=Clock(), interval=10)
    settle(w)
    assert fake.designed == ["P1", "P2"]


def test_config_validation():
    with pytest.raises(ValueError, match="falta"):
        live.WatchConfig.from_dict({"r": 4.86})
    with pytest.raises(ValueError, match="desconocidas"):
        live.WatchConfig.from_dict({"r": 1, "drift_factor": 1, "combos": ["C"], "seismic_cases": ["S"], "x": 1})
    with pytest.raises(ValueError, match="no vacía"):
        live.WatchConfig.from_dict({"r": 1, "drift_factor": 1, "combos": [], "seismic_cases": ["S"]})
    cfg = live.WatchConfig.from_dict({"r": 4.86, "drift_factor": 4.131, "combos": ["C1"], "seismic_cases": ["S"],
                                      "signs": ["inverted"], "mua_at": "critical_max", "piers": ["P1"]})
    kw = cfg.design_kwargs()
    assert kw["signs"] == ["inverted"] and kw["mua_at"] == "critical_max" and kw["combos"] == ["C1"]
    assert cfg.piers == ("P1",)


def test_only_the_configured_piers_are_designed(tmp_path):
    cfg = live.WatchConfig(r=4.86, drift_factor=4.131, combos=("Comb1",), seismic_cases=("SDX",), piers=("P2",))
    w, fake, events = make(tmp_path, cfg=cfg)
    settle(w)
    assert fake.designed == ["P2"]


# --- the real backend: read-only probe and design_pier plumbing --------------------------------


class StrictModel:
    """A model that only answers reads: any other call raises, so a write would fail the test."""

    READS = {"GetModelFilename", "GetModelIsLocked", "GetPresentUnits", "DatabaseTables", "RespCombo",
             "AreaObj", "FrameObj", "PointObj", "PierLabel", "Story"}

    def __init__(self, rows, locked=True):
        from test_live_adapters import FakeModel

        self._m = FakeModel(rows, locked)
        self.name = "C:/proyectos/edificio.EDB"

    def GetModelFilename(self, full):
        return self.name

    def GetModelIsLocked(self):
        return self._m.locked

    def GetPresentUnits(self):
        return 9

    @property
    def DatabaseTables(self):
        return self._m.DatabaseTables

    @property
    def RespCombo(self):
        return self._m.RespCombo

    @property
    def AreaObj(self):
        return type("A", (), {"Count": lambda s: 7})()

    @property
    def FrameObj(self):
        return type("F", (), {"Count": lambda s: 3})()

    @property
    def PointObj(self):
        return type("P", (), {"Count": lambda s: 11})()

    def __getattr__(self, name):
        raise AssertionError(f"live mode touched ETABS API {name!r}")


def test_probe_hashes_forces_per_pier_and_reads_counts():
    from test_live_adapters import ROWS

    model = StrictModel(ROWS)
    p = etabs_live.probe(model, ["Comb1", "Comb2"], None)
    assert p["model"] == "C:/proyectos/edificio.EDB" and p["analysed"] is True
    assert p["counts"] == {"areas": 7, "frames": 3, "points": 11}
    assert set(p["pier_hashes"]) == {"P1a", "P2"}
    same = etabs_live.probe(StrictModel(ROWS), ["Comb1", "Comb2"], None)
    assert same["pier_hashes"] == p["pier_hashes"]  # deterministic
    changed_rows = [r if i else (*r[:6], "-980666,0", *r[7:]) for i, r in enumerate(ROWS)]
    other = etabs_live.probe(StrictModel(changed_rows), ["Comb1", "Comb2"], None)
    assert other["pier_hashes"]["P1a"] != p["pier_hashes"]["P1a"]
    assert other["pier_hashes"]["P2"] == p["pier_hashes"]["P2"]  # only the pier that moved changes


def test_probe_of_an_unanalysed_model_reads_no_forces():
    from test_live_adapters import ROWS

    p = etabs_live.probe(StrictModel(ROWS, locked=False), ["Comb1"], None)
    assert p["analysed"] is False and p["pier_hashes"] == {}


def test_probe_uses_the_file_modification_time(tmp_path):
    from test_live_adapters import ROWS

    f = tmp_path / "m.EDB"
    f.write_bytes(b"x")
    model = StrictModel(ROWS)
    model.name = str(f)
    assert etabs_live.probe(model, ["Comb1"], None)["mtime"] == f.stat().st_mtime
    model.name = str(tmp_path / "missing.EDB")
    assert etabs_live.probe(model, ["Comb1"], None)["mtime"] is None


def test_etabs_backend_designs_through_design_pier_with_the_engineers_config(tmp_path, monkeypatch):
    from placaia import mcp_server as srv

    seen = {}

    def fake_design(pier, out_dir, **kw):
        print("tool chatter that must not reach stdout")
        seen.update(pier=pier, out_dir=out_dir, **kw)
        return design_result(pier)

    monkeypatch.setattr(srv, "design_pier", fake_design)
    cfg = live.WatchConfig(r=4.86, drift_factor=4.131, combos=("Comb1",), seismic_cases=("SDX",), signs=("inverted",),
                           mua_at="critical_max", waste=0.05, project="Torre")
    res = live.EtabsBackend().design("P1", tmp_path / "x", cfg)
    assert res["pier"] == "P1"
    assert seen["r"] == 4.86 and seen["drift_factor"] == 4.131 and seen["combos"] == ["Comb1"]
    assert seen["seismic_cases"] == ["SDX"] and seen["signs"] == ["inverted"] and seen["mua_at"] == "critical_max"
    assert seen["waste"] == 0.05 and seen["project"] == "Torre" and seen["out_dir"] == str(tmp_path / "x")


def test_watch_module_has_no_etabs_write_calls():
    """Static guard: the live path may only select what to display, never edit the model."""
    src = (Path(live.__file__).parent / "etabs_live.py").read_text(encoding="utf-8")
    probe_src = src[src.index("def probe("):src.index("def wall_height_and_top_displacement")]
    assert not any(w in probe_src for w in (".Set", ".Add", ".Delete", ".Save", ".Run", ".Change"))
    assert ".Set" not in (Path(live.__file__)).read_text(encoding="utf-8").replace("SetLoad", "")


# --- CLI: placaia watch --------------------------------------------------------------------------


def _cfg_file(tmp_path, **over):
    cfg = {"r": 4.86, "drift_factor": 4.131, "combos": ["Comb1"], "seismic_cases": ["SDX"], **over}
    p = tmp_path / "cfg.json"
    p.write_text(json.dumps(cfg), encoding="utf-8")
    return p


def test_cli_watch_streams_one_json_line_per_event(tmp_path, capsys, monkeypatch):
    fake = FakeEtabs()
    monkeypatch.setattr(live, "EtabsBackend", lambda: fake)
    code = cli.main(["watch", "--out", str(tmp_path / "w"), "--config", str(_cfg_file(tmp_path)),
                     "--interval", "0", "--jsonl", "--max-polls", "3"])
    out = capsys.readouterr().out
    assert code == 0 and out.isascii()
    events = [json.loads(line) for line in out.splitlines()]
    assert [e["event"] for e in events] == ["model_opened", "analysis_detected", "pier_designed", "pier_designed"]
    assert (tmp_path / "w" / "watch_log.jsonl").exists()


def test_cli_watch_rejects_a_bad_config_with_an_error_event_and_exit_2(tmp_path, capsys):
    p = tmp_path / "bad.json"
    p.write_text(json.dumps({"r": 4.86}), encoding="utf-8")
    code = cli.main(["watch", "--out", str(tmp_path / "w"), "--config", str(p), "--jsonl", "--max-polls", "1"])
    ev = json.loads(capsys.readouterr().out)
    assert code == 2 and ev["event"] == "error" and ev["kind"] == "config" and "falta" in ev["message"]


def test_cli_watch_without_jsonl_prints_readable_lines(tmp_path, capsys, monkeypatch):
    fake = FakeEtabs()
    monkeypatch.setattr(live, "EtabsBackend", lambda: fake)
    cli.main(["watch", "--out", str(tmp_path / "w"), "--config", str(_cfg_file(tmp_path)),
              "--interval", "0", "--max-polls", "3"])
    out = capsys.readouterr().out
    assert "P1" in out and "edificio.EDB" in out
    with pytest.raises(json.JSONDecodeError):
        json.loads(out.splitlines()[0])
