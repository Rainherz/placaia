//! CSiCOL .CDB reader. The format is plain text with nested `TYPE = X` / `END TYPE = X` blocks.

use std::path::Path;

use placa_core::section::{Bar, Material, Rect, Section};
use serde::Serialize;

use crate::{Error, Result};

/// A wall section as drawn in CSiCOL (cm, kg/cm²).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Wall {
    pub section: Section,
    pub material: Material,
    /// Outline as drawn; `section.rects` is its exact split into strips.
    pub polygon: Vec<(f64, f64)>,
}

/// CSiCOL US bar numbers to the inch designations used on office drawings.
pub fn designation(code: &str) -> String {
    match code {
        "#3" => "3/8\"",
        "#4" => "1/2\"",
        "#5" => "5/8\"",
        "#6" => "3/4\"",
        "#8" => "1\"",
        "#11" => "1 3/8\"",
        other => other,
    }
    .to_string()
}

fn block_open(line: &str) -> Option<&str> {
    let t = line.trim_start();
    let rest = t.strip_prefix("TYPE")?.trim_start().strip_prefix('=')?;
    Some(rest.trim())
}

fn block_close(line: &str) -> Option<&str> {
    let t = line.trim_start();
    let rest = t.strip_prefix("END")?.trim_start().strip_prefix("TYPE")?.trim_start().strip_prefix('=')?;
    Some(rest.trim())
}

fn key_value(line: &str) -> Option<(&str, &str)> {
    let (k, v) = line.split_once('=')?;
    let k = k.trim();
    (!k.is_empty() && k.chars().next()?.is_ascii_alphabetic()).then_some((k, v.trim()))
}

fn num(v: &str, what: &str) -> Result<f64> {
    v.parse().map_err(|_| Error::Format(format!("{what}: not a number: {v:?}")))
}

/// Read the first cross-section of a CSiCOL file.
pub fn read(path: impl AsRef<Path>) -> Result<Wall> {
    let path = path.as_ref();
    let bytes = std::fs::read(path).map_err(|source| Error::Io { path: path.display().to_string(), source })?;
    let text: String = bytes.iter().map(|&b| b as char).collect(); // latin-1
    parse(&text)
}

pub fn parse(text: &str) -> Result<Wall> {
    let lines: Vec<&str> = text.lines().collect();
    let start = lines
        .iter()
        .position(|l| block_open(l) == Some("XSectionComposite"))
        .ok_or_else(|| Error::Format("no XSectionComposite block".into()))?;

    let (mut fc, mut fy) = (None, None);
    let mut polygon = Vec::new();
    let mut bars = Vec::new();
    let mut rebar: Option<Vec<(String, String)>> = None;
    let mut depth = 0;
    let mut i = start;
    while i < lines.len() {
        let line = lines[i];
        if let Some(name) = block_close(line) {
            depth -= 1;
            if name == "Rebar"
                && let Some(kv) = rebar.take()
            {
                bars.push(bar(&kv)?);
            }
            if depth == 0 {
                break;
            }
        } else if let Some(name) = block_open(line) {
            depth += 1;
            if name == "Rebar" {
                rebar = Some(Vec::new());
            }
        } else if let Some((k, v)) = key_value(line) {
            if let Some(kv) = rebar.as_mut() {
                kv.push((k.to_string(), v.to_string()));
            } else if k == "ConcreteFc" && fc.is_none() {
                fc = Some(num(v, "ConcreteFc")?);
            } else if k == "SteelFy" && fy.is_none() {
                fy = Some(num(v, "SteelFy")?);
            } else if k == "Points" && polygon.is_empty() {
                let n: usize = v.parse().map_err(|_| Error::Format(format!("Points: {v:?}")))?;
                for k in 0..n {
                    let row = lines.get(i + 1 + k).ok_or_else(|| Error::Format("outline truncated".into()))?;
                    let mut it = row.split_whitespace();
                    let (x, y) = (it.next().unwrap_or(""), it.next().unwrap_or(""));
                    polygon.push((num(x, "outline x")?, num(y, "outline y")?));
                }
                i += n;
            }
        }
        i += 1;
    }

    let (Some(fc), Some(fy)) = (fc, fy) else {
        return Err(Error::Format("section material (f'c, fy) missing".into()));
    };
    if polygon.is_empty() || bars.is_empty() {
        return Err(Error::Format("section outline or bars missing".into()));
    }
    let rects = polygon_to_rects(&polygon)?;
    Ok(Wall { section: Section { rects, bars, web: None }, material: Material { fc, fy }, polygon })
}

fn bar(kv: &[(String, String)]) -> Result<Bar> {
    let get = |k: &str| kv.iter().find(|(key, _)| key == k).map(|(_, v)| v.as_str());
    let req = |k: &str| get(k).ok_or_else(|| Error::Format(format!("rebar without {k}"))).and_then(|v| num(v, k));
    let factor = get("Area Factor").map(|v| num(v, "Area Factor")).transpose()?.unwrap_or(1.0);
    Ok(Bar {
        x: req("Xo")?,
        y: req("Yo")?,
        area: req("Area")? * factor,
        designation: designation(get("Desig").unwrap_or("")),
    })
}

/// Split an orthogonal polygon into horizontal strips (exact for rectilinear outlines).
pub fn polygon_to_rects(polygon: &[(f64, f64)]) -> Result<Vec<Rect>> {
    let n = polygon.len();
    let edges = (0..n).map(|i| (polygon[i], polygon[(i + 1) % n]));
    let mut verticals = Vec::new();
    for (a, b) in edges {
        if a.0 == b.0 {
            verticals.push((a.0, a.1.min(b.1), a.1.max(b.1)));
        } else if a.1 != b.1 {
            return Err(Error::Format("only orthogonal outlines are supported".into()));
        }
    }
    let mut ys: Vec<f64> = polygon.iter().map(|p| p.1).collect();
    ys.sort_by(f64::total_cmp);
    ys.dedup();
    let mut rects = Vec::new();
    for w in ys.windows(2) {
        let mid = (w[0] + w[1]) / 2.0;
        let mut xs: Vec<f64> = verticals.iter().filter(|v| v.1 < mid && mid < v.2).map(|v| v.0).collect();
        xs.sort_by(f64::total_cmp);
        for [x0, x1] in xs.as_chunks::<2>().0 {
            rects.push(Rect { x: *x0, y: w[0], w: x1 - x0, h: w[1] - w[0] });
        }
    }
    Ok(rects)
}
