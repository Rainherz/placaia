"""Read-only access to the engineer approvals recorded by the desktop app (SQLite).

Approving is the engineer's act in the app; this module only checks that a recorded approval
covers the exact section file before an adapter writes into AutoCAD, ETABS or Revit.
"""

from __future__ import annotations

import hashlib
import json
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


def _text(value) -> str:
    return str(value).strip() if value is not None else ""


def load_signed(path: str | Path) -> dict:
    """Read an approval file exported by the desktop app. It is the signature of one engineer over
    one or more section files: {"engineer" (or "nombre"), "cip", "approvals": [{"section_sha256", ...}]}."""
    try:
        doc = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise PermissionError(f"no se pudo leer el archivo de aprobación {path}: {e}") from e
    if not isinstance(doc, dict):
        raise PermissionError(f"no se pudo leer el archivo de aprobación {path}: no es un objeto JSON")
    return doc


def require_signed(doc: dict, section_path: str | Path) -> dict:
    """The entry of `doc` that approves exactly this section file, or PermissionError.

    Rule 5 of the project: whatever is written into AutoCAD needs a signed approval, that is, an
    engineer's name AND CIP (both non-empty), a design that passed, and the SHA-256 of the section
    file being drawn. The AI can suggest, never approve."""
    name = Path(section_path).name
    entries = [e for e in doc.get("approvals") or [] if isinstance(e, dict)]
    if not entries:
        raise PermissionError("el archivo de aprobación no trae ninguna sección: sin aprobación no se dibuja")
    digest = sha256_file(section_path)
    matching = [e for e in entries if _text(e.get("section_sha256")) == digest]
    if not matching:
        known = [e for e in entries if _text(e.get("section_name")) == name]
        if known:
            raise PermissionError(
                f"la sección {name} cambió desde su aprobación (huella distinta): vuelve a aprobarla en la app"
            )
        raise PermissionError(f"la sección {name} está sin aprobación: apruébala en la app antes de dibujar")
    entry = matching[-1]
    engineer = _text(entry.get("engineer")) or _text(doc.get("engineer")) or _text(doc.get("nombre"))
    cip = _text(entry["cip"]) if "cip" in entry else _text(doc.get("cip"))
    if not engineer:
        raise PermissionError(f"la aprobación de {name} no trae el nombre del ingeniero")
    if not cip:
        raise PermissionError(f"la aprobación de {name} no trae el CIP del ingeniero")
    if not entry.get("passes"):
        raise PermissionError(f"la aprobación de {name} es de una placa que no cumple")
    return {"id": entry.get("id"), "engineer": engineer, "cip": cip, "pier": entry.get("pier"),
            "section_name": name, "section_sha256": digest, "signed_at": doc.get("signed_at")}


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
