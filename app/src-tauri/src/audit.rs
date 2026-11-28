//! Approval log in SQLite. Each approval stores who approved, when, the verdict recomputed by the
//! engine, and SHA-256 fingerprints of the exact input files, so a design can be traced later.

use rusqlite::{params, Connection, Row};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SourceFile {
    pub name: String,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NewApproval {
    pub pier: String,
    pub sign: String,
    pub passes: bool,
    pub max_demand_capacity: f64,
    pub failures: usize,
    pub combinations: usize,
    pub steel_area: f64,
    pub engineer: String,
    pub cip: Option<String>,
    pub notes: String,
    pub cdb: SourceFile,
    pub etabs: SourceFile,
    pub hm: Option<f64>,
    pub delta_u: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ApprovalRecord {
    pub id: i64,
    /// UTC, ISO 8601.
    pub created_at: String,
    pub engine_version: String,
    pub pier: String,
    pub sign: String,
    pub passes: bool,
    pub max_demand_capacity: f64,
    pub failures: usize,
    pub combinations: usize,
    pub steel_area: f64,
    pub engineer: String,
    pub cip: Option<String>,
    pub notes: String,
    pub cdb: SourceFile,
    pub etabs: SourceFile,
    pub hm: Option<f64>,
    pub delta_u: Option<f64>,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS approvals (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at          TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
    engine_version      TEXT    NOT NULL,
    pier                TEXT    NOT NULL,
    sign                TEXT    NOT NULL,
    passes              INTEGER NOT NULL,
    max_demand_capacity REAL    NOT NULL,
    failures            INTEGER NOT NULL,
    combinations        INTEGER NOT NULL,
    steel_area          REAL    NOT NULL,
    engineer            TEXT    NOT NULL CHECK (length(trim(engineer)) > 0),
    cip                 TEXT,
    notes               TEXT    NOT NULL DEFAULT '',
    cdb_name            TEXT    NOT NULL,
    cdb_sha256          TEXT    NOT NULL,
    etabs_name          TEXT    NOT NULL,
    etabs_sha256        TEXT    NOT NULL,
    hm                  REAL,
    delta_u             REAL
);
CREATE TRIGGER IF NOT EXISTS approvals_no_update BEFORE UPDATE ON approvals
BEGIN SELECT RAISE(ABORT, 'las aprobaciones son de solo agregar'); END;
CREATE TRIGGER IF NOT EXISTS approvals_no_delete BEFORE DELETE ON approvals
BEGIN SELECT RAISE(ABORT, 'las aprobaciones son de solo agregar'); END;";

pub fn open(path: &std::path::Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.execute_batch(SCHEMA)?;
    Ok(conn)
}

pub fn open_in_memory() -> rusqlite::Result<Connection> {
    let conn = Connection::open_in_memory()?;
    conn.execute_batch(SCHEMA)?;
    Ok(conn)
}

const COLUMNS: &str = "id, created_at, engine_version, pier, sign, passes, max_demand_capacity, failures, combinations, \
    steel_area, engineer, cip, notes, cdb_name, cdb_sha256, etabs_name, etabs_sha256, hm, delta_u";

fn from_row(r: &Row<'_>) -> rusqlite::Result<ApprovalRecord> {
    Ok(ApprovalRecord {
        id: r.get(0)?,
        created_at: r.get(1)?,
        engine_version: r.get(2)?,
        pier: r.get(3)?,
        sign: r.get(4)?,
        passes: r.get(5)?,
        max_demand_capacity: r.get(6)?,
        failures: r.get::<_, i64>(7)? as usize,
        combinations: r.get::<_, i64>(8)? as usize,
        steel_area: r.get(9)?,
        engineer: r.get(10)?,
        cip: r.get(11)?,
        notes: r.get(12)?,
        cdb: SourceFile { name: r.get(13)?, sha256: r.get(14)? },
        etabs: SourceFile { name: r.get(15)?, sha256: r.get(16)? },
        hm: r.get(17)?,
        delta_u: r.get(18)?,
    })
}

pub fn insert(conn: &Connection, a: &NewApproval) -> rusqlite::Result<ApprovalRecord> {
    conn.execute(
        "INSERT INTO approvals (engine_version, pier, sign, passes, max_demand_capacity, failures, combinations,
            steel_area, engineer, cip, notes, cdb_name, cdb_sha256, etabs_name, etabs_sha256, hm, delta_u)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        params![
            env!("CARGO_PKG_VERSION"),
            a.pier,
            a.sign,
            a.passes,
            a.max_demand_capacity,
            a.failures as i64,
            a.combinations as i64,
            a.steel_area,
            a.engineer.trim(),
            a.cip.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            a.notes.trim(),
            a.cdb.name,
            a.cdb.sha256,
            a.etabs.name,
            a.etabs.sha256,
            a.hm,
            a.delta_u,
        ],
    )?;
    let id = conn.last_insert_rowid();
    conn.query_row(&format!("SELECT {COLUMNS} FROM approvals WHERE id = ?1"), [id], from_row)
}

/// Record several approvals under one signature, all or none: the batch is a single transaction.
pub fn insert_all(conn: &Connection, items: &[NewApproval]) -> rusqlite::Result<Vec<ApprovalRecord>> {
    let tx = conn.unchecked_transaction()?;
    let records = items.iter().map(|a| insert(&tx, a)).collect::<rusqlite::Result<Vec<_>>>()?;
    tx.commit()?;
    Ok(records)
}

pub fn get(conn: &Connection, id: i64) -> rusqlite::Result<Option<ApprovalRecord>> {
    use rusqlite::OptionalExtension;
    conn.query_row(&format!("SELECT {COLUMNS} FROM approvals WHERE id = ?1"), [id], from_row).optional()
}

/// Most recent approvals first.
pub fn list(conn: &Connection, limit: usize) -> rusqlite::Result<Vec<ApprovalRecord>> {
    let mut stmt = conn.prepare(&format!("SELECT {COLUMNS} FROM approvals ORDER BY id DESC LIMIT ?1"))?;
    stmt.query_map([limit as i64], from_row)?.collect()
}

/// SHA-256 of a file's bytes, lowercase hex.
pub fn sha256_file(path: &str) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let bytes = std::fs::read(path).map_err(|e| format!("No se pudo leer {path}: {e}"))?;
    Ok(Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(engineer: &str) -> NewApproval {
        NewApproval {
            pier: "P1a".into(),
            sign: "inverted".into(),
            passes: true,
            max_demand_capacity: 0.81,
            failures: 0,
            combinations: 90,
            steel_area: 351.9,
            engineer: engineer.into(),
            cip: Some(" 123456 ".into()),
            notes: "  Revisado con plano P-01  ".into(),
            cdb: SourceFile { name: "P1A.CDB".into(), sha256: "a".repeat(64) },
            etabs: SourceFile { name: "fuerzas.xlsx".into(), sha256: "b".repeat(64) },
            hm: Some(37.25),
            delta_u: None,
        }
    }

    #[test]
    fn stores_and_lists_newest_first() {
        let c = open_in_memory().unwrap();
        let first = insert(&c, &sample("Ing. Ana Quispe")).unwrap();
        let second = insert(&c, &sample("Ing. Luis Mamani")).unwrap();
        assert_eq!(first.cip.as_deref(), Some("123456"));
        assert_eq!(first.notes, "Revisado con plano P-01");
        assert!(first.created_at.ends_with('Z') && first.created_at.len() == 20, "{}", first.created_at);
        assert_eq!(first.engine_version, env!("CARGO_PKG_VERSION"));
        let all = list(&c, 10).unwrap();
        assert_eq!(all.iter().map(|r| r.id).collect::<Vec<_>>(), vec![second.id, first.id]);
        assert_eq!(all[1].cdb.sha256, "a".repeat(64));
    }

    #[test]
    fn database_rejects_an_approval_without_engineer() {
        let c = open_in_memory().unwrap();
        assert!(insert(&c, &sample("   ")).is_err());
    }

    #[test]
    fn approvals_can_never_be_changed_or_removed() {
        let c = open_in_memory().unwrap();
        let r = insert(&c, &sample("Ing. Ana Quispe")).unwrap();
        assert!(c.execute("UPDATE approvals SET engineer = 'otro' WHERE id = ?1", [r.id]).is_err());
        assert!(c.execute("DELETE FROM approvals WHERE id = ?1", [r.id]).is_err());
        assert_eq!(list(&c, 10).unwrap(), vec![r]);
    }

    #[test]
    fn a_batch_is_recorded_whole_or_not_at_all() {
        let c = open_in_memory().unwrap();
        let ok = insert_all(&c, &[sample("Ing. Ana Quispe"), sample("Ing. Ana Quispe")]).unwrap();
        assert_eq!(ok.len(), 2);
        assert!(insert_all(&c, &[sample("Ing. Luis Mamani"), sample("  ")]).is_err());
        assert_eq!(list(&c, 10).unwrap().len(), 2, "the failed batch left nothing behind");
        assert_eq!(get(&c, ok[1].id).unwrap().unwrap(), ok[1]);
        assert!(get(&c, 999).unwrap().is_none());
    }

    #[test]
    fn hashes_file_contents() {
        let p = std::env::temp_dir().join("placaia_hash_test.txt");
        std::fs::write(&p, "abc").unwrap();
        assert_eq!(
            sha256_file(p.to_str().unwrap()).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
