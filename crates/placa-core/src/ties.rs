//! Confinement ties of each end core of the current layout, for the detail drawing and the report,
//! per E.060 21.9.7.6 (boundary elements of structural walls):
//! (c) closed hoops and crossties as in 21.6.4.1(c), each crosstie on a perimeter bar, with legs no
//!     more than 350 mm apart (21.6.4.3);
//! (d) tie size: 8 mm for bars up to 5/8", 3/8" up to 1", 1/2" for larger bars;
//! (e) spacing not over 10 db of the smallest confined bar, the least dimension of the boundary
//!     element, or 250 mm.
//! The Ash equations (21-3), (21-4) are for columns (21.6.4.1(b)); 21.9.7.6 does not ask for them.

use serde::Serialize;

use crate::redesign::Zone;
use crate::section::{Bar, Material, Section};

/// Clear cover (cm): places the core box around the bars.
const COVER: f64 = 4.0;
/// 21.6.4.3: largest distance between legs or crossties (cm).
const HX_MAX: f64 = 35.0;
/// 21.9.7.6(e): absolute spacing cap (cm).
const S_MAX: f64 = 25.0;

/// One rectangular stretch of a core (a core can turn a corner, as in a C or L wall), in section
/// coordinates (cm), with the legs it needs.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TiePiece {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    /// Short and long side of the stretch (cm).
    pub b: f64,
    pub l: f64,
    /// Distance between legs along the long side (cm) and whether it is within 350 mm.
    pub hx: f64,
    pub hx_ok: bool,
    pub s: f64,
    /// Legs across the short side (hoop sides included) and across the long side (hoop sides plus
    /// crossties over the thickness).
    pub legs_b: u32,
    pub legs_l: u32,
    /// Bar rows the legs can engage in each direction.
    pub rows_b: u32,
    pub rows_l: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CoreTies {
    pub zone: Zone,
    pub pieces: Vec<TiePiece>,
    /// Smallest longitudinal bar of the core (inch designation).
    pub smallest_bar: String,
    pub tie: String,
    /// Tie spacing of the whole core (cm).
    pub s: f64,
    pub hx_ok: bool,
    /// Every leg lands on a bar.
    pub legs_fit: bool,
}

fn inch(d: &str) -> &str {
    match d {
        "#3" => "3/8\"",
        "#4" => "1/2\"",
        "#5" => "5/8\"",
        "#6" => "3/4\"",
        "#8" => "1\"",
        "#11" => "1 3/8\"",
        other => other,
    }
}

/// 21.9.7.6(d). 8 mm is not stocked in the bar table: 3/8" (9.5 mm) covers it.
fn tie_for(db_max: f64) -> &'static str {
    if db_max <= 2.54 + 1e-6 { "3/8\"" } else { "1/2\"" }
}

/// Distinct bar positions (1 cm) along one axis.
fn rows(v: impl Iterator<Item = f64>) -> u32 {
    v.map(|c| c.round() as i64).collect::<std::collections::BTreeSet<_>>().len() as u32
}

/// Legs needed so that they are no more than `HX_MAX` apart over `span` (at least the hoop's two).
fn legs_over(span: f64) -> u32 {
    ((span / HX_MAX).ceil() as u32 + 1).max(2)
}

/// Ties of the low and high end cores (an end with no bars of its own gets none). Each section
/// rectangle holding bars of the core is one stretch, confined across its thickness.
pub fn core_ties(sec: &Section, _mat: &Material, zones: &[Zone]) -> Vec<CoreTies> {
    [Zone::LowEnd, Zone::HighEnd]
        .into_iter()
        .filter_map(|zone| {
            let bars: Vec<&Bar> = sec.bars.iter().zip(zones).filter(|(_, z)| **z == zone).map(|(b, _)| b).collect();
            let dia = |b: &&Bar| crate::rebar::diameter(inch(&b.designation)).unwrap_or(0.0);
            let smallest = bars.iter().min_by(|a, b| dia(a).total_cmp(&dia(b)))?;
            let db_min = dia(smallest);
            let db_max = bars.iter().map(dia).fold(0.0, f64::max);
            let tie = tie_for(db_max);
            let tie_d = crate::rebar::diameter(tie).unwrap_or(0.95);
            let half_edge = COVER + tie_d + db_max / 2.0;

            let mut taken = vec![false; bars.len()];
            let mut pieces = Vec::new();
            for r in &sec.rects {
                let inside: Vec<usize> = (0..bars.len())
                    .filter(|&i| !taken[i])
                    .filter(|&i| bars[i].x >= r.x - 1e-6 && bars[i].x <= r.x + r.w + 1e-6 && bars[i].y >= r.y - 1e-6 && bars[i].y <= r.y + r.h + 1e-6)
                    .collect();
                if inside.is_empty() {
                    continue;
                }
                inside.iter().for_each(|&i| taken[i] = true);
                let xs: Vec<f64> = inside.iter().map(|&i| bars[i].x).collect();
                let ys: Vec<f64> = inside.iter().map(|&i| bars[i].y).collect();
                let lo = |v: &[f64]| v.iter().copied().fold(f64::INFINITY, f64::min);
                let hi = |v: &[f64]| v.iter().copied().fold(f64::NEG_INFINITY, f64::max);
                // across the rectangle's thickness the stretch takes all of it; along it, the bars plus cover
                let along_y = r.h >= r.w;
                let (x, w, y, h) = if along_y {
                    let y0 = (lo(&ys) - half_edge).max(r.y);
                    (r.x, r.w, y0, (hi(&ys) + half_edge).min(r.y + r.h) - y0)
                } else {
                    let x0 = (lo(&xs) - half_edge).max(r.x);
                    (x0, (hi(&xs) + half_edge).min(r.x + r.w) - x0, r.y, r.h)
                };
                let (b, l) = (w.min(h), w.max(h));
                // legs over the long side engage the bar rows along it, and vice versa
                let (along_l, along_b) = if along_y { (&ys, &xs) } else { (&xs, &ys) };
                let (rows_l, rows_b) = (rows(along_l.iter().copied()), rows(along_b.iter().copied()));
                let (span_l, span_b) = (hi(along_l) - lo(along_l), hi(along_b) - lo(along_b));
                let legs_l = legs_over(span_l);
                let legs_b = legs_over(span_b);
                let hx = if legs_l > 1 { span_l / (legs_l - 1) as f64 } else { span_l };
                let s = ((10.0 * db_min).min(b).min(S_MAX) / 2.5).floor() * 2.5;
                pieces.push(TiePiece { x, y, w, h, b, l, hx, hx_ok: hx <= HX_MAX + 1e-9, s, legs_b, legs_l, rows_b, rows_l });
            }
            Some(CoreTies {
                zone,
                hx_ok: pieces.iter().all(|p| p.hx_ok),
                legs_fit: pieces.iter().all(|p| p.legs_l <= p.rows_l.max(2) && p.legs_b <= p.rows_b.max(2)),
                smallest_bar: inch(&smallest.designation).to_string(),
                tie: tie.to_string(),
                s: pieces.iter().map(|p| p.s).fold(f64::INFINITY, f64::min),
                pieces,
            })
        })
        .collect()
}
