//! Transverse reinforcement of boundary elements (E.060 21.9.7.6 / 21.6.4), per office template.

use serde::{Deserialize, Serialize};

use crate::section::Material;

/// Minimum longitudinal ratio at wall ends used by the office: 1.6·√f'c / fy.
pub fn rho_min_end(mat: &Material) -> f64 {
    1.6 * mat.fc.sqrt() / mat.fy
}

/// so = 10 + (35 − hx)/3 cm, kept between 10 and 15 cm.
/// The office template does not apply the 15 cm cap; it never governed there because b/3 did.
pub fn so(hx: f64) -> f64 {
    (10.0 + (35.0 - hx) / 3.0).clamp(10.0, 15.0)
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ConfinementInput {
    /// Confined core outer dimensions (cm): `b` across the wall thickness, `h` along the wall.
    pub b: f64,
    pub h: f64,
    /// Distance from concrete face to the tie centreline used for bc, hc (cm). Template: 2.
    pub cover_to_tie: f64,
    /// Smallest longitudinal bar diameter in the core (cm).
    pub db_long: f64,
    /// Largest spacing between laterally supported longitudinal bars (cm).
    pub hx: f64,
    /// Area of one tie leg (cm²).
    pub tie_area: f64,
    pub material: Material,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct ConfinementResult {
    pub hx_max: f64,
    pub hx_ok: bool,
    pub so: f64,
    pub s_max: f64,
    /// Spacing used, rounded down to 2.5 cm.
    pub s: f64,
    /// (Ash1, Ash2) in cm² for legs crossing the core along `b` and along `h`.
    pub ash_across_b: (f64, f64),
    pub ash_across_h: (f64, f64),
    pub legs_across_b: u32,
    pub legs_across_h: u32,
}

pub fn design_confinement(i: &ConfinementInput) -> ConfinementResult {
    let (fc, fy) = (i.material.fc, i.material.fy);
    let hx_max = (2.0 * i.b.min(i.h) / 3.0).min(35.0);
    let so = so(i.hx);
    let s_max = (6.0 * i.db_long).min(i.b.min(i.h) / 3.0).min(so);
    let s = (s_max / 2.5).floor() * 2.5;
    let (bc, hc) = (i.b - 2.0 * i.cover_to_tie, i.h - 2.0 * i.cover_to_tie);
    let ag_ach = (i.b * i.h) / (bc * hc);
    let ash = |dim: f64| (0.3 * (ag_ach - 1.0) * fc / fy * s * dim, 0.09 * s * dim * fc / fy);
    let (across_b, across_h) = (ash(bc), ash(hc));
    let legs = |a: (f64, f64)| ((a.0.max(a.1) / i.tie_area) - 1e-9).ceil().max(2.0) as u32;
    ConfinementResult {
        hx_max,
        hx_ok: i.hx <= hx_max,
        so,
        s_max,
        s,
        ash_across_b: across_b,
        ash_across_h: across_h,
        legs_across_b: legs(across_b),
        legs_across_h: legs(across_h),
    }
}
