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
    /// A core length changed: bars moved between an end zone and the web.
    Reshape,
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

/// Bar sizes a proposal may use, as indices into `SIZES`: the smallest core bar and the largest bar.
#[derive(Clone, Copy)]
struct Limits {
    end_min: usize,
    max: usize,
}

/// Every bar of `zone` one size up (+1) or down (-1). None when some bar has no size that way,
/// when an end zone would go below the smallest core bar, or a bar above the largest allowed.
fn resize_zone(sec: &Section, zones: &[Zone], zone: Zone, delta: isize, lim: Limits) -> Option<(Section, Vec<BarChange>)> {
    let mut out = sec.clone();
    let mut changes: Vec<BarChange> = Vec::new();
    let end_min = lim.end_min;
    for (b, z) in out.bars.iter_mut().zip(zones) {
        if *z != zone {
            continue;
        }
        let (name, area) = resized(&b.designation, delta)?;
        let i = size_index(&name)?;
        if (delta < 0 && zone != Zone::Web && i < end_min) || (delta > 0 && i > lim.max) {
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

/// Most common bar size among the bars of `zone`.
fn zone_size(sec: &Section, zones: &[Zone], zone: Zone) -> Option<String> {
    let mut counts: Vec<(String, usize)> = Vec::new();
    for (b, z) in sec.bars.iter().zip(zones) {
        if *z == zone {
            match counts.iter_mut().find(|(d, _)| *d == b.designation) {
                Some(c) => c.1 += 1,
                None => counts.push((b.designation.clone(), 1)),
            }
        }
    }
    counts.into_iter().max_by_key(|c| c.1).map(|c| c.0)
}

/// Set the core at `end` to `length` cm from its edge (`dist` measures a bar's distance to that
/// edge). Returns the new section and zones, the bar changes and the old core length.
fn reshape(
    sec: &Section,
    zones: &[Zone],
    end: Zone,
    length: f64,
    dist: &dyn Fn(f64) -> f64,
) -> Option<(Section, Vec<Zone>, Vec<BarChange>, f64)> {
    let core = zone_size(sec, zones, end)?;
    let web = zone_size(sec, zones, Zone::Web)?;
    let old = sec.bars.iter().zip(zones).filter(|(_, z)| **z == end).map(|(b, _)| dist(b.y)).fold(0.0, f64::max);
    let core_area = crate::rebar::area(SIZES[size_index(&core)?].0)?;
    let web_area = crate::rebar::area(SIZES[size_index(&web)?].0)?;
    let mut out = sec.clone();
    let mut new_zones = zones.to_vec();
    let mut changes: Vec<BarChange> = Vec::new();
    for (i, b) in out.bars.iter_mut().enumerate() {
        let inside = dist(b.y) <= length + 1e-9;
        let (target_zone, size, area) = match (zones[i], inside) {
            (z, true) if z == Zone::Web || z == end => (end, &core, core_area),
            (z, false) if z == end => (Zone::Web, &web, web_area),
            _ => continue,
        };
        new_zones[i] = target_zone;
        if b.designation != *size {
            match changes.iter_mut().find(|c| c.from == b.designation && c.to == *size) {
                Some(c) => c.count += 1,
                None => changes.push(BarChange { from: b.designation.clone(), to: size.clone(), count: 1 }),
            }
            b.designation = size.clone();
            b.area = area;
        }
    }
    (new_zones != zones).then_some((out, new_zones, changes, old))
}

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
    /// Length (cm, from the wall edge) the engineer wants for each core. Bars within it take the
    /// core's bar size, bars beyond it the web's. Ignored if longer than half the wall.
    #[serde(default)]
    pub core_length_low: Option<f64>,
    #[serde(default)]
    pub core_length_high: Option<f64>,
    /// Smallest bar the engineer accepts in the cores (e.g. "3/4\""); cores below it are raised.
    #[serde(default)]
    pub core_min_size: Option<String>,
    /// Largest bar the engineer accepts anywhere (e.g. "1\""); no bar is raised above it.
    #[serde(default)]
    pub max_size: Option<String>,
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
    let first = verify(sec, mat, forces, sign);
    let before = snapshot(sec, &first);
    let mut zones = zones(sec);
    let mut current = sec.clone();
    let mut steps = Vec::new();

    // 0. Core lengths asked by the engineer: move bars between each end zone and the web.
    let lo = sec.rects.iter().map(|r| r.y).fold(f64::INFINITY, f64::min);
    let hi = sec.rects.iter().map(|r| r.y + r.h).fold(f64::NEG_INFINITY, f64::max);
    for (end, wanted, dist) in [
        (Zone::LowEnd, opts.core_length_low, Box::new(move |y: f64| y - lo) as Box<dyn Fn(f64) -> f64>),
        (Zone::HighEnd, opts.core_length_high, Box::new(move |y: f64| hi - y)),
    ] {
        let Some(length) = wanted.filter(|l| *l > 0.0 && *l <= (hi - lo) / 2.0) else { continue };
        if let Some((next, next_zones, changes, old)) = reshape(&current, &zones, end, length, &dist) {
            let v = verify(&next, mat, forces, sign);
            steps.push(Step {
                action: Action::Reshape,
                zone: end,
                reason: format!("longitud del núcleo del {}: {:.0} → {:.0} cm, pedida por el ingeniero", zone_name(end), old, length),
                changes,
                steel_area: next.props().steel_area,
                max_demand_capacity: v.max_demand_capacity(),
                failures: v.failures().count(),
            });
            current = next;
            zones = next_zones;
        }
    }
    // Bar sizes asked by the engineer, never below the office's smallest core bar.
    let office_min = size_index(END_MIN_SIZE).unwrap_or(0);
    let lim = Limits {
        end_min: opts.core_min_size.as_deref().and_then(size_index).map_or(office_min, |i| i.max(office_min)),
        max: opts.max_size.as_deref().and_then(size_index).unwrap_or(SIZES.len() - 1),
    };

    // 0b. Cores below the minimum asked: raise their bars to it.
    if opts.core_min_size.is_some() && lim.end_min <= lim.max {
        let (inch, code) = SIZES[lim.end_min];
        for end in [Zone::LowEnd, Zone::HighEnd].into_iter().filter(free) {
            let mut next = current.clone();
            let mut changes: Vec<BarChange> = Vec::new();
            for (b, z) in next.bars.iter_mut().zip(&zones) {
                if *z != end || size_index(&b.designation).is_none_or(|i| i >= lim.end_min) {
                    continue;
                }
                let to = if b.designation.starts_with('#') { code } else { inch }.to_string();
                match changes.iter_mut().find(|c| c.from == b.designation) {
                    Some(c) => c.count += 1,
                    None => changes.push(BarChange { from: b.designation.clone(), to: to.clone(), count: 1 }),
                }
                b.area = crate::rebar::area(inch).unwrap_or(b.area);
                b.designation = to;
            }
            if changes.is_empty() {
                continue;
            }
            let v = verify(&next, mat, forces, sign);
            steps.push(Step {
                action: Action::Upsize,
                zone: end,
                reason: format!("diámetro mínimo en los núcleos pedido por el ingeniero: Ø{} en el {}", inch, zone_name(end)),
                changes,
                steel_area: next.props().steel_area,
                max_demand_capacity: v.max_demand_capacity(),
                failures: v.failures().count(),
            });
            current = next;
        }
    }
    let mut state = verify(&current, mat, forces, sign);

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
                    let (s, changes) = resize_zone(&current, &zones, z, 1, lim)?;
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
                    let (s, changes) = resize_zone(&current, &zones, z, -1, lim)?;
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
