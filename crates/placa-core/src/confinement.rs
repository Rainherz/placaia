//! Transverse reinforcement of boundary elements (E.060 21.9.7.6 / 21.6.4), per office template.
//! Ends where no special boundary element is needed follow the ordinary-ties rule of E.060 21.9.7.6.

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
    design_confinement_in_core(i, None)
}

/// Same as [`design_confinement`] for one rectangular stretch of a larger core (an L or C corner):
/// `ag_ach` is the gross-to-confined area ratio of the whole core, not of the stretch alone.
pub fn design_confinement_in_core(i: &ConfinementInput, ag_ach: Option<f64>) -> ConfinementResult {
    let (fc, fy) = (i.material.fc, i.material.fy);
    let hx_max = (2.0 * i.b.min(i.h) / 3.0).min(35.0);
    let so = so(i.hx);
    let s_max = (6.0 * i.db_long).min(i.b.min(i.h) / 3.0).min(so);
    let s = (s_max / 2.5).floor() * 2.5;
    let (bc, hc) = (i.b - 2.0 * i.cover_to_tie, i.h - 2.0 * i.cover_to_tie);
    let ag_ach = ag_ach.unwrap_or((i.b * i.h) / (bc * hc));
    let ash = |dim: f64| {
        (
            0.3 * (ag_ach - 1.0) * fc / fy * s * dim,
            0.09 * s * dim * fc / fy,
        )
    };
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

/// Transverse reinforcement an end of the wall gets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum EndDetail {
    /// Special boundary element: hoops and crossties with Ash and hx limits.
    #[default]
    Special,
    /// No special boundary element needed, but the end steel is heavy: ordinary ties.
    Ordinary,
    /// No special boundary element needed and a light end: only the horizontal web bars.
    None,
}

/// Largest tie spacing at an end without a special boundary element (cm), E.060 21.9.7.6.
pub const ORDINARY_TIE_SPACING_MAX: f64 = 20.0;

/// Longitudinal ratio at the wall end above which ordinary ties are required when no special
/// boundary element is: 2.8/fy with fy in MPa, E.060 21.9.7.6 (fy comes in kg/cm²).
pub fn rho_limit_ordinary(mat: &Material) -> f64 {
    2.8 / (mat.fy * crate::web::MPA_PER_KGCM2)
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct EndDetailResult {
    pub detail: EndDetail,
    /// Longitudinal ratio at the end and the limit it is compared with.
    pub rho_end: f64,
    pub rho_limit: f64,
    /// Tie spacing limit (cm) when the detail is `Ordinary`.
    pub tie_spacing_max: Option<f64>,
}

/// Detail of one wall end, E.060 21.9.7.6. Where a special boundary element is needed it is
/// designed with `design_confinement`; otherwise a longitudinal ratio at the end above 2.8/fy
/// asks for ordinary ties at no more than 20 cm, and a lighter end gets no confinement beyond
/// the horizontal web bars.
pub fn end_detail(needs_special: bool, rho_end: f64, mat: &Material) -> EndDetailResult {
    let rho_limit = rho_limit_ordinary(mat);
    let detail = if needs_special {
        EndDetail::Special
    } else if rho_end > rho_limit {
        EndDetail::Ordinary
    } else {
        EndDetail::None
    };
    EndDetailResult {
        detail,
        rho_end,
        rho_limit,
        tie_spacing_max: (detail == EndDetail::Ordinary).then_some(ORDINARY_TIE_SPACING_MAX),
    }
}

#[cfg(test)]
mod end_detail_tests {
    use super::*;

    const MAT: Material = Material {
        fc: 210.0,
        fy: 4200.0,
    };

    #[test]
    fn limit_is_2_8_over_fy_in_mpa() {
        // E.060 21.9.7.6: fy 4200 kg/cm² = 411.88 MPa -> 2.8 / 411.88 = 0.0067981
        assert!((rho_limit_ordinary(&MAT) - 0.0067981).abs() < 1e-6);
    }

    #[test]
    fn needed_boundary_element_stays_special_whatever_the_ratio() {
        // E.060 21.9.7.6: the rule only applies where no special boundary element is needed.
        for rho in [0.0, 0.0068, 0.03] {
            let r = end_detail(true, rho, &MAT);
            assert_eq!((r.detail, r.tie_spacing_max), (EndDetail::Special, None));
        }
    }

    #[test]
    fn heavy_end_without_boundary_element_gets_ordinary_ties_at_20_cm() {
        // 6 bars 5/8" (11.94 cm²) in the 30 cm end zone of a 35 cm wall: rho = 0.01137 > 0.0068
        let rho = 11.94 / (35.0 * 30.0);
        let r = end_detail(false, rho, &MAT);
        assert_eq!(r.detail, EndDetail::Ordinary);
        assert_eq!(r.tie_spacing_max, Some(20.0));
    }

    #[test]
    fn light_end_without_boundary_element_gets_no_confinement() {
        // 4 bars 1/2" (5.16 cm²) in the same zone: rho = 0.00491 <= 0.0068
        let r = end_detail(false, 5.16 / (35.0 * 30.0), &MAT);
        assert_eq!((r.detail, r.tie_spacing_max), (EndDetail::None, None));
    }

    #[test]
    fn a_ratio_equal_to_the_limit_does_not_exceed_it() {
        let r = end_detail(false, rho_limit_ordinary(&MAT), &MAT);
        assert_eq!(r.detail, EndDetail::None);
    }
}
