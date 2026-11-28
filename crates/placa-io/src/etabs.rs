//! ETABS "Pier Forces" table, exported to Excel or CSV. The header row is found by column names,
//! so the table may sit on any sheet and after a title row; the units row is skipped.

use std::path::Path;

use calamine::{open_workbook_auto, Data, Reader};
use placa_core::check::PierForce;

use crate::{Error, Result};

const HEADERS: [(&str, &[&str]); 10] = [
    ("story", &["story"]),
    ("pier", &["pier", "pier label"]),
    ("combo", &["load case/combo", "output case", "combo", "load combo"]),
    ("location", &["location"]),
    ("p", &["p"]),
    ("v2", &["v2"]),
    ("v3", &["v3"]),
    ("t", &["t"]),
    ("m2", &["m2"]),
    ("m3", &["m3"]),
];

/// Read pier-force rows (tonf, tonf·m; ETABS sign, P < 0 in compression), optionally for one pier.
pub fn read(path: impl AsRef<Path>, pier: Option<&str>) -> Result<Vec<PierForce>> {
    let rows = read_all(path.as_ref())?;
    Ok(rows.into_iter().filter(|r| pier.is_none_or(|p| r.pier == p)).collect())
}

/// Pier labels present in the table, in order of appearance.
pub fn piers(path: impl AsRef<Path>) -> Result<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for r in read_all(path.as_ref())? {
        if !out.contains(&r.pier) {
            out.push(r.pier);
        }
    }
    Ok(out)
}

fn read_all(path: &Path) -> Result<Vec<PierForce>> {
    let is_csv = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("csv"));
    if is_csv {
        let head = std::fs::read_to_string(path).map_err(|source| Error::Io { path: path.display().to_string(), source })?;
        let head: String = head.lines().take(5).collect();
        // Spanish-locale Excel exports use ';' (and decimal commas, handled in Cell::num).
        let delimiter = if head.matches(';').count() > head.matches(',').count() { b';' } else { b',' };
        let mut rdr = csv::ReaderBuilder::new()
            .delimiter(delimiter)
            .has_headers(false)
            .flexible(true)
            .from_path(path)
            .map_err(|e| Error::Sheet(e.to_string()))?;
        let rows: Vec<Vec<Cell>> = rdr
            .records()
            .map(|r| r.map(|rec| rec.iter().map(|s| Cell::Text(s.trim_start_matches('\u{feff}').to_string())).collect()))
            .collect::<std::result::Result<_, _>>()
            .map_err(|e| Error::Sheet(e.to_string()))?;
        let out = parse(&rows);
        return if out.is_empty() { Err(Error::Format("no Pier Forces table in CSV".into())) } else { Ok(out) };
    }
    let mut wb = open_workbook_auto(path).map_err(|e| Error::Sheet(e.to_string()))?;
    for name in wb.sheet_names().to_vec() {
        let range = wb.worksheet_range(&name).map_err(|e| Error::Sheet(e.to_string()))?;
        let rows: Vec<Vec<Cell>> = range.rows().map(|r| r.iter().map(Cell::from).collect()).collect();
        let out = parse(&rows);
        if !out.is_empty() {
            return Ok(out);
        }
    }
    Err(Error::Format(format!("no Pier Forces table in {}", path.display())))
}

enum Cell {
    Text(String),
    Num(f64),
    Empty,
}

impl From<&Data> for Cell {
    fn from(d: &Data) -> Self {
        match d {
            Data::Float(f) => Cell::Num(*f),
            Data::Int(i) => Cell::Num(*i as f64),
            Data::String(s) => Cell::Text(s.clone()),
            Data::Empty => Cell::Empty,
            other => Cell::Text(other.to_string()),
        }
    }
}

impl Cell {
    fn text(&self) -> String {
        match self {
            Cell::Text(s) => s.trim().to_string(),
            Cell::Num(f) => f.to_string(),
            Cell::Empty => String::new(),
        }
    }
    fn num(&self) -> Option<f64> {
        match self {
            Cell::Num(f) => Some(*f),
            Cell::Text(s) => {
                let s = s.trim();
                s.parse().ok().or_else(|| {
                    // decimal comma ("-204,4"); only when there is no '.' so thousands separators are not misread
                    (!s.contains('.') && s.matches(',').count() == 1).then(|| s.replace(',', ".").parse().ok()).flatten()
                })
            }
            Cell::Empty => None,
        }
    }
}

fn columns(row: &[Cell]) -> Option<[usize; 10]> {
    let names: Vec<String> = row.iter().map(|c| c.text().to_lowercase()).collect();
    let mut cols = [0; 10];
    for (i, (_, options)) in HEADERS.iter().enumerate() {
        cols[i] = names.iter().position(|n| options.contains(&n.as_str()))?;
    }
    Some(cols)
}

fn parse(rows: &[Vec<Cell>]) -> Vec<PierForce> {
    let Some(h) = rows.iter().position(|r| columns(r).is_some()) else { return Vec::new() };
    let cols = columns(&rows[h]).expect("header row");
    let empty = Cell::Empty;
    rows[h + 1..]
        .iter()
        .filter_map(|r| {
            let cell = |k: usize| r.get(cols[k]).unwrap_or(&empty);
            let story = cell(0).text();
            if story.is_empty() {
                return None;
            }
            let n: Vec<f64> = (4..10).map(|k| cell(k).num()).collect::<Option<_>>()?; // skips the units row
            Some(PierForce {
                story,
                pier: cell(1).text(),
                combo: cell(2).text(),
                location: cell(3).text(),
                p: n[0],
                v2: n[1],
                v3: n[2],
                t: n[3],
                m2: n[4],
                m3: n[5],
            })
        })
        .collect()
}
