//! P-M interaction diagram by strain compatibility (εcu = 0.003, Whitney block) with E.060 φ.

use serde::{Deserialize, Serialize};

use crate::section::{beta1, Material, Props, Section};

const ECU: f64 = 0.003;
const ES: f64 = 2.0e6;

/// Bending axis of the wall section.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Axis {
    /// 0°: strain varies along the wall length (y); moment is ETABS M3.
    Strong,
    /// 90°: strain varies along the thickness (x); moment is ETABS M2.
    Weak,
}

impl Axis {
    pub(crate) fn coord(self, x: f64, y: f64) -> f64 {
        match self {
            Axis::Strong => y,
            Axis::Weak => x,
        }
    }
    pub(crate) fn centroid(self, p: &Props) -> f64 {
        self.coord(p.cx, p.cy)
    }
    pub(crate) fn extents(self, sec: &Section) -> (f64, f64) {
        sec.rects.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), r| {
            let (a, len) = match self {
                Axis::Strong => (r.y, r.h),
                Axis::Weak => (r.x, r.w),
            };
            (lo.min(a), hi.max(a + len))
        })
    }
}

/// Which end of the section is compressed: the low- or high-coordinate side along the bending axis.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum End {
    Low,
    High,
}

impl End {
    fn dir(self) -> f64 {
        match self {
            End::Low => -1.0,
            End::High => 1.0,
        }
    }
    /// Compressed end for a moment of this sign (positive M compresses the high side).
    pub fn for_moment(m: f64) -> End {
        if m >= 0.0 { End::High } else { End::Low }
    }
}

/// Nominal (P, M) for neutral-axis depth `c` (cm), compression on `end`.
pub fn nominal_point(sec: &Section, mat: &Material, axis: Axis, end: End, c: f64) -> (f64, f64) {
    let q = point(sec, mat, &sec.props(), axis, end.dir(), c);
    (q.p, q.m)
}

/// Neutral-axis depth c (cm) at which the nominal axial force equals `pn` (tonf, compression +).
/// None when `pn` lies outside pure tension .. pure compression.
pub fn neutral_axis_depth(sec: &Section, mat: &Material, axis: Axis, end: End, pn: f64) -> Option<f64> {
    let props = sec.props();
    let (lo, hi) = axis.extents(sec);
    let h = hi - lo;
    let n = |c: f64| point(sec, mat, &props, axis, end.dir(), c).p;
    let (mut a, mut b) = (1e-4 * h, 1e3 * h);
    if pn < n(a) || pn > n(b) {
        return None;
    }
    for _ in 0..200 {
        let m = 0.5 * (a + b);
        if n(m) < pn { a = m } else { b = m }
        if b - a < 1e-7 * h {
            break;
        }
    }
    Some(0.5 * (a + b))
}

/// Strain and stress of one bar at a given neutral axis (compression positive).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct BarState {
    pub strain: f64,
    /// Steel stress (kg/cm²), limited to ±fy.
    pub stress: f64,
    pub yielded: bool,
}

/// Nominal strain state of the section when it carries axial load `pu`: neutral axis, Whitney
/// block and every bar, with the same assumptions as the interaction diagram. It is what the UI
/// draws for a combination; the verdict itself comes from the diagram.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SectionState {
    pub end: End,
    /// Neutral-axis depth c and block depth a = β1·c (cm), from the compressed edge.
    pub c: f64,
    pub a: f64,
    /// Coordinates (cm, along the bending axis) of the compressed edge and of the neutral axis.
    pub edge: f64,
    pub neutral_axis: f64,
    /// Net concrete force (tonf): the block minus the concrete displaced by compressed bars.
    pub concrete_force: f64,
    /// Same order as `Section::bars`.
    pub bars: Vec<BarState>,
}

pub fn section_state(sec: &Section, mat: &Material, axis: Axis, end: End, pu: f64) -> Option<SectionState> {
    let c = neutral_axis_depth(sec, mat, axis, end, pu)?;
    let dir = end.dir();
    let (lo, hi) = axis.extents(sec);
    let edge = if dir > 0.0 { hi } else { lo };
    let a = beta1(mat.fc) * c;
    let mut concrete = 0.0;
    for rc in &sec.rects {
        let (z_lo, len, wid) = match axis {
            Axis::Strong => (rc.y, rc.h, rc.w),
            Axis::Weak => (rc.x, rc.w, rc.h),
        };
        let z_hi = z_lo + len;
        let (z0, z1) = if dir > 0.0 { (z_lo.max(edge - a), z_hi) } else { (z_lo, z_hi.min(edge + a)) };
        if z1 > z0 {
            concrete += 0.85 * mat.fc * wid * (z1 - z0);
        }
    }
    let bars = sec
        .bars
        .iter()
        .map(|b| {
            let d = (edge - axis.coord(b.x, b.y)) * dir;
            let strain = ECU * (c - d) / c;
            let stress = (ES * strain).clamp(-mat.fy, mat.fy);
            if d <= a && stress > 0.0 {
                concrete -= 0.85 * mat.fc * b.area; // displaced concrete, as in the diagram
            }
            BarState { strain, stress, yielded: (ES * strain).abs() >= mat.fy }
        })
        .collect();
    Some(SectionState { end, c, a, edge, neutral_axis: edge - dir * c, concrete_force: concrete / 1000.0, bars })
}

/// Closed interaction polygon, vertices as (M, P) in tonf·m and tonf. P > 0 is compression.
#[derive(Debug, Clone, Serialize)]
pub struct Diagram {
    pub nominal: Vec<(f64, f64)>,
    pub design: Vec<(f64, f64)>,
    pub p0: f64,
    pub pt: f64,
    pub phi_pn_max: f64,
}

struct NomPoint {
    p: f64,
    m: f64,
    eps_t: f64,
}

/// Point of the nominal diagram for neutral-axis depth `c`.
/// `dir = 1` compresses the high-coordinate side, `-1` the low side.
fn point(sec: &Section, mat: &Material, props: &Props, axis: Axis, dir: f64, c: f64) -> NomPoint {
    let (lo, hi) = axis.extents(sec);
    let top = if dir > 0.0 { hi } else { lo };
    let r = axis.centroid(props);
    let a = beta1(mat.fc) * c;

    let (mut n, mut m) = (0.0, 0.0);
    for rc in &sec.rects {
        let (z_lo, len, wid) = match axis {
            Axis::Strong => (rc.y, rc.h, rc.w),
            Axis::Weak => (rc.x, rc.w, rc.h),
        };
        let z_hi = z_lo + len;
        let (z0, z1) = if dir > 0.0 { (z_lo.max(top - a), z_hi) } else { (z_lo, z_hi.min(top + a)) };
        if z1 <= z0 {
            continue;
        }
        let f = 0.85 * mat.fc * wid * (z1 - z0);
        n += f;
        m += f * ((z0 + z1) / 2.0 - r);
    }

    let (mut eps_t, mut dt) = (f64::INFINITY, 0.0);
    for b in &sec.bars {
        let z = axis.coord(b.x, b.y);
        let d = (top - z) * dir;
        let eps = ECU * (c - d) / c;
        let mut fs = (ES * eps).clamp(-mat.fy, mat.fy);
        if d <= a && fs > 0.0 {
            fs -= 0.85 * mat.fc; // concrete displaced by the bar
        }
        let f = fs * b.area;
        n += f;
        m += f * (z - r);
        if d > dt {
            dt = d;
            eps_t = eps;
        }
    }
    NomPoint { p: n / 1000.0, m: m / 1e5, eps_t }
}

/// φ for tied members, E.060 9.3.2: 0.70 in compression, rising linearly to 0.90
/// as φPn drops from min(0.1 f'c Ag, φPb) to zero.
fn phi_e060(pn: f64, props: &Props, mat: &Material, pb: f64) -> f64 {
    let lim = (0.1 * mat.fc * props.area / 1000.0).min(0.7 * pb);
    if pn <= 0.0 {
        return 0.9;
    }
    let phi_pn = 0.7 * pn;
    if phi_pn >= lim { 0.7 } else { 0.9 - 0.2 * (phi_pn / lim) }
}

pub fn interaction(sec: &Section, mat: &Material, axis: Axis) -> Diagram {
    let props = sec.props();
    let (lo, hi) = axis.extents(sec);
    let h = hi - lo;
    let p0 = (0.85 * mat.fc * (props.area - props.steel_area) + mat.fy * props.steel_area) / 1000.0;
    let pt = -(mat.fy * props.steel_area) / 1000.0;
    let phi_pn_max = 0.7 * 0.8 * p0;
    let r = axis.centroid(&props);
    let ey = mat.fy / ES;

    // Pure tension and pure compression carry a moment when the steel is not symmetric.
    let moment_of = |stress: f64| {
        sec.bars.iter().map(|b| stress * b.area * (axis.coord(b.x, b.y) - r)).sum::<f64>() / 1e5
    };
    let mt = moment_of(-mat.fy);
    let m0 = moment_of(mat.fy - 0.85 * mat.fc);

    let branch = |dir: f64| -> Vec<(f64, f64, f64)> {
        let pts: Vec<NomPoint> = (0..=160)
            .map(|i| h * 10f64.powf(-2.2 + 3.0 * i as f64 / 160.0))
            .map(|c| point(sec, mat, &props, axis, dir, c))
            .collect();
        let pb = pts.iter().rfind(|q| q.eps_t <= -ey).map_or(0.0, |q| q.p);
        let mut out = vec![(mt, pt, 0.9)];
        out.extend(pts.iter().map(|q| (q.m, q.p, phi_e060(q.p, &props, mat, pb))));
        out.push((m0, p0, 0.7));
        out
    };

    let pos = branch(1.0);
    let mut neg = branch(-1.0);
    neg.reverse();
    let ring: Vec<_> = pos.into_iter().chain(neg).collect();

    let nominal = ring.iter().map(|&(m, p, _)| (m, p)).collect();
    let design = ring
        .iter()
        .map(|&(m, p, phi)| {
            let (dm, dp) = (phi * m, phi * p);
            if dp > phi_pn_max { (dm * phi_pn_max / dp, phi_pn_max) } else { (dm, dp) }
        })
        .collect();

    Diagram { nominal, design, p0, pt, phi_pn_max }
}

fn sign0(x: f64) -> f64 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        0.0
    }
}

/// Ray casting: is (m, p) inside the polygon?
pub fn inside(poly: &[(f64, f64)], m: f64, p: f64) -> bool {
    let mut ins = false;
    let mut j = poly.len() - 1;
    for i in 0..poly.len() {
        let ((xi, yi), (xj, yj)) = (poly[i], poly[j]);
        if (yi > p) != (yj > p) && m < (xj - xi) * (p - yi) / (yj - yi) + xi {
            ins = !ins;
        }
        j = i;
    }
    ins
}

/// Largest |M| where the polygon crosses axial load `p` on the side of `sign`.
pub fn capacity_at(poly: &[(f64, f64)], p: f64, sign: f64) -> f64 {
    let sign = sign0(sign);
    let mut best: f64 = 0.0;
    let mut j = poly.len() - 1;
    for i in 0..poly.len() {
        let ((xi, yi), (xj, yj)) = (poly[i], poly[j]);
        if (yi - p) * (yj - p) <= 0.0 && yi != yj {
            let x = xi + (xj - xi) * (p - yi) / (yj - yi);
            if sign0(x) == sign || (x == 0.0 && best == 0.0) {
                best = best.max(x.abs());
            }
        }
        j = i;
    }
    best
}

impl Diagram {
    pub fn contains(&self, m: f64, pu: f64) -> bool {
        inside(&self.design, m, pu)
    }
    pub fn design_capacity(&self, pu: f64, sign: f64) -> f64 {
        capacity_at(&self.design, pu, sign)
    }
    pub fn nominal_capacity(&self, p: f64, sign: f64) -> f64 {
        capacity_at(&self.nominal, p, sign)
    }
}
