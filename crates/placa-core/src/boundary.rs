//! Need and extent of special boundary elements, E.060 21.9.7, along the wall length (strong axis).
//! Follows the office template procedure, with c from strain compatibility on the real section.

use serde::{Deserialize, Serialize};

use crate::check::{PierForce, SignConvention};
use crate::interaction::Axis;
pub use crate::interaction::{neutral_axis_depth, End};
use crate::section::{Material, Section};

/// Inputs that come from the engineer's model, not from the section.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct BoundaryInput {
    /// Design displacement at the top of the wall, δu (cm).
    pub delta_u: f64,
    /// Total wall height, hm (m).
    pub hm: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EndCheck {
    pub end: End,
    /// Largest neutral-axis depth with this end compressed (cm).
    pub c_max: f64,
    pub governing: Option<String>,
    pub c_limit: f64,
    pub needs_by_displacement: bool,
    /// Largest extreme-fibre compressive stress, gross section, linear elastic (kg/cm²).
    pub stress_max: f64,
    pub needs_by_stress: bool,
    /// Horizontal extent of the boundary element from the compressed edge (cm).
    pub length: f64,
    /// Longitudinal steel ratio within 0.15·lm of this end.
    pub rho_end: f64,
    pub rho_ok: bool,
}

/// c_lim = lm / (600 · δu/hm), with δu/hm not less than 0.005. lm and δu in cm, hm in m.
pub fn c_limit(lm: f64, delta_u: f64, hm: f64) -> f64 {
    lm / (600.0 * (delta_u / (hm * 100.0)).max(0.005))
}

/// Boundary element length: max(c − 0.1·lm, c/2).
pub fn boundary_length(c: f64, lm: f64) -> f64 {
    (c - 0.1 * lm).max(c / 2.0)
}

/// Web thickness: width of the rectangle that runs furthest along the wall length.
fn web_thickness(sec: &Section) -> f64 {
    sec.rects.iter().max_by(|a, b| a.h.total_cmp(&b.h)).map_or(0.0, |r| r.w)
}

pub fn check_boundaries(
    sec: &Section,
    mat: &Material,
    forces: &[PierForce],
    sign: SignConvention,
    input: &BoundaryInput,
) -> Vec<EndCheck> {
    let axis = Axis::Strong;
    let props = sec.props();
    let (lo, hi) = axis.extents(sec);
    let lm = hi - lo;
    let inertia = sec.inertia(true);
    let k = match sign {
        SignConvention::AsExported => 1.0,
        SignConvention::Inverted => -1.0,
    };
    let c_lim = c_limit(lm, input.delta_u, input.hm);
    let zone = 0.15 * lm;
    let rho_min = crate::confinement::rho_min_end(mat);
    let web = web_thickness(sec);

    [End::Low, End::High]
        .into_iter()
        .map(|end| {
            let (mut c_max, mut governing, mut stress_max) = (0.0, None, 0.0_f64);
            let fibre = match end {
                End::Low => props.cy - lo,
                End::High => hi - props.cy,
            };
            for f in forces {
                let (pu, mu) = (-f.p, k * f.m3);
                if End::for_moment(mu) != end {
                    continue;
                }
                let sigma = pu * 1000.0 / props.area + mu.abs() * 1e5 * fibre / inertia;
                stress_max = stress_max.max(sigma);
                if let Some(c) = neutral_axis_depth(sec, mat, axis, end, pu)
                    && c > c_max
                {
                    c_max = c;
                    governing = Some(format!("{} {} {}", f.story, f.combo, f.location));
                }
            }
            let steel: f64 = sec
                .bars
                .iter()
                .filter(|b| match end {
                    End::Low => b.y - lo <= zone,
                    End::High => hi - b.y <= zone,
                })
                .map(|b| b.area)
                .sum();
            let rho_end = steel / (web * zone);
            EndCheck {
                end,
                c_max,
                governing,
                c_limit: c_lim,
                needs_by_displacement: c_max >= c_lim,
                stress_max,
                needs_by_stress: stress_max >= 0.2 * mat.fc,
                length: boundary_length(c_max, lm),
                rho_end,
                rho_ok: rho_end >= rho_min,
            }
        })
        .collect()
}
