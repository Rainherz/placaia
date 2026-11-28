"""Run registry: append-only SQLite log of tool runs, keyed by a deterministic fingerprint."""

import hashlib
import inspect
import json
import re
import sqlite3
import uuid
from pathlib import Path

import pytest

from placaia import runs


@pytest.fixture()
def db(tmp_path, monkeypatch):
    path = tmp_path / "runs.sqlite"
    monkeypatch.setenv("PLACAIA_RUNS_DB", str(path))
    return path


@pytest.fixture()
def cdb(tmp_path):
    p = tmp_path / "P1A.CDB"
    p.write_bytes(b"cdb-bytes-v1")
    return p


def _record(files=(), **kw):
    args = dict(
        tool="check_wall",
        inputs={"pier": "P1A", "fc": 28.0},
        files=list(files),
        result={"dcr": 0.87, "passes": True},
        norm="E060_2009",
        articles=[{"id": "E060-11.10.3", "verificado": False}],
    )
    args.update(kw)
    return runs.record(**args)


# --- location -----------------------------------------------------------------------------


def test_default_db_uses_appdata(tmp_path, monkeypatch):
    monkeypatch.delenv("PLACAIA_RUNS_DB", raising=False)
    monkeypatch.setenv("APPDATA", str(tmp_path))
    assert runs.default_db() == tmp_path / "pe.placaia.app" / "placaia-runs.sqlite"


def test_env_overrides_and_folder_is_created(tmp_path, monkeypatch):
    target = tmp_path / "deep" / "er" / "r.sqlite"
    monkeypatch.setenv("PLACAIA_RUNS_DB", str(target))
    _record()
    assert target.is_file()


# --- append-only --------------------------------------------------------------------------


def test_update_is_refused(db):
    r = _record()
    conn = sqlite3.connect(db)
    try:
        with pytest.raises(sqlite3.IntegrityError, match="append-only"):
            conn.execute("UPDATE runs SET result = '{}' WHERE id = ?", (r["run_id"],))
    finally:
        conn.close()
    assert runs.get(r["run_id"])["result"] == {"dcr": 0.87, "passes": True}


def test_delete_is_refused(db):
    r = _record()
    conn = sqlite3.connect(db)
    try:
        with pytest.raises(sqlite3.IntegrityError, match="append-only"):
            conn.execute("DELETE FROM runs WHERE id = ?", (r["run_id"],))
    finally:
        conn.close()
    assert runs.get(r["run_id"]) is not None


# --- fingerprint --------------------------------------------------------------------------


def test_fingerprint_known_vector(monkeypatch):
    monkeypatch.setattr(runs, "engine_version", lambda: "9.9.9")
    sha = hashlib.sha256(b"x").hexdigest()
    canonical = (
        '{"engine_version":"9.9.9","files":["%s"],"inputs":{"a":1,"b":[0.1,2.5]},'
        '"norm":"N","tool":"t"}' % sha
    )
    expected = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    got = runs.compute_fingerprint("t", "N", {"b": [0.1, 2.5], "a": 1}, [{"name": "f", "sha256": sha}])
    assert got == expected


def test_fingerprint_is_deterministic_and_order_insensitive():
    a = runs.compute_fingerprint("t", "N", {"x": 1, "y": {"p": 1.5, "q": [1, 2]}}, [])
    b = runs.compute_fingerprint("t", "N", {"y": {"q": [1, 2], "p": 1.5}, "x": 1}, [])
    assert a == b and re.fullmatch(r"[0-9a-f]{64}", a)


def test_fingerprint_float_repr_is_bit_exact():
    same = runs.compute_fingerprint("t", "N", {"v": 0.1 + 0.2}, [])
    assert same == runs.compute_fingerprint("t", "N", {"v": 0.30000000000000004}, [])
    assert same != runs.compute_fingerprint("t", "N", {"v": 0.3}, [])


@pytest.mark.parametrize(
    "tool,norm,inputs",
    [("other", "N", {"x": 1}), ("t", "M", {"x": 1}), ("t", "N", {"x": 2}), ("t", "N", {"x": 1.0}), ("t", "N", {"x": 1, "z": 0})],
)
def test_fingerprint_changes_with_any_input(tool, norm, inputs):
    base = runs.compute_fingerprint("t", "N", {"x": 1}, [])
    assert runs.compute_fingerprint(tool, norm, inputs, []) != base


def test_fingerprint_changes_with_engine_version_and_files(monkeypatch):
    base = runs.compute_fingerprint("t", "N", {}, [{"name": "a", "sha256": "aa"}])
    assert runs.compute_fingerprint("t", "N", {}, [{"name": "a", "sha256": "bb"}]) != base
    monkeypatch.setattr(runs, "engine_version", lambda: "0.0.1-other")
    assert runs.compute_fingerprint("t", "N", {}, [{"name": "a", "sha256": "aa"}]) != base


def test_fingerprint_ignores_file_name_but_not_content():
    one = runs.compute_fingerprint("t", "N", {}, [{"name": "a.cdb", "sha256": "aa"}])
    two = runs.compute_fingerprint("t", "N", {}, [{"name": "copy.cdb", "sha256": "aa"}])
    assert one == two


def test_non_finite_floats_are_rejected():
    with pytest.raises(ValueError):
        runs.compute_fingerprint("t", "N", {"x": float("nan")}, [])


def test_engine_version_comes_from_package_metadata():
    assert re.match(r"\d+\.\d+\.\d+", runs.engine_version())


# --- record / find / get / history --------------------------------------------------------


def test_record_returns_identifiers_and_stores_everything(db, cdb):
    r = _record(files=[cdb])
    assert set(r) == {"run_id", "fingerprint", "created_at"}
    assert uuid.UUID(r["run_id"]).version == 4
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z", r["created_at"])
    stored = runs.get(r["run_id"])
    assert stored["fingerprint"] == r["fingerprint"]
    assert stored["created_at"] == r["created_at"]
    assert stored["engine_version"] == runs.engine_version()
    assert stored["norm"] == "E060_2009" and stored["tool"] == "check_wall"
    assert stored["inputs"] == {"pier": "P1A", "fc": 28.0}
    assert stored["input_files"] == [{"name": "P1A.CDB", "sha256": hashlib.sha256(b"cdb-bytes-v1").hexdigest()}]
    assert stored["result"] == {"dcr": 0.87, "passes": True}
    assert stored["articles"] == [{"id": "E060-11.10.3", "verificado": False}]


def test_same_inputs_same_fingerprint_new_run_each_time(db, cdb):
    a, b = _record(files=[cdb]), _record(files=[cdb])
    assert a["fingerprint"] == b["fingerprint"]
    assert a["run_id"] != b["run_id"]


def test_file_content_change_changes_fingerprint(db, cdb):
    a = _record(files=[cdb])
    cdb.write_bytes(b"cdb-bytes-v2")
    assert _record(files=[cdb])["fingerprint"] != a["fingerprint"]


def test_find_hits_misses_and_returns_latest(db):
    assert runs.find("0" * 64) is None
    first = _record(result={"dcr": 1.0})
    second = _record(result={"dcr": 2.0})
    hit = runs.find(first["fingerprint"])
    assert hit["run_id"] == second["run_id"]
    assert hit["result"] == {"dcr": 2.0}


def test_find_and_get_on_a_fresh_db(db):
    assert runs.find("abc") is None
    assert runs.get("nope") is None
    assert runs.history() == []


def test_history_is_newest_first_filtered_and_limited(db):
    ids = [_record(tool="check_wall", inputs={"i": i})["run_id"] for i in range(3)]
    other = _record(tool="design_shear")["run_id"]
    assert [h["run_id"] for h in runs.history()] == [other] + ids[::-1]
    assert [h["run_id"] for h in runs.history(tool="check_wall")] == ids[::-1]
    assert [h["run_id"] for h in runs.history(limit=2)] == [other, ids[2]]
    assert runs.history(tool="nothing") == []


def test_history_rows_are_parsed(db):
    _record()
    row = runs.history()[0]
    assert isinstance(row["inputs"], dict) and isinstance(row["articles"], list)


def test_missing_input_file_is_an_error(db, tmp_path):
    with pytest.raises(FileNotFoundError, match="nope.cdb"):
        _record(files=[tmp_path / "nope.cdb"])
    assert runs.history() == []


# --- traced -------------------------------------------------------------------------------


def _make_tool(calls):
    @runs.traced("check_wall", "E060_2009", articles=lambda res: res["articles"], files=("cdb_path",))
    def check_wall(cdb_path: str, fc: float = 28.0, *, pier: str = "P1A") -> dict:
        calls.append((cdb_path, fc, pier))
        return {"dcr": 0.5 + fc / 100, "articles": [{"id": "E060-X", "verificado": False}]}

    return check_wall


def test_traced_attaches_run_id_and_fingerprint(db, cdb):
    calls = []
    out = _make_tool(calls)(str(cdb), 30.0)
    assert out["dcr"] == 0.8
    stored = runs.get(out["run_id"])
    assert stored["fingerprint"] == out["fingerprint"]
    assert stored["tool"] == "check_wall" and stored["norm"] == "E060_2009"
    assert stored["inputs"] == {"fc": 30.0, "pier": "P1A"}  # defaults applied, file param excluded
    assert [f["name"] for f in stored["input_files"]] == ["P1A.CDB"]
    assert stored["articles"] == [{"id": "E060-X", "verificado": False}]
    assert "run_id" not in stored["result"] and "fingerprint" not in stored["result"]
    assert stored["result"]["dcr"] == 0.8


def test_traced_is_deterministic_across_call_styles_and_locations(db, cdb, tmp_path):
    tool = _make_tool([])
    a = tool(str(cdb))
    b = tool(cdb_path=cdb, fc=28.0, pier="P1A")  # Path object, explicit defaults
    moved = tmp_path / "sub"
    moved.mkdir()
    (moved / "renamed.CDB").write_bytes(cdb.read_bytes())
    c = tool(str(moved / "renamed.CDB"))
    assert a["fingerprint"] == b["fingerprint"] == c["fingerprint"]
    assert len({a["run_id"], b["run_id"], c["run_id"]}) == 3


def test_traced_changes_fingerprint_on_input_or_file_change(db, cdb):
    tool = _make_tool([])
    base = tool(str(cdb))["fingerprint"]
    assert tool(str(cdb), 35.0)["fingerprint"] != base
    assert tool(str(cdb), pier="P2")["fingerprint"] != base
    cdb.write_bytes(b"changed")
    assert tool(str(cdb))["fingerprint"] != base


def test_traced_does_not_mutate_the_inner_result(db, cdb):
    inner = {"dcr": 1.0}

    @runs.traced("t", "N", articles=[])
    def tool() -> dict:
        return inner

    out = tool()
    assert "run_id" in out and inner == {"dcr": 1.0}


def test_traced_preserves_signature_and_name(db):
    tool = _make_tool([])
    assert tool.__name__ == "check_wall"
    assert list(inspect.signature(tool).parameters) == ["cdb_path", "fc", "pier"]


def test_traced_records_nothing_when_the_tool_fails(db, cdb):
    @runs.traced("t", "N", articles=[])
    def boom() -> dict:
        raise RuntimeError("engine failure")

    with pytest.raises(RuntimeError):
        boom()
    assert runs.history() == []


def test_traced_requires_a_dict_result(db):
    @runs.traced("t", "N", articles=[])
    def bad():
        return [1, 2]

    with pytest.raises(TypeError):
        bad()


def test_traced_static_articles_and_path_arguments(db, tmp_path):
    @runs.traced("t", "N", articles=["E060-1"])
    def tool(out_dir: Path, n: int) -> dict:
        return {"n": n}

    out = tool(tmp_path, 3)
    stored = runs.get(out["run_id"])
    assert stored["inputs"] == {"out_dir": str(tmp_path), "n": 3}
    assert stored["articles"] == ["E060-1"]


def test_cached_lookup_workflow(db, cdb):
    calls = []
    tool = _make_tool(calls)
    first = tool(str(cdb))
    hit = runs.find(first["fingerprint"])
    assert hit is not None and hit["result"]["dcr"] == first["dcr"]
    assert len(calls) == 1


def test_stored_json_is_canonical(db):
    r = _record(inputs={"b": 1, "a": 2.0})
    conn = sqlite3.connect(db)
    try:
        raw = conn.execute("SELECT inputs FROM runs WHERE id = ?", (r["run_id"],)).fetchone()[0]
    finally:
        conn.close()
    assert raw == '{"a":2.0,"b":1}' and json.loads(raw) == {"a": 2.0, "b": 1}
