//! Correction and lightening of an existing layout, zone by zone, keeping every bar position.
//!
//! The section is split into its two end zones (cores) and the web. While some combination falls
//! outside the diagram, each zone is tried one bar size up and the zone that removes the most
//! excess demand per cm² added is kept: the diagram grows only on the side where the loads stick
//! out. Then each zone is tried one size down, kept only if every combination still passes and the
//! minimum ratios hold. Each step is recorded with its reason and its effect.

use serde::{Deserialize, Serialize};

use crate::check::{verify, PierForce, SignConvention, Verification};
use crate::confinement::rho_min_end;
use crate::section::{Material, Section};

/// Bar sizes in order, as inch designations with their CSiCOL code.
const SIZES: [(&str, &str); 6] = [("3/8\"", "#3"), ("1/2\"", "#4"), ("5/8\"", "#5"), ("3/4\"", "#6"), ("1\"", "#8"), ("1 3/8\"", "#11")];
const RHO_WEB_MIN: f64 = 0.0025;
/// Smallest bar the office puts in a confined end (practice, not a code limit).
const END_MIN_SIZE: &str = "5/8\"";
const MAX_STEPS: usize = 40;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Zone {
    LowEnd,
    Web,
    HighEnd,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Upsize,
    Downsize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BarChange {
    pub from: String,
    pub to: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Step {
    pub action: Action,
    pub zone: Zone,
    pub changes: Vec<BarChange>,
    pub reason: String,
    /// State after the step.
    pub steel_area: f64,
    pub max_demand_capacity: f64,
    pub failures: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Snapshot {
    pub steel_area: f64,
    pub max_demand_capacity: f64,
    pub failures: usize,
    pub passes: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Redesign {
    pub section: Section,
    pub zones: Vec<Zone>,
    pub steps: Vec<Step>,
    pub before: Snapshot,
    pub after: Snapshot,
    pub passes: bool,
}

fn size_index(designation: &str) -> Option<usize> {
    SIZES.iter().position(|(inch, code)| *inch == designation || *code == designation)
}

/// The same size family as the input: CSiCOL codes stay codes, inches stay inches.
fn resized(designation: &str, delta: isize) -> Option<(String, f64)> {
    let i = size_index(designation)? as isize + delta;
    if i < 0 || i as usize >= SIZES.len() {
        return None;
    }
    let (inch, code) = SIZES[i as usize];
    let name = if designation.starts_with('#') { code } else { inch };
    Some((name.to_string(), crate::rebar::area(inch)?))
}

/// Zone of each bar: the web takes the size of the bar nearest the middle of the wall; each end
/// zone runs from its edge to the last bar of a different size on that half.
pub fn zones(sec: &Section) -> Vec<Zone> {
    let lo = sec.rects.iter().map(|r| r.y).fold(f64::INFINITY, f64::min);
    let hi = sec.rects.iter().map(|r| r.y + r.h).fold(f64::NEG_INFINITY, f64::max);
    let mid = (lo + hi) / 2.0;
    let web_size = sec
        .bars
        .iter()
        .min_by(|a, b| (a.y - mid).abs().total_cmp(&(b.y - mid).abs()))
        .map(|b| b.designation.clone())
        .unwrap_or_default();
    let fallback = 0.1 * (hi - lo);
    let low_edge = sec.bars.iter().filter(|b| b.y < mid && b.designation != web_size).map(|b| b.y).fold(lo + fallback, f64::max);
    let high_edge = sec.bars.iter().filter(|b| b.y > mid && b.designation != web_size).map(|b| b.y).fold(hi - fallback, f64::min);
    sec.bars
        .iter()
        .map(|b| if b.y <= low_edge { Zone::LowEnd } else if b.y >= high_edge { Zone::HighEnd } else { Zone::Web })
        .collect()
}

fn excess(v: &Verification) -> f64 {
    v.checks
        .iter()
        .map(|c| {
            [c.strong.demand_capacity, c.weak.demand_capacity]
                .iter()
                .map(|&dc| if dc.is_finite() { (dc - 1.0).max(0.0) } else { 10.0 })
                .sum::<f64>()
        })
        .sum()
}

fn snapshot(sec: &Section, v: &Verification) -> Snapshot {
    Snapshot {
        steel_area: sec.props().steel_area,
        max_demand_capacity: v.max_demand_capacity(),
        failures: v.failures().count(),
        passes: v.passes(),
    }
}

/// Minimum ratios a lighter layout must keep: web ≥ 0.0025 and each end zone of 0.15·lm ≥ 1.6√f'c/fy.
fn minimums_ok(sec: &Section, mat: &Material, zones: &[Zone]) -> bool {
    let lm = sec.length();
    let lo = sec.rects.iter().map(|r| r.y).fold(f64::INFINITY, f64::min);
    let t = sec.web_thickness();
    let web: Vec<_> = sec.bars.iter().zip(zones).filter(|(_, z)| **z == Zone::Web).map(|(b, _)| b).collect();
    if web.len() > 1 {
        let span = web.iter().map(|b| b.y).fold(f64::NEG_INFINITY, f64::max) - web.iter().map(|b| b.y).fold(f64::INFINITY, f64::min);
        let area: f64 = web.iter().map(|b| b.area).sum();
        if span > 0.0 && area / (t * span) < RHO_WEB_MIN {
            return false;
        }
    }
    let zone = 0.15 * lm;
    let end = |near: &dyn Fn(f64) -> bool| sec.bars.iter().filter(|b| near(b.y)).map(|b| b.area).sum::<f64>() / (t * zone);
    let rho = rho_min_end(mat);
    end(&|y| y - lo <= zone) >= rho && end(&|y| lo + lm - y <= zone) >= rho
}

/// Every bar of `zone` one size up (+1) or down (-1). None when some bar has no size that way,
/// or when an end zone would go below the office's smallest core bar.
fn resize_zone(sec: &Section, zones: &[Zone], zone: Zone, delta: isize) -> Option<(Section, Vec<BarChange>)> {
    let mut out = sec.clone();
    let mut changes: Vec<BarChange> = Vec::new();
    let end_min = size_index(END_MIN_SIZE)?;
    for (b, z) in out.bars.iter_mut().zip(zones) {
        if *z != zone {
            continue;
        }
        let (name, area) = resized(&b.designation, delta)?;
        if zone != Zone::Web && size_index(&name)? < end_min {
            return None;
        }
        match changes.iter_mut().find(|c| c.from == b.designation) {
            Some(c) => c.count += 1,
            None => changes.push(BarChange { from: b.designation.clone(), to: name.clone(), count: 1 }),
        }
        b.designation = name;
        b.area = area;
    }
    (!changes.is_empty()).then_some((out, changes))
}

const ZONES: [Zone; 3] = [Zone::LowEnd, Zone::HighEnd, Zone::Web];

fn zone_name(z: Zone) -> &'static str {
    match z {
        Zone::LowEnd => "extremo izquierdo",
        Zone::HighEnd => "extremo derecho",
        Zone::Web => "alma",
    }
}

/// What the engineer asks of a proposal: zones to keep exactly as they are.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct RedesignOptions {
    #[serde(default)]
    pub locked: Vec<Zone>,
}

pub fn redesign(sec: &Section, mat: &Material, forces: &[PierForce], sign: SignConvention) -> Redesign {
    redesign_with(sec, mat, forces, sign, &RedesignOptions::default())
}

/// Same as [`redesign`], never touching the zones the engineer locked.
pub fn redesign_with(
    sec: &Section,
    mat: &Material,
    forces: &[PierForce],
    sign: SignConvention,
    opts: &RedesignOptions,
) -> Redesign {
    let free = |z: &Zone| !opts.locked.contains(z);
    let zones = zones(sec);
    let first = verify(sec, mat, forces, sign);
    let before = snapshot(sec, &first);
    let mut current = sec.clone();
    let mut state = first;
    let mut steps = Vec::new();

    // 1. Correct: add steel where it removes the most excess per cm², at the ends first (the
    //    flexural steel of a wall; the web grows the diagram on both sides) and the web only
    //    when no end helps.
    while !state.passes() && steps.len() < MAX_STEPS {
        let base_excess = excess(&state);
        let base_area = current.props().steel_area;
        let try_zones = |candidates: &[Zone]| {
            candidates
                .iter()
                .filter_map(|&z| {
                    let (s, changes) = resize_zone(&current, &zones, z, 1)?;
                    let v = verify(&s, mat, forces, sign);
                    let gain = base_excess - excess(&v);
                    let added = s.props().steel_area - base_area;
                    (gain > 1e-9 && added > 0.0).then_some((gain / added, z, s, changes, v, gain))
                })
                .max_by(|a, b| a.0.total_cmp(&b.0))
        };
        let ends: Vec<Zone> = [Zone::LowEnd, Zone::HighEnd].into_iter().filter(free).collect();
        let web: Vec<Zone> = [Zone::Web].into_iter().filter(free).collect();
        let best = try_zones(&ends).or_else(|| try_zones(&web));
        let Some((_, zone, s, changes, v, gain)) = best else { break };
        steps.push(Step {
            action: Action::Upsize,
            zone,
            reason: format!(
                "{} combinaciones fuera del diagrama: subir un diámetro en el {} reduce el exceso de D/C en {:.2}, más que en otra zona por cm² agregado",
                state.failures().count(), zone_name(zone), gain
            ),
            changes,
            steel_area: s.props().steel_area,
            max_demand_capacity: v.max_demand_capacity(),
            failures: v.failures().count(),
        });
        current = s;
        state = v;
    }

    // 2. Lighten: drop sizes where every combination still passes and the minimums hold.
    if state.passes() {
        while steps.len() < MAX_STEPS {
            let base_area = current.props().steel_area;
            let best = ZONES
                .iter()
                .filter(|z| free(z))
                .filter_map(|&z| {
                    let (s, changes) = resize_zone(&current, &zones, z, -1)?;
                    if !minimums_ok(&s, mat, &zones) {
                        return None;
                    }
                    let v = verify(&s, mat, forces, sign);
                    v.passes().then(|| (base_area - s.props().steel_area, z, s, changes, v))
                })
                .max_by(|a, b| a.0.total_cmp(&b.0));
            let Some((saved, zone, s, changes, v)) = best else { break };
            steps.push(Step {
                action: Action::Downsize,
                zone,
                reason: format!(
                    "el {} tiene margen: bajar un diámetro ahorra {:.1} cm² y todas las combinaciones siguen dentro (D/C máx {:.2})",
                    zone_name(zone), saved, v.max_demand_capacity()
                ),
                changes,
                steel_area: s.props().steel_area,
                max_demand_capacity: v.max_demand_capacity(),
                failures: v.failures().count(),
            });
            current = s;
            state = v;
        }
    }

    let after = snapshot(&current, &state);
    Redesign { section: current, zones, steps, before, after, passes: after.passes }
}
