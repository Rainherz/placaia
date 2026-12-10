//! DXF R12 writer for the wall detail. R12 is the most widely readable flavour: AutoCAD, LibreCAD
//! and every viewer open it. Units are centimetres; dimensions are drawn exploded (lines + text).

use std::collections::BTreeMap;
use std::fmt::Write as _;

use placa_core::redesign::{self, Zone};
use placa_core::{rebar, ties};

use crate::cdb::Wall;

const TEXT_H: f64 = 6.0; // ~2.5 mm plotted at 1:25
/// Fixed layers; the bars go on one layer per diameter (`bar_layer`), declared as the wall needs them.
const LAYERS: [(&str, u8); 3] = [("CONCRETO", 7), ("COTAS", 3), ("TEXTO", 7)];

/// AutoCAD colour (ACI) of each commercial diameter: distinct hues, none of the concrete (7), dimension (3) or tie (4, Python writer)
/// colours, in the same order as the app's palette (blue, yellow, orange, magenta, red, violet).
const BAR_COLOURS: [(&str, u8); 6] = [("3/8\"", 5), ("1/2\"", 2), ("5/8\"", 30), ("3/4\"", 6), ("1\"", 1), ("1 3/8\"", 190)];
/// Grey for a designation without an assigned colour.
const OTHER_BAR_COLOUR: u8 = 8;

/// Layer of the bars of one diameter: `ACERO_5-8` for 5/8", `ACERO_1` for 1", `ACERO_1-3-8` for 1 3/8".
pub fn bar_layer(designation: &str) -> String {
    let id: String = designation.trim().trim_end_matches('"').chars().map(|c| if c == '/' || c == ' ' { '-' } else { c }).collect();
    format!("ACERO_{id}")
}

fn bar_colour(designation: &str) -> u8 {
    BAR_COLOURS.iter().find(|(d, _)| *d == designation.trim()).map_or(OTHER_BAR_COLOUR, |(_, c)| *c)
}

/// Length (cm) the boundary-element check requires at each end of the wall (Lb), when it was run.
#[derive(Debug, Clone, Copy, Default, PartialEq, serde::Deserialize)]
#[serde(default)]
pub struct Required {
    pub low: Option<f64>,
    pub high: Option<f64>,
}

struct Dxf(String);

impl Dxf {
    fn pair(&mut self, code: i32, value: impl std::fmt::Display) {
        let _ = write!(self.0, "{code:>3}\n{value}\n");
    }
    fn xy(&mut self, x: f64, y: f64) {
        self.pair(10, fmt(x));
        self.pair(20, fmt(y));
        self.pair(30, "0.0");
    }
    fn entity(&mut self, kind: &str, layer: &str) {
        self.pair(0, kind);
        self.pair(8, layer);
    }
    fn line(&mut self, layer: &str, a: (f64, f64), b: (f64, f64)) {
        self.entity("LINE", layer);
        self.xy(a.0, a.1);
        self.pair(11, fmt(b.0));
        self.pair(21, fmt(b.1));
        self.pair(31, "0.0");
    }
    fn text(&mut self, layer: &str, at: (f64, f64), height: f64, rotation: f64, centred: bool, s: &str) {
        self.entity("TEXT", layer);
        self.xy(at.0, at.1);
        self.pair(40, fmt(height));
        self.pair(1, s);
        if rotation != 0.0 {
            self.pair(50, fmt(rotation));
        }
        if centred {
            self.pair(72, 1); // centre; alignment point in 11/21
            self.pair(11, fmt(at.0));
            self.pair(21, fmt(at.1));
            self.pair(31, "0.0");
        }
    }
}

fn fmt(v: f64) -> String {
    let s = format!("{v:.4}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s.is_empty() || s == "-0" { "0".into() } else { s.into() }
}

/// Dimension value as drawn: at most two decimals, no trailing zeros (595, 67.52, 70).
pub fn dim_text(v: f64) -> String {
    let s = format!("{v:.2}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// Complete DXF text: wall outline in plan, bars, overall and strip dimensions, and bar schedule.
pub fn section_drawing(wall: &Wall, name: &str) -> String {
    section_drawing_with(wall, name, &Required::default())
}

/// [`section_drawing`] with the required boundary length of each end dimensioned next to its core.
pub fn section_drawing_with(wall: &Wall, name: &str, required: &Required) -> String {
    let width = wall.polygon.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max);
    // CSiCOL frame rotated -90° so the wall lies horizontally: (x, y) -> (y, width - x)
    let plan = |x: f64, y: f64| (y, width - x);

    let mut d = Dxf(String::new());
    d.pair(0, "SECTION");
    d.pair(2, "HEADER");
    d.pair(9, "$ACADVER");
    d.pair(1, "AC1009");
    d.pair(0, "ENDSEC");

    d.pair(0, "SECTION");
    d.pair(2, "TABLES");
    d.pair(0, "TABLE");
    d.pair(2, "LAYER");
    let mut designations: Vec<&str> = Vec::new(); // diameters present, in order of appearance
    for b in &wall.section.bars {
        if !designations.contains(&b.designation.as_str()) {
            designations.push(&b.designation);
        }
    }
    d.pair(70, LAYERS.len() + designations.len());
    let declared = LAYERS.iter().map(|&(l, c)| (l.to_string(), c)).chain(designations.iter().map(|&g| (bar_layer(g), bar_colour(g))));
    for (layer, colour) in declared {
        d.pair(0, "LAYER");
        d.pair(2, &layer);
        d.pair(70, 0);
        d.pair(62, colour);
        d.pair(6, "CONTINUOUS");
    }
    d.pair(0, "ENDTAB");
    d.pair(0, "ENDSEC");

    d.pair(0, "SECTION");
    d.pair(2, "ENTITIES");

    // concrete outline
    d.entity("POLYLINE", "CONCRETO");
    d.pair(66, 1);
    d.xy(0.0, 0.0);
    d.pair(70, 1);
    for &(x, y) in &wall.polygon {
        let (px, py) = plan(x, y);
        d.entity("VERTEX", "CONCRETO");
        d.xy(px, py);
    }
    d.entity("SEQEND", "CONCRETO");

    // bars: outline circle plus a filled donut (zero inner diameter), as AutoCAD's DONUT does
    for b in &wall.section.bars {
        let (cx, cy) = plan(b.x, b.y);
        let r = rebar::diameter(&b.designation).unwrap_or_else(|| 2.0 * (b.area / std::f64::consts::PI).sqrt()) / 2.0;
        let layer = bar_layer(&b.designation);
        d.entity("CIRCLE", &layer);
        d.xy(cx, cy);
        d.pair(40, fmt(r));
        d.entity("POLYLINE", &layer);
        d.pair(66, 1);
        d.xy(0.0, 0.0);
        d.pair(70, 1);
        d.pair(40, fmt(r));
        d.pair(41, fmt(r));
        for x in [cx - r / 2.0, cx + r / 2.0] {
            d.entity("VERTEX", &layer);
            d.xy(x, cy);
            d.pair(42, 1); // half-circle bulge
        }
        d.entity("SEQEND", &layer);
    }

    dimensions(&mut d, wall, &plan);
    core_dimensions(&mut d, wall, &plan, required);
    schedule(&mut d, wall, name, (0.0, -90.0));

    d.pair(0, "ENDSEC");
    d.pair(0, "EOF");
    d.0
}

fn dimensions(d: &mut Dxf, wall: &Wall, plan: &impl Fn(f64, f64) -> (f64, f64)) {
    let pts: Vec<(f64, f64)> = wall.polygon.iter().map(|&(x, y)| plan(x, y)).collect();
    let x0 = pts.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
    let x1 = pts.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max);
    let y0 = pts.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
    let tick = 3.0;

    // overall length, below the wall
    let yd = y0 - 30.0;
    for x in [x0, x1] {
        d.line("COTAS", (x, y0 - 2.0), (x, yd - 3.0));
        d.line("COTAS", (x - tick, yd - tick), (x + tick, yd + tick));
    }
    d.line("COTAS", (x0, yd), (x1, yd));
    d.text("COTAS", ((x0 + x1) / 2.0, yd + 2.0), TEXT_H, 0.0, true, &dim_text(x1 - x0));

    // one thickness dimension per strip; end strips are dimensioned outside the wall
    let gap = 25.0;
    for r in &wall.section.rects {
        let (s0, s1) = (r.y, r.y + r.h);
        let (at, edge) = if s0 <= x0 {
            (x0 - gap, s0)
        } else if s1 >= x1 {
            (x1 + gap, s1)
        } else {
            ((s0 + s1) / 2.0, (s0 + s1) / 2.0)
        };
        let (ya, yb) = (plan(r.x, r.y).1, plan(r.x + r.w, r.y).1);
        for y in [ya, yb] {
            if edge != at {
                d.line("COTAS", (edge, y), (at, y));
            }
            d.line("COTAS", (at - tick, y - tick), (at + tick, y + tick));
        }
        d.line("COTAS", (at, ya), (at, yb));
        d.text("COTAS", (at - 2.0, (ya + yb) / 2.0), TEXT_H, 90.0, true, &dim_text(r.w));
    }
}

/// Each confinement core dimensioned along the wall (above it) with its length in cm, plus the length the
/// boundary check requires (Lb) when known. The cores are the engine's own (`placa_core::ties`).
fn core_dimensions(d: &mut Dxf, wall: &Wall, plan: &impl Fn(f64, f64) -> (f64, f64), required: &Required) {
    let top = wall.polygon.iter().map(|&(x, y)| plan(x, y).1).fold(f64::NEG_INFINITY, f64::max);
    let zones = redesign::zones(&wall.section);
    let (yd, tick) = (top + 30.0, 3.0);
    for core in ties::core_ties(&wall.section, &wall.material, &zones) {
        let from = core.pieces.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
        let to = core.pieces.iter().map(|p| p.y + p.h).fold(f64::NEG_INFINITY, f64::max);
        if !from.is_finite() || !to.is_finite() {
            continue;
        }
        for x in [from, to] {
            d.line("COTAS", (x, top + 2.0), (x, yd + 3.0));
            d.line("COTAS", (x - tick, yd - tick), (x + tick, yd + tick));
        }
        d.line("COTAS", (from, yd), (to, yd));
        let mid = (from + to) / 2.0;
        d.text("COTAS", (mid, yd + 2.0), TEXT_H, 0.0, true, &format!("{} cm", dim_text(to - from)));
        let need = if core.zone == Zone::LowEnd { required.low } else { required.high };
        if let Some(lb) = need {
            d.text("COTAS", (mid, yd + 2.0 + TEXT_H * 1.6), TEXT_H, 0.0, true, &format!("Lb req = {} cm", dim_text(lb)));
        }
    }
}

fn schedule(d: &mut Dxf, wall: &Wall, name: &str, origin: (f64, f64)) {
    let props = wall.section.props();
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for b in &wall.section.bars {
        *counts.entry(b.designation.clone()).or_default() += 1;
    }
    let mut groups: Vec<(String, usize)> = counts.into_iter().collect();
    groups.sort_by(|a, b| rebar::diameter(&b.0).unwrap_or(0.0).total_cmp(&rebar::diameter(&a.0).unwrap_or(0.0)));

    let mut lines = vec![
        (format!("PLACA {name}"), TEXT_H * 1.6),
        (format!("f'c = {} kg/cm2   fy = {} kg/cm2", fmt(wall.material.fc), fmt(wall.material.fy)), TEXT_H),
    ];
    lines.extend(groups.iter().map(|(desig, n)| (format!("{n} %%c{desig}"), TEXT_H)));
    lines.push((format!("As = {:.1} cm2   rho = {:.2} %", props.steel_area, props.steel_area / props.area * 100.0), TEXT_H));

    let (x, mut y) = origin;
    for (s, h) in lines {
        d.text("TEXTO", (x, y), h, 0.0, false, &s);
        y -= h * 1.8;
    }
}
