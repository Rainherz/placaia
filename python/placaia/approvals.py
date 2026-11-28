"""Read-only access to the engineer approvals recorded by the desktop app (SQLite).

Approving is the engineer's act in the app; this module only checks that a recorded approval
covers the exact section file before an adapter writes into AutoCAD, ETABS or Revit.
"""

from __future__ import annotations

import hashlib
import os
import sqlite3
from pathlib import Path

APP_ID = "pe.placaia.app"


def default_db() -> Path:
    """Where the Tauri app keeps placaia.sqlite (its app data dir)."""
    base = os.environ.get("PLACAIA_DB")
    if base:
        return Path(base)
    return Path(os.environ.get("APPDATA", Path.home())) / APP_ID / "placaia.sqlite"


def sha256_file(path: str | Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def require(approval_id: int, cdb_path: str | Path, db_path: str | Path | None = None) -> dict:
    """Return the approval if it is signed, passing, and was made for this exact .CDB; else raise."""
    db = Path(db_path) if db_path else default_db()
    if not db.exists():
        raise PermissionError(f"no hay registro de aprobaciones en {db}: aprueba la placa en la app")
    conn = sqlite3.connect(f"{db.as_uri()}?mode=ro", uri=True)
    try:
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM approvals WHERE id = ?", (approval_id,)).fetchone()
    finally:
        conn.close()
    if row is None:
        raise PermissionError(f"no existe la aprobación {approval_id}")
    a = dict(row)
    if not str(a["engineer"]).strip():
        raise PermissionError(f"la aprobación {approval_id} no tiene ingeniero")
    if not a["passes"]:
        raise PermissionError(f"la aprobación {approval_id} es de una placa que no cumple")
    if a["cdb_sha256"] != sha256_file(cdb_path):
        raise PermissionError(
            f"el .CDB cambió desde la aprobación {approval_id} ({a['cdb_name']}): vuelve a aprobar"
        )
    return {k: a[k] for k in ("id", "created_at", "engineer", "cip", "pier", "cdb_name", "cdb_sha256", "etabs_sha256")}


def find(cdb_sha256: str, db_path: str | Path | None = None) -> dict | None:
    """Latest signed, passing approval recorded for a section file with this hash, or None.
    Never raises: a missing registry just means nothing is approved yet."""
    db = Path(db_path) if db_path else default_db()
    if not db.exists():
        return None
    try:
        conn = sqlite3.connect(f"{db.as_uri()}?mode=ro", uri=True)
        try:
            conn.row_factory = sqlite3.Row
            row = conn.execute(
                "SELECT * FROM approvals WHERE cdb_sha256 = ? AND passes AND TRIM(engineer) != '' ORDER BY id DESC LIMIT 1",
                (cdb_sha256,)).fetchone()
        finally:
            conn.close()
    except sqlite3.Error:
        return None
    if row is None:
        return None
    a = dict(row)
    return {k: a.get(k) for k in ("id", "created_at", "engineer", "cip", "pier")}
