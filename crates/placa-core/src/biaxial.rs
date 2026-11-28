//! Biaxial flexo-compression: strain compatibility with the neutral axis at any angle (εcu =
//! 0.003, Whitney block clipped exactly against each rectangle, no fibres) and E.060 φ.
//!
//! Conventions match `interaction` and `check`: the compression direction is the unit vector
//! u = (cos θ, sin θ) in the section plane; the weak-axis moment (ETABS M2) is Σ F·(x − cx) and the
//! strong-axis moment (ETABS M3) is Σ F·(y − cy), so θ = 90° reproduces the strong-axis diagram and
//! θ = 0° the weak-axis one. The demand/capacity ratio is measured along the ray of the demand
//! (M2, M3) in the moment plane at the demand's Pu.

use rayon::prelude::*;
use serde::Serialize;

use crate::check::{PierForce, SignConvention, serialize_dc};
use crate::section::{Material, Section, beta1};
use crate::spectrum::Article;

const ECU: f64 = 0.003;
const ES: f64 = 2.0e6;

pub const ARTICLES: [Article; 2] = [
    Article {
        code: "E060_2009.10.2",
        description: "Compatibilidad de deformaciones, εcu = 0.003 y bloque de Whitney con eje neutro en cualquier dirección",
        verified: false,
        reference: "E.060-2009, art. 10.2 (por contrastar con el texto oficial)",
    },
    Article {
        code: "E060_2009.9.3.2",
        description: "Factor φ de flexocompresión aplicado a la resistencia biaxial",
        verified: false,
        reference: "E.060-2009, art. 9.3.2 (por contrastar con el texto oficial)",
    },
];

/// Design resultant for one neutral-axis direction (tonf, tonf·m).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct BiaxialPoint {
    pub theta: f64,
    pub c: f64,
    pub p: f64,
    /// Weak-axis (ETABS M2) and strong-axis (ETABS M3) moments.
    pub m2: f64,
    pub m3: f64,
    pub phi: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BiaxialCheck {
    pub force: PierForce,
    pub pu: f64,
    /// Signed demand in the section convention (sign convention applied).
    pub mu2: f64,
    pub mu3: f64,
    /// Design capacity |φMn| along the demand direction at Pu (0 when Pu is out of range).
    pub capacity: f64,
    #[serde(serialize_with = "serialize_dc")]
    pub demand_capacity: f64,
    pub inside: bool,
    /// Pu is beyond the design range (no contour): the ratio is infinite in memory, capped on the wire.
    pub out_of_range: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BiaxialVerification {
    pub checks: Vec<BiaxialCheck>,
    #[serde(serialize_with = "serialize_dc")]
    pub max_demand_capacity: f64,
    pub passes: bool,
    /// Some combination has no capacity at all (see [`BiaxialCheck::out_of_range`]).
    pub out_of_range: bool,
    pub angles: usize,
    pub articles: Vec<Article>,
}

struct Geometry {
    rects: Vec<[(f64, f64); 4]>,
    cx: f64,
    cy: f64,
    area: f64,
    steel: f64,
}

fn geometry(sec: &Section) -> Geometry {
    let p = sec.props();
    let rects = sec
        .rects
        .iter()
        .map(|r| {
            [
                (r.x, r.y),
                (r.x + r.w, r.y),
                (r.x + r.w, r.y + r.h),
                (r.x, r.y + r.h),
            ]
        })
        .collect();
    Geometry {
        rects,
        cx: p.cx,
        cy: p.cy,
        area: p.area,
        steel: p.steel_area,
    }
}

/// Area and first moments (∫x dA, ∫y dA) of a polygon clipped to the half-plane u·p >= limit.
fn clipped(poly: &[(f64, f64)], u: (f64, f64), limit: f64) -> (f64, f64, f64) {
    let inside = |p: (f64, f64)| p.0 * u.0 + p.1 * u.1 >= limit;
    let mut out: Vec<(f64, f64)> = Vec::with_capacity(8);
    for i in 0..poly.len() {
        let (a, b) = (poly[i], poly[(i + 1) % poly.len()]);
        let (ia, ib) = (inside(a), inside(b));
        if ia {
            out.push(a);
        }
        if ia != ib {
            let (da, db) = (a.0 * u.0 + a.1 * u.1 - limit, b.0 * u.0 + b.1 * u.1 - limit);
            let t = da / (da - db);
            out.push((a.0 + t * (b.0 - a.0), a.1 + t * (b.1 - a.1)));
        }
    }
    if out.len() < 3 {
        return (0.0, 0.0, 0.0);
    }
    let (mut a2, mut sx, mut sy) = (0.0, 0.0, 0.0);
    for i in 0..out.len() {
        let (p, q) = (out[i], out[(i + 1) % out.len()]);
        let cr = p.0 * q.1 - q.0 * p.1;
        a2 += cr;
        sx += (p.0 + q.0) * cr;
        sy += (p.1 + q.1) * cr;
    }
    let area = a2 / 2.0;
    if area.abs() < 1e-12 {
        return (0.0, 0.0, 0.0);
    }
    (area, sx / 6.0, sy / 6.0)
}

struct Nominal {
    p: f64,
    m2: f64,
    m3: f64,
    eps_t: f64,
}

/// Nominal resultant for compression direction `u` and neutral-axis depth `c` (cm).
fn nominal(sec: &Section, g: &Geometry, mat: &Material, u: (f64, f64), c: f64) -> Nominal {
    let top = g
        .rects
        .iter()
        .flatten()
        .map(|p| p.0 * u.0 + p.1 * u.1)
        .fold(f64::NEG_INFINITY, f64::max);
    let a = beta1(mat.fc) * c;
    let (mut n, mut m2, mut m3) = (0.0, 0.0, 0.0);
    for r in &g.rects {
        let (area, qx, qy) = clipped(r, u, top - a);
        if area <= 0.0 {
            continue;
        }
        let k = 0.85 * mat.fc;
        n += k * area;
        m2 += k * (qx - g.cx * area);
        m3 += k * (qy - g.cy * area);
    }
    let (mut eps_t, mut dt) = (f64::INFINITY, f64::NEG_INFINITY);
    for b in &sec.bars {
        let d = top - (b.x * u.0 + b.y * u.1);
        let eps = ECU * (c - d) / c;
        let mut fs = (ES * eps).clamp(-mat.fy, mat.fy);
        if d <= a && fs > 0.0 {
            fs -= 0.85 * mat.fc; // concrete displaced by the bar
        }
        let f = fs * b.area;
        n += f;
        m2 += f * (b.x - g.cx);
        m3 += f * (b.y - g.cy);
        if d > dt {
            dt = d;
            eps_t = eps;
        }
    }
    Nominal {
        p: n / 1000.0,
        m2: m2 / 1e5,
        m3: m3 / 1e5,
        eps_t,
    }
}

fn depth_extent(g: &Geometry, u: (f64, f64)) -> f64 {
    let z = g.rects.iter().flatten().map(|p| p.0 * u.0 + p.1 * u.1);
    let (lo, hi) = z.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| {
        (lo.min(v), hi.max(v))
    });
    hi - lo
}

/// Axial load at balanced failure for direction `u`, defined as in `interaction`: the last depth
/// of the same c-grid whose extreme steel strain still reaches yield in tension.
fn balanced_p(sec: &Section, g: &Geometry, mat: &Material, u: (f64, f64)) -> f64 {
    let h = depth_extent(g, u);
    let ey = mat.fy / ES;
    (0..=160)
        .map(|i| h * 10f64.powf(-2.2 + 3.0 * i as f64 / 160.0))
        .map(|c| nominal(sec, g, mat, u, c))
        .rfind(|q| q.eps_t <= -ey)
        .map_or(0.0, |q| q.p)
}

/// φ of E.060 9.3.2, identical to the uniaxial diagram.
fn phi(pn: f64, g: &Geometry, mat: &Material, pb: f64) -> f64 {
    let lim = (0.1 * mat.fc * g.area / 1000.0).min(0.7 * pb);
    if pn <= 0.0 {
        return 0.9;
    }
    let phi_pn = 0.7 * pn;
    if phi_pn >= lim {
        0.7
    } else {
        0.9 - 0.2 * (phi_pn / lim)
    }
}

/// What depends on the neutral-axis direction only (not on Pu): the unit vector, the depth extent and the
/// balanced axial load. A row-by-row check computes it once per angle instead of once per row and angle.
struct Direction {
    theta: f64,
    u: (f64, f64),
    h: f64,
    pb: f64,
}

fn direction(sec: &Section, g: &Geometry, mat: &Material, theta: f64) -> Direction {
    let u = (theta.to_radians().cos(), theta.to_radians().sin());
    Direction { theta, u, h: depth_extent(g, u), pb: balanced_p(sec, g, mat, u) }
}

/// One `Direction` per angle, in angle order. The angles are independent (each is 161 strain-compatibility
/// evaluations), so they are computed in parallel; the collected vector keeps the order, whatever the threads.
fn directions(sec: &Section, g: &Geometry, mat: &Material, angles: usize) -> Vec<Direction> {
    (0..angles)
        .into_par_iter()
        .map(|k| direction(sec, g, mat, 360.0 * k as f64 / angles as f64))
        .collect()
}

/// Design point at Pu for the compression direction `d`, or None when Pu is beyond the design range
/// (above φPn,max or below φ times pure tension).
fn design_at_direction(
    sec: &Section,
    g: &Geometry,
    mat: &Material,
    d: &Direction,
    pu: f64,
) -> Option<BiaxialPoint> {
    let p0 = (0.85 * mat.fc * (g.area - g.steel) + mat.fy * g.steel) / 1000.0;
    let pt = -(mat.fy * g.steel) / 1000.0;
    if pu > 0.7 * 0.8 * p0 || pu < 0.9 * pt {
        return None;
    }
    let (u, h, pb) = (d.u, d.h, d.pb);
    let design_p = |c: f64| {
        let q = nominal(sec, g, mat, u, c);
        (phi(q.p, g, mat, pb) * q.p, q)
    };
    let (mut a, mut b) = (1e-4 * h, 1e3 * h);
    if pu < design_p(a).0 || pu > design_p(b).0 {
        return None;
    }
    for _ in 0..80 {
        let m = 0.5 * (a + b);
        if design_p(m).0 < pu {
            a = m
        } else {
            b = m
        }
        if b - a < 1e-9 * h {
            break;
        }
    }
    let c = 0.5 * (a + b);
    let (_, q) = design_p(c);
    let f = phi(q.p, g, mat, pb);
    Some(BiaxialPoint {
        theta: d.theta,
        c,
        p: f * q.p,
        m2: f * q.m2,
        m3: f * q.m3,
        phi: f,
    })
}

/// Design point at Pu for compression direction θ (degrees).
#[cfg(test)]
fn design_at(sec: &Section, g: &Geometry, mat: &Material, theta: f64, pu: f64) -> Option<BiaxialPoint> {
    design_at_direction(sec, g, mat, &direction(sec, g, mat, theta), pu)
}

/// Design moment contour (φMn2, φMn3) at Pu, one point per neutral-axis direction.
pub fn contour_at(sec: &Section, mat: &Material, pu: f64, angles: usize) -> Vec<BiaxialPoint> {
    let g = geometry(sec);
    contour_of(sec, &g, mat, &directions(sec, &g, mat, angles), pu)
}

fn contour_of(sec: &Section, g: &Geometry, mat: &Material, dirs: &[Direction], pu: f64) -> Vec<BiaxialPoint> {
    dirs.iter().filter_map(|d| design_at_direction(sec, g, mat, d, pu)).collect()
}

/// Distance from the origin to the contour polygon along the unit direction `dir` in (M2, M3).
fn radius_along(contour: &[BiaxialPoint], dir: (f64, f64)) -> f64 {
    let mut best: f64 = 0.0;
    let n = contour.len();
    for i in 0..n {
        let (a, b) = (contour[i], contour[(i + 1) % n]);
        let (ex, ey) = (b.m2 - a.m2, b.m3 - a.m3);
        // t·dir = a + s·e  ->  [dir, -e] [t, s]^T = a
        let det = dir.0 * (-ey) - dir.1 * (-ex);
        if det.abs() < 1e-15 {
            continue;
        }
        let t = (a.m2 * (-ey) - a.m3 * (-ex)) / det;
        let s = (dir.0 * a.m3 - dir.1 * a.m2) / det;
        if t > 0.0 && (-1e-12..=1.0 + 1e-12).contains(&s) {
            best = best.max(t);
        }
    }
    best
}

/// Capacity |φMn| along the demand direction (mu2, mu3) on a contour, and the demand/capacity ratio (infinite when
/// there is no capacity at all).
fn capacity_and_ratio(contour: &[BiaxialPoint], mu2: f64, mu3: f64) -> (f64, f64) {
    let norm = (mu2 * mu2 + mu3 * mu3).sqrt();
    if contour.len() < 3 {
        (0.0, f64::INFINITY)
    } else if norm == 0.0 {
        (0.0, 0.0)
    } else {
        let cap = radius_along(contour, (mu2 / norm, mu3 / norm));
        (cap, if cap > 0.0 { norm / cap } else { f64::INFINITY })
    }
}

/// Rows checked together by [`first_failing_row`] before it looks at the outcome.
const SCREEN_BATCH: usize = 8;

/// Index (in the order given) of the first row that fails the biaxial check under any of `signs`, or `None`
/// when every row passes: the same decision as `!check_biaxial_signs(..).passes` row by row (same contours, same
/// ratios, `ratio <= 1`), without building the rest of the rows once one has failed. Rows are verified in
/// parallel batches of a fixed size and the lowest failing index of the first failing batch is returned, so the
/// answer does not depend on the number of threads. Callers that screen many similar sections put the rows that
/// failed last time first.
pub fn first_failing_row(
    sec: &Section,
    mat: &Material,
    forces: &[PierForce],
    signs: &[SignConvention],
    angles: usize,
) -> Option<usize> {
    let angles = angles.max(8);
    let g = geometry(sec);
    let dirs = directions(sec, &g, mat, angles);
    for (b, batch) in forces.chunks(SCREEN_BATCH).enumerate() {
        let failing = batch
            .par_iter()
            .enumerate()
            .filter_map(|(i, f)| {
                let contour = contour_of(sec, &g, mat, &dirs, -f.p);
                let fails = signs.iter().any(|&sign| {
                    let k = match sign {
                        SignConvention::AsExported => 1.0,
                        SignConvention::Inverted => -1.0,
                    };
                    let (_, ratio) = capacity_and_ratio(&contour, k * f.m2, k * f.m3);
                    ratio > 1.0 || ratio.is_nan()
                });
                fails.then_some(i)
            })
            .min();
        if let Some(i) = failing {
            return Some(b * SCREEN_BATCH + i);
        }
    }
    None
}

/// [`first_failing_row`] for many sections against the same rows, one entry per section in the order given. The
/// sections are independent and screened in parallel.
pub fn first_failing_rows(
    secs: &[Section],
    mat: &Material,
    forces: &[PierForce],
    signs: &[SignConvention],
    angles: usize,
) -> Vec<Option<usize>> {
    secs.par_iter().map(|sec| first_failing_row(sec, mat, forces, signs, angles)).collect()
}

/// Biaxial check of every pier-force row: ratio |Mu| / |φMn| along the demand direction at Pu.
pub fn check_biaxial(
    sec: &Section,
    mat: &Material,
    forces: &[PierForce],
    sign: SignConvention,
    angles: usize,
) -> BiaxialVerification {
    check_biaxial_signs(sec, mat, forces, &[sign], angles).remove(0)
}

/// [`check_biaxial`] for several sign conventions at once, in the order given. The contour at a given Pu
/// depends neither on the sign (it only flips the demand) nor on the row, so it is built once per distinct
/// Pu and shared by every sign; the distinct contours are independent and are computed in parallel. Every
/// number is the one a call per sign would give, whatever the number of threads.
pub fn check_biaxial_signs(
    sec: &Section,
    mat: &Material,
    forces: &[PierForce],
    signs: &[SignConvention],
    angles: usize,
) -> Vec<BiaxialVerification> {
    let angles = angles.max(8);
    let g = geometry(sec);
    let dirs = directions(sec, &g, mat, angles);
    let mut pus: Vec<u64> = forces.iter().map(|f| (-f.p).to_bits()).collect();
    pus.sort_unstable();
    pus.dedup();
    let contours: Vec<(u64, Vec<BiaxialPoint>)> = pus
        .par_iter()
        .map(|&bits| (bits, contour_of(sec, &g, mat, &dirs, f64::from_bits(bits))))
        .collect();
    let contour_for = |pu: f64| {
        let i = contours
            .binary_search_by_key(&pu.to_bits(), |(b, _)| *b)
            .expect("a contour for every Pu");
        &contours[i].1
    };
    signs
        .iter()
        .map(|&sign| {
            let k = match sign {
                SignConvention::AsExported => 1.0,
                SignConvention::Inverted => -1.0,
            };
            let checks: Vec<BiaxialCheck> = forces
                .iter()
                .map(|f| {
                    let pu = -f.p;
                    let (mu2, mu3) = (k * f.m2, k * f.m3);
                    let (capacity, ratio) = capacity_and_ratio(contour_for(pu), mu2, mu3);
                    BiaxialCheck {
                        force: f.clone(),
                        pu,
                        mu2,
                        mu3,
                        capacity,
                        demand_capacity: ratio,
                        inside: ratio <= 1.0,
                        out_of_range: !ratio.is_finite(),
                    }
                })
                .collect();
            let max_demand_capacity = checks.iter().map(|c| c.demand_capacity).fold(0.0, f64::max);
            BiaxialVerification {
                passes: checks.iter().all(|c| c.inside),
                out_of_range: checks.iter().any(|c| c.out_of_range),
                max_demand_capacity,
                checks,
                angles,
                articles: ARTICLES.to_vec(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::interaction::{Axis, interaction};
    use crate::section::{Bar, Rect};

    fn rect_wall(b: f64, h: f64, bars_per_face: usize) -> Section {
        let mut bars = Vec::new();
        for i in 0..bars_per_face {
            let y = 6.0 + (h - 12.0) * i as f64 / (bars_per_face - 1) as f64;
            for x in [6.0, b - 6.0] {
                bars.push(Bar {
                    x,
                    y,
                    area: 2.84,
                    designation: "3/4\"".into(),
                });
            }
        }
        Section {
            rects: vec![Rect {
                x: 0.0,
                y: 0.0,
                w: b,
                h,
            }],
            bars,
            web: None,
        }
    }

    const MAT: Material = Material {
        fc: 280.0,
        fy: 4200.0,
    };

    fn force(p: f64, m2: f64, m3: f64) -> PierForce {
        PierForce {
            story: "N1".into(),
            pier: "PX".into(),
            combo: "C".into(),
            location: "Bottom".into(),
            p,
            v2: 0.0,
            v3: 0.0,
            t: 0.0,
            m2,
            m3,
        }
    }

    #[test]
    fn clipping_a_square_gives_exact_area_and_centroid() {
        let sq = [(0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)];
        let (a, qx, qy) = clipped(&sq, (0.0, 1.0), 6.0); // top 4 cm strip
        assert!(
            (a - 40.0).abs() < 1e-12
                && (qx / a - 5.0).abs() < 1e-12
                && (qy / a - 8.0).abs() < 1e-12
        );
        let s = std::f64::consts::FRAC_1_SQRT_2;
        let (a, qx, _) = clipped(&sq, (s, s), 15.0 * s); // corner triangle x + y >= 15
        assert!((a - 12.5).abs() < 1e-9, "{a}");
        assert!((qx / a - 25.0 / 3.0).abs() < 1e-9);
    }

    #[test]
    fn axis_directions_reproduce_the_uniaxial_diagrams() {
        let sec = rect_wall(30.0, 300.0, 12);
        let g = geometry(&sec);
        for pu in [-50.0, 0.0, 150.0, 400.0] {
            let strong = interaction(&sec, &MAT, Axis::Strong).design_capacity(pu, 1.0);
            let weak = interaction(&sec, &MAT, Axis::Weak).design_capacity(pu, 1.0);
            let s = design_at(&sec, &g, &MAT, 90.0, pu).unwrap();
            let w = design_at(&sec, &g, &MAT, 0.0, pu).unwrap();
            assert!(
                (s.m3 - strong).abs() <= 0.01 * strong,
                "Pu {pu}: biaxial {} vs strong {strong}",
                s.m3
            );
            assert!(
                (w.m2 - weak).abs() <= 0.01 * weak,
                "Pu {pu}: biaxial {} vs weak {weak}",
                w.m2
            );
            assert!(s.m2.abs() < 1e-6 * s.m3.abs().max(1.0)); // symmetric: no cross moment
        }
    }

    #[test]
    fn demand_on_an_axis_matches_the_uniaxial_ratio() {
        let sec = rect_wall(30.0, 300.0, 12);
        let forces = [force(-200.0, 0.0, 300.0), force(-200.0, 20.0, 0.0)];
        let bi = check_biaxial(&sec, &MAT, &forces, SignConvention::AsExported, 144);
        let uni = crate::check::verify(&sec, &MAT, &forces, SignConvention::AsExported);
        let r_strong = uni.checks[0].strong.demand_capacity;
        let r_weak = uni.checks[1].weak.demand_capacity;
        assert!((bi.checks[0].demand_capacity - r_strong).abs() <= 0.01 * r_strong);
        assert!((bi.checks[1].demand_capacity - r_weak).abs() <= 0.01 * r_weak);
    }

    #[test]
    fn symmetric_section_gives_the_same_ratio_for_opposite_demands() {
        let sec = rect_wall(40.0, 40.0, 4);
        let a = check_biaxial(
            &sec,
            &MAT,
            &[force(-60.0, 8.0, 5.0)],
            SignConvention::AsExported,
            144,
        );
        let b = check_biaxial(
            &sec,
            &MAT,
            &[force(-60.0, -8.0, -5.0)],
            SignConvention::AsExported,
            144,
        );
        let ra = a.checks[0].demand_capacity;
        assert!((ra - b.checks[0].demand_capacity).abs() < 1e-6 * ra);
    }

    #[test]
    fn diagonal_demand_is_harder_than_its_axis_components_alone() {
        // Square column: the contour lies inside the box of the axis capacities.
        let sec = rect_wall(40.0, 40.0, 4);
        let diag = 10.0 / std::f64::consts::SQRT_2;
        let f = [force(-80.0, diag, diag)];
        let bi = check_biaxial(&sec, &MAT, &f, SignConvention::AsExported, 144);
        let uni = crate::check::verify(&sec, &MAT, &f, SignConvention::AsExported);
        let separate = uni.checks[0]
            .strong
            .demand_capacity
            .max(uni.checks[0].weak.demand_capacity);
        assert!(bi.checks[0].demand_capacity > separate);
    }

    #[test]
    fn out_of_range_axial_load_fails_and_results_are_deterministic() {
        let sec = rect_wall(30.0, 300.0, 12);
        let crush = check_biaxial(
            &sec,
            &MAT,
            &[force(-1e5, 0.0, 0.0)],
            SignConvention::AsExported,
            36,
        );
        assert!(!crush.passes && crush.max_demand_capacity.is_infinite());
        let f = [force(-300.0, 15.0, 250.0)];
        let a = check_biaxial(&sec, &MAT, &f, SignConvention::Inverted, 72);
        let b = check_biaxial(&sec, &MAT, &f, SignConvention::Inverted, 72);
        assert_eq!(
            a.max_demand_capacity.to_bits(),
            b.max_demand_capacity.to_bits()
        );
        assert!(a.articles.iter().all(|x| !x.verified));
    }

    #[test]
    fn no_capacity_is_flagged_and_serialises_as_a_finite_capped_ratio() {
        // A combination far above the pure-compression capacity Po has no contour: the in-memory
        // ratio is infinite, but the JSON must carry a finite value plus an explicit flag
        // (serde_json would otherwise write null and crash every consumer).
        let sec = rect_wall(30.0, 300.0, 12);
        let v = check_biaxial(
            &sec,
            &MAT,
            &[force(-1e5, 10.0, 10.0), force(-100.0, 0.0, 1.0)],
            SignConvention::AsExported,
            36,
        );
        assert!(!v.passes && v.checks[0].out_of_range && !v.checks[1].out_of_range);
        let j = serde_json::to_value(&v).unwrap();
        let dc = j["checks"][0]["demand_capacity"].as_f64().expect("not null");
        assert_eq!(dc, crate::check::DC_CAP);
        assert_eq!(j["max_demand_capacity"].as_f64(), Some(crate::check::DC_CAP));
        assert_eq!(j["checks"][0]["out_of_range"], true);
        assert_eq!(j["out_of_range"], true);
        assert!(j["checks"][1]["demand_capacity"].as_f64().unwrap() < 1.0);
    }

    /// Bits of the ratios captured with the engine before the angle context was hoisted out of the
    /// per-row loop: the speed-up must not move a single bit.
    #[test]
    fn check_biaxial_bits_are_unchanged() {
        let sec = rect_wall(30.0, 300.0, 12);
        let forces = [
            force(-200.0, 12.0, 300.0),
            force(-450.0, -20.0, 250.0),
            force(30.0, 5.0, 90.0),
            force(-200.0, 12.0, 310.0),
        ];
        type Bits = (SignConvention, [(u64, u64); 4], u64);
        let expected: [Bits; 2] = [
            (
                SignConvention::AsExported,
                [
                    (0x407c1405a04746fd, 0x3fe562cf01f7f96f),
                    (0x407bfa9b3f079a5f, 0x3fe1ed7cb7981235),
                    (0x4071c4995be1c091, 0x3fd44adc78b5a92d),
                    (0x407c33ddd90b2657, 0x3fe6001066063b5d),
                ],
                0x3fe6001066063b5d,
            ),
            (
                SignConvention::Inverted,
                [
                    (0x407c1405a04746fc, 0x3fe562cf01f7f970),
                    (0x407bfa9b3f079a5f, 0x3fe1ed7cb7981235),
                    (0x4071c4995be1c093, 0x3fd44adc78b5a92a),
                    (0x407c33ddd90b2658, 0x3fe6001066063b5c),
                ],
                0x3fe6001066063b5c,
            ),
        ];
        for (sign, rows, worst) in expected {
            let v = check_biaxial(&sec, &MAT, &forces, sign, 72);
            let got: Vec<(u64, u64)> = v
                .checks
                .iter()
                .map(|c| (c.capacity.to_bits(), c.demand_capacity.to_bits()))
                .collect();
            assert_eq!(got, rows.to_vec(), "{sign:?}");
            assert_eq!(v.max_demand_capacity.to_bits(), worst);
        }
    }

    #[test]
    fn both_signs_in_one_call_equal_one_call_per_sign() {
        let sec = rect_wall(30.0, 300.0, 12);
        let forces = [force(-200.0, 12.0, 300.0), force(-450.0, -20.0, 250.0), force(-1e5, 1.0, 1.0)];
        let signs = [SignConvention::AsExported, SignConvention::Inverted];
        let both = check_biaxial_signs(&sec, &MAT, &forces, &signs, 72);
        for (sign, v) in signs.iter().zip(&both) {
            assert_eq!(v, &check_biaxial(&sec, &MAT, &forces, *sign, 72));
        }
    }

    #[test]
    fn the_result_does_not_depend_on_the_number_of_threads() {
        let sec = rect_wall(30.0, 300.0, 12);
        let forces: Vec<PierForce> = (0..40)
            .map(|i| force(-50.0 - 9.0 * i as f64, 3.0 + i as f64, 200.0 + 4.0 * i as f64))
            .collect();
        let signs = [SignConvention::AsExported, SignConvention::Inverted];
        let run = |threads: usize| {
            rayon::ThreadPoolBuilder::new()
                .num_threads(threads)
                .build()
                .unwrap()
                .install(|| check_biaxial_signs(&sec, &MAT, &forces, &signs, 72))
        };
        let one = run(1);
        assert_eq!(one, run(2));
        assert_eq!(one, run(7));
    }

    /// Rows with rising demand: the first `k` pass, the rest fail for at least one sign.
    fn rising_rows(n: usize) -> Vec<PierForce> {
        (0..n)
            .map(|i| force(-100.0 - 6.0 * i as f64, 2.0 + 0.8 * i as f64, 120.0 + 14.0 * i as f64))
            .collect()
    }

    #[test]
    fn the_screen_names_the_first_failing_row_and_agrees_with_the_full_check() {
        let sec = rect_wall(30.0, 300.0, 12);
        let signs = [SignConvention::AsExported, SignConvention::Inverted];
        let rows = rising_rows(30);
        let full = check_biaxial_signs(&sec, &MAT, &rows, &signs, 72);
        let first_failing = (0..rows.len()).find(|&i| full.iter().any(|v| !v.checks[i].inside));
        assert!(first_failing.is_some_and(|i| i > 8), "the scenario must cross a parallel chunk ({first_failing:?})");
        assert_eq!(first_failing_row(&sec, &MAT, &rows, &signs, 72), first_failing);
        // Rows that all pass: no failure. Rows reordered: the first one in the given order.
        let passing = &rows[..first_failing.unwrap()];
        assert_eq!(first_failing_row(&sec, &MAT, passing, &signs, 72), None);
        let mut reversed = rows.clone();
        reversed.reverse();
        let full_rev = check_biaxial_signs(&sec, &MAT, &reversed, &signs, 72);
        let expect = (0..reversed.len()).find(|&i| full_rev.iter().any(|v| !v.checks[i].inside));
        assert_eq!(first_failing_row(&sec, &MAT, &reversed, &signs, 72), expect);
    }

    #[test]
    fn the_screen_does_not_depend_on_the_number_of_threads() {
        let sec = rect_wall(30.0, 300.0, 12);
        let signs = [SignConvention::AsExported, SignConvention::Inverted];
        let rows = rising_rows(40);
        let run = |threads: usize| {
            rayon::ThreadPoolBuilder::new()
                .num_threads(threads)
                .build()
                .unwrap()
                .install(|| first_failing_row(&sec, &MAT, &rows, &signs, 72))
        };
        assert_eq!(run(1), run(3));
        assert_eq!(run(1), run(8));
    }

    #[test]
    fn screening_many_sections_equals_screening_each_one() {
        let secs: Vec<Section> = [(30.0, 300.0, 12), (30.0, 300.0, 6), (40.0, 250.0, 8), (25.0, 300.0, 4)]
            .iter()
            .map(|&(b, h, n)| rect_wall(b, h, n))
            .collect();
        let signs = [SignConvention::AsExported, SignConvention::Inverted];
        let rows = rising_rows(30);
        let each: Vec<Option<usize>> = secs.iter().map(|s| first_failing_row(s, &MAT, &rows, &signs, 72)).collect();
        assert!(each.iter().any(|r| r.is_some()), "some section must fail");
        let run = |threads: usize| {
            rayon::ThreadPoolBuilder::new()
                .num_threads(threads)
                .build()
                .unwrap()
                .install(|| first_failing_rows(&secs, &MAT, &rows, &signs, 72))
        };
        assert_eq!(run(1), each);
        assert_eq!(run(4), each);
    }
}
