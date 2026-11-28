"""Append-only registry of tool runs (traceability and cache by fingerprint).

Every run of an engine-backed tool is stored with the fingerprint of its inputs, the engine
version, the norm package, the result and the articles applied. Rows are never updated or
deleted (SQLite triggers abort both), so a result can always be traced back to what produced
it. The fingerprint is a SHA-256 over a canonical serialisation, so identical inputs give
identical bytes and `find` can return a previous run instead of recomputing.

This registry is separate from the approvals database written by the desktop app: nothing here
approves a design.
"""

from __future__ import annotations

import functools
import hashlib
import inspect
import json
import os
import sqlite3
import uuid
from collections.abc import Callable, Sequence
from datetime import datetime, timezone
from importlib import metadata
from pathlib import Path
from typing import Any

APP_ID = "pe.placaia.app"
DB_FILE = "placaia-runs.sqlite"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    id             TEXT NOT NULL PRIMARY KEY,
    created_at     TEXT NOT NULL,
    engine_version TEXT NOT NULL,
    norm           TEXT NOT NULL,
    tool           TEXT NOT NULL,
    fingerprint    TEXT NOT NULL,
    inputs         TEXT NOT NULL,
    input_files    TEXT NOT NULL,
    result         TEXT NOT NULL,
    articles       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_fingerprint ON runs (fingerprint);
CREATE INDEX IF NOT EXISTS runs_tool ON runs (tool);
CREATE TRIGGER IF NOT EXISTS runs_no_update BEFORE UPDATE ON runs
BEGIN SELECT RAISE(ABORT, 'runs is append-only: UPDATE refused'); END;
CREATE TRIGGER IF NOT EXISTS runs_no_delete BEFORE DELETE ON runs
BEGIN SELECT RAISE(ABORT, 'runs is append-only: DELETE refused'); END;
"""

_JSON_COLUMNS = ("inputs", "input_files", "result", "articles")


# --- location and versions ----------------------------------------------------------------


def default_db() -> Path:
    """PLACAIA_RUNS_DB if set, else <APPDATA>/pe.placaia.app/placaia-runs.sqlite."""
    override = os.environ.get("PLACAIA_RUNS_DB")
    if override:
        return Path(override)
    return Path(os.environ.get("APPDATA", Path.home())) / APP_ID / DB_FILE


def engine_version() -> str:
    """Version of the installed placaia package (pyproject), which ships the Rust engine."""
    try:
        return metadata.version("placaia")
    except metadata.PackageNotFoundError:
        return "0.0.0+unknown"


# --- canonical serialisation and fingerprint ----------------------------------------------


def _default(value: Any) -> Any:
    if isinstance(value, Path):
        return str(value)
    raise TypeError(f"valor no serializable en el registro de corridas: {type(value).__name__}")


def canonical_json(value: Any) -> str:
    """Sorted keys, no whitespace; floats use repr (shortest round-trip), NaN/inf are refused."""
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False, default=_default
    )


def sha256_file(path: str | Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def file_entries(files: Sequence[str | Path]) -> list[dict]:
    """[{name, sha256}] for each input file, in the given order."""
    entries = []
    for f in files:
        p = Path(f)
        if not p.is_file():
            raise FileNotFoundError(f"no existe el archivo de entrada: {p}")
        entries.append({"name": p.name, "sha256": sha256_file(p)})
    return entries


def compute_fingerprint(tool: str, norm: str, inputs: dict, input_files: Sequence[dict]) -> str:
    """SHA-256 of {tool, norm, engine_version, inputs, file hashes}.

    Only the content hashes of the files enter the fingerprint (not their names or locations), in
    the order given, so callers must pass files in a stable role order.
    """
    payload = {
        "tool": tool,
        "norm": norm,
        "engine_version": engine_version(),
        "inputs": inputs,
        "files": [f["sha256"] for f in input_files],
    }
    return hashlib.sha256(canonical_json(payload).encode("utf-8")).hexdigest()


# --- storage ------------------------------------------------------------------------------


def _connect() -> sqlite3.Connection:
    path = default_db()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.executescript(_SCHEMA)
    return conn


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _row(row: sqlite3.Row) -> dict:
    out = dict(row)
    out["run_id"] = out.pop("id")
    for col in _JSON_COLUMNS:
        out[col] = json.loads(out[col])
    return out


def record(
    tool: str,
    inputs: dict,
    files: Sequence[str | Path],
    result: dict,
    norm: str,
    articles: Sequence,
) -> dict:
    """Append one run. Returns {run_id, fingerprint, created_at}."""
    entries = file_entries(files)
    fingerprint = compute_fingerprint(tool, norm, inputs, entries)
    run_id = str(uuid.uuid4())
    created_at = _now()
    columns = (
        run_id,
        created_at,
        engine_version(),
        norm,
        tool,
        fingerprint,
        canonical_json(inputs),
        canonical_json(entries),
        canonical_json(result),
        canonical_json(list(articles)),
    )
    conn = _connect()
    try:
        with conn:
            conn.execute(
                "INSERT INTO runs (id, created_at, engine_version, norm, tool, fingerprint, "
                "inputs, input_files, result, articles) VALUES (?,?,?,?,?,?,?,?,?,?)",
                columns,
            )
    finally:
        conn.close()
    return {"run_id": run_id, "fingerprint": fingerprint, "created_at": created_at}


def find(fingerprint: str) -> dict | None:
    """Most recent stored run with this fingerprint, or None (cache lookup)."""
    conn = _connect()
    try:
        row = conn.execute(
            "SELECT * FROM runs WHERE fingerprint = ? ORDER BY rowid DESC LIMIT 1", (fingerprint,)
        ).fetchone()
    finally:
        conn.close()
    return _row(row) if row else None


def get(run_id: str) -> dict | None:
    """The stored run with this id, or None."""
    conn = _connect()
    try:
        row = conn.execute("SELECT * FROM runs WHERE id = ?", (run_id,)).fetchone()
    finally:
        conn.close()
    return _row(row) if row else None


def history(tool: str | None = None, limit: int = 50) -> list[dict]:
    """Stored runs, newest first, optionally only for one tool."""
    sql, args = "SELECT * FROM runs", []
    if tool is not None:
        sql += " WHERE tool = ?"
        args.append(tool)
    sql += " ORDER BY rowid DESC LIMIT ?"
    args.append(int(limit))
    conn = _connect()
    try:
        rows = conn.execute(sql, args).fetchall()
    finally:
        conn.close()
    return [_row(r) for r in rows]


# --- decorator ----------------------------------------------------------------------------


def traced(
    tool: str,
    norm: str,
    articles: Sequence | Callable[[dict], Sequence] = (),
    files: Sequence[str] = (),
) -> Callable:
    """Decorate a tool so each call is recorded and its dict result gains run_id and fingerprint.

    - `inputs` are the call arguments bound by parameter name (defaults applied).
    - `files` names the parameters holding input file paths (a path or a list of paths). They are
      hashed into the fingerprint and stored in `input_files`, and left out of `inputs`, so the
      same content at another location gives the same fingerprint.
    - `articles` is a list, or a callable receiving the tool result and returning the list.
    - The decorated function's return value is not mutated; a new dict is returned. Nothing is
      recorded if the tool raises. If recording fails the error propagates: no untraced results.
    """
    file_params = tuple(files)

    def decorator(fn: Callable[..., dict]) -> Callable[..., dict]:
        sig = inspect.signature(fn)

        @functools.wraps(fn)
        def wrapper(*args: Any, **kwargs: Any) -> dict:
            bound = sig.bind(*args, **kwargs)
            bound.apply_defaults()
            inputs: dict[str, Any] = {}
            paths: list[str | Path] = []
            for name, value in bound.arguments.items():
                kind = sig.parameters[name].kind
                if name in file_params:
                    if value is None:
                        continue
                    paths.extend(value if isinstance(value, (list, tuple)) else [value])
                elif kind is inspect.Parameter.VAR_KEYWORD:
                    inputs.update(value)
                else:
                    inputs[name] = value
            result = fn(*args, **kwargs)
            if not isinstance(result, dict):
                raise TypeError(f"{tool}: el resultado debe ser un diccionario, no {type(result).__name__}")
            # Unbounded ratios (∞) become null: the record and every client must get valid JSON.
            from .core import json_safe

            result = json_safe(result)
            applied = articles(result) if callable(articles) else articles
            meta = record(tool, inputs, paths, result, norm, list(applied))
            return {**result, "run_id": meta["run_id"], "fingerprint": meta["fingerprint"]}

        return wrapper

    return decorator
