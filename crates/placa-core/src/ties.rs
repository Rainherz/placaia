//! Confinement ties of each end core of the current layout, for the detail drawing and the report.
//! The core is the bars of an end zone plus cover; ties are 3/8" hoops and crossties designed with
//! [`design_confinement`] (Ash, s ≤ min(6·db, b/3, so), hx) as a special boundary element.

use serde::Serialize;

use crate::confinement::{design_confinement_in_core, ConfinementInput};
use crate::redesign::Zone;
use crate::section::{Material, Section};

/// Tie bars tried, smallest first: the first whose legs fit on the core bars is used.
pub const TIES: [&str; 3] = ["3/8\"", "1/2\"", "5/8\""];
/// Clear cover (cm): places the core box around the bars in the drawing.
const COVER: f64 = 4.0;
/// Face to tie axis used for bc and hc, as in the office template (cm).
const COVER_TO_TIE: f64 = 2.0;

/// One rectangular stretch of a core (a core can turn a corner, as in a C or L wall), in section
/// coordinates (cm), with the legs it needs.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TiePiece {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    /// Short and long side of the stretch, the largest bar gap in it, and its own design.
    pub b: f64,
    pub l: f64,
    pub hx: f64,
    pub hx_ok: bool,
    pub s: f64,
    pub legs_b: u32,
    pub legs_l: u32,
    /// Bar rows available for the legs in each direction.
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
    /// Tie spacing of the whole core (cm): the smallest its stretches need.
    pub s: f64,
    pub hx_ok: bool,
    /// The legs Ash asks for fit on the core bars (false: even the largest tie needs more legs).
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

/// hx: the largest distance from a bar to its nearest neighbour (every bar tied).
fn largest_gap(pts: &[(f64, f64)]) -> f64 {
    pts.iter()
        .map(|&(x, y)| {
            pts.iter()
                .filter(|&&(u, v)| (u, v) != (x, y))
                .map(|&(u, v)| (u - x).hypot(v - y))
                .fold(f64::INFINITY, f64::min)
        })
        .filter(|d| d.is_finite())
        .fold(0.0, f64::max)
}

/// Distinct bar positions (1 cm) along one axis: how many legs can engage a bar that way.
fn rows(v: impl Iterator<Item = f64>) -> u32 {
    v.map(|c| c.round() as i64).collect::<std::collections::BTreeSet<_>>().len() as u32
}

/// Ties of the low and high end cores (an end with no bars of its own gets none). Each section
/// rectangle holding bars of the core is one stretch, confined across its thickness.
pub fn core_ties(sec: &Section, mat: &Material, zones: &[Zone]) -> Vec<CoreTies> {
    [Zone::LowEnd, Zone::HighEnd]
        .into_iter()
        .filter_map(|zone| {
            let bars: Vec<_> = sec.bars.iter().zip(zones).filter(|(_, z)| **z == zone).map(|(b, _)| b).collect();
            let dia = |b: &&crate::section::Bar| crate::rebar::diameter(inch(&b.designation)).unwrap_or(0.0);
            let smallest = bars.iter().min_by(|a, b| dia(a).total_cmp(&dia(b)))?;
            let db_min = dia(smallest);
            let db_max = bars.iter().map(dia).fold(0.0, f64::max);
            // the bars of each section rectangle form one stretch of the core
            let mut taken = vec![false; bars.len()];
            let mut groups: Vec<(&crate::section::Rect, Vec<usize>)> = Vec::new();
            for r in &sec.rects {
                let inside: Vec<usize> = (0..bars.len())
                    .filter(|&i| !taken[i])
                    .filter(|&i| bars[i].x >= r.x - 1e-6 && bars[i].x <= r.x + r.w + 1e-6 && bars[i].y >= r.y - 1e-6 && bars[i].y <= r.y + r.h + 1e-6)
                    .collect();
                inside.iter().for_each(|&i| taken[i] = true);
                if !inside.is_empty() {
                    groups.push((r, inside));
                }
            }
            let design = |tie: &str| -> Vec<TiePiece> {
                let tie_d = crate::rebar::diameter(tie).unwrap_or(0.95);
                let tie_a = crate::rebar::area(tie).unwrap_or(0.71);
                let half_edge = COVER + tie_d + db_max / 2.0;
                let c = COVER_TO_TIE;
                let boxes: Vec<(f64, f64, f64, f64, bool)> = groups.iter().map(|(r, inside)| {
                    let xs: Vec<f64> = inside.iter().map(|&i| bars[i].x).collect();
                    let ys: Vec<f64> = inside.iter().map(|&i| bars[i].y).collect();
                    let lo = |v: &[f64]| v.iter().copied().fold(f64::INFINITY, f64::min);
                    let hi = |v: &[f64]| v.iter().copied().fold(f64::NEG_INFINITY, f64::max);
                    let along_y = r.h >= r.w;
                    if along_y {
                        let y0 = (lo(&ys) - half_edge).max(r.y);
                        (r.x, r.w, y0, (hi(&ys) + half_edge).min(r.y + r.h) - y0, true)
                    } else {
                        let x0 = (lo(&xs) - half_edge).max(r.x);
                        (x0, (hi(&xs) + half_edge).min(r.x + r.w) - x0, r.y, r.h, false)
                    }
                }).collect();
                // Ag/Ach of the whole core: its stretches are confined together
                let ag: f64 = boxes.iter().map(|b| b.1 * b.3).sum();
                let ach: f64 = boxes.iter().map(|b| (b.1 - 2.0 * c).max(0.0) * (b.3 - 2.0 * c).max(0.0)).sum();
                let ratio = (ach > 0.0).then_some(ag / ach);
                groups
                    .iter()
                    .zip(&boxes)
                    .map(|((_, inside), &(x, w, y, h, along_y))| {
                        let xs: Vec<f64> = inside.iter().map(|&i| bars[i].x).collect();
                        let ys: Vec<f64> = inside.iter().map(|&i| bars[i].y).collect();
                        let (rows_b, rows_l) = if along_y {
                            (rows(ys.iter().copied()), rows(xs.iter().copied()))
                        } else {
                            (rows(xs.iter().copied()), rows(ys.iter().copied()))
                        };
                        let (b, l) = (w.min(h), w.max(h));
                        let hx = largest_gap(&inside.iter().map(|&i| (bars[i].x, bars[i].y)).collect::<Vec<_>>());
                        let d = design_confinement_in_core(&ConfinementInput {
                            b, h: l, cover_to_tie: c, db_long: db_min, hx, tie_area: tie_a, material: *mat,
                        }, ratio);
                        // legs across b run along l and engage the bar rows along l, and vice versa
                        TiePiece { x, y, w, h, b, l, hx, hx_ok: d.hx_ok, s: d.s, legs_b: d.legs_across_b, legs_l: d.legs_across_h, rows_b: rows_l, rows_l: rows_b }
                    })
                    .collect()
            };
            let fits = |ps: &[TiePiece]| ps.iter().all(|p| p.legs_b <= p.rows_b.max(2) && p.legs_l <= p.rows_l.max(2));
            let (tie, pieces) = TIES
                .iter()
                .map(|t| (*t, design(t)))
                .find(|(_, ps)| fits(ps))
                .unwrap_or_else(|| (TIES[TIES.len() - 1], design(TIES[TIES.len() - 1])));
            Some(CoreTies {
                zone,
                hx_ok: pieces.iter().all(|p| p.hx_ok),
                legs_fit: fits(&pieces),
                smallest_bar: inch(&smallest.designation).to_string(),
                tie: tie.to_string(),
                s: pieces.iter().map(|p| p.s).fold(f64::INFINITY, f64::min),
                pieces,
            })
        })
        .collect()
}
