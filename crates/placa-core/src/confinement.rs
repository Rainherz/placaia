//! Transverse reinforcement of boundary elements (E.060 21.9.7.6 / 21.6.4), per office template.
//! Ends where no special boundary element is needed follow the ordinary-ties rule of E.060 21.9.7.6.

use serde::{Deserialize, Serialize};

use crate::criterio::{self, Advertencia, Criterio};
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
    /// Rules the result was computed with.
    pub criterio: Criterio,
    /// Largest centre-to-centre spacing between restrained bars along the wall (cm): `hx_max`
    /// under E.060, additionally capped at 15 cm clear (15 + db) under the engineer's criterion.
    pub hx_limit: f64,
}

/// Tie design with the rules the engine had before the engineer's criterion existed.
pub fn design_confinement(i: &ConfinementInput) -> ConfinementResult {
    design_confinement_with(i, Criterio::E060).0
}

/// Tie design under the chosen profile. Under `Criterio::Ingeniero`: so = 10 + (35 − hx)/3 without
/// the 10 to 15 cm clamp, s_max = min(6·db, b/3, so) rounded down to the standard spacing list
/// (CRIT-03-§2), and the restrained-bar spacing is limited to 15 cm clear (CRIT-02-§4.15cm).
pub fn design_confinement_with(
    i: &ConfinementInput,
    criterio: Criterio,
) -> (ConfinementResult, Vec<Advertencia>) {
    let (fc, fy) = (i.material.fc, i.material.fy);
    let ingeniero = criterio.is_ingeniero();
    let mut warns = Vec::new();
    let b_min = i.b.min(i.h);
    let hx_max = if ingeniero {
        criterio::hx_max(b_min)
    } else {
        (2.0 * b_min / 3.0).min(35.0)
    };
    // so/s_max use the spacing the crossties leave (never above hx_max): a core probed with its full
    // length as hx would otherwise give a negative so (10 + (35 − hx)/3 < 0). hx_ok still reports i.hx.
    let hx_eff = if ingeniero { i.hx.min(hx_max) } else { i.hx };
    let so = if ingeniero { criterio::so(hx_eff) } else { so(i.hx) };
    let s_max = if ingeniero {
        criterio::s_max(i.db_long, b_min, hx_eff)
    } else {
        (6.0 * i.db_long).min(b_min / 3.0).min(so)
    };
    let s = if ingeniero {
        criterio::round_spacing_down(s_max).unwrap_or_else(|| {
            warns.push(Advertencia::pendiente(
                "CRIT-00-§7.redondeo",
                format!(
                    "s_max = {s_max:.2} cm es menor que 7.5 cm: la lista del criterio no lo cubre; se usó el múltiplo de 2.5 cm inferior."
                ),
            ));
            (s_max / 2.5).floor() * 2.5
        })
    } else {
        (s_max / 2.5).floor() * 2.5
    };
    if ingeniero && s > 15.0 + 1e-9 {
        warns.push(Advertencia::e060(
            "CRIT-03-§2.so-smax",
            "E060_2009.21.6.4",
            format!(
                "s = {s} cm supera los 15 cm que E.060 admite para so: el criterio no acota so a 10–15 cm."
            ),
        ));
    }
    let (bc, hc) = (i.b - 2.0 * i.cover_to_tie, i.h - 2.0 * i.cover_to_tie);
    let ag_ach = (i.b * i.h) / (bc * hc);
    let ash = |dim: f64| {
        if ingeniero {
            criterio::av_min(ag_ach, s, dim, fc, fy)
        } else {
            (
                0.3 * (ag_ach - 1.0) * fc / fy * s * dim,
                0.09 * s * dim * fc / fy,
            )
        }
    };
    let (across_b, across_h) = (ash(bc), ash(hc));
    let legs = |a: (f64, f64)| ((a.0.max(a.1) / i.tie_area) - 1e-9).ceil().max(2.0) as u32;
    let result = ConfinementResult {
        hx_max,
        hx_ok: i.hx <= hx_max,
        so,
        s_max,
        s,
        ash_across_b: across_b,
        ash_across_h: across_h,
        legs_across_b: legs(across_b),
        legs_across_h: legs(across_h),
        criterio,
        hx_limit: if ingeniero {
            criterio::separacion_restringida_max(hx_max, i.db_long)
        } else {
            hx_max
        },
    };
    (result, warns)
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

#[cfg(test)]
mod criterio_tests {
    use super::*;
    use crate::criterio::TipoAdvertencia;

    const MAT: Material = Material {
        fc: 350.0,
        fy: 4200.0,
    };

    /// Core of the predimensioning sheet: 30 cm wall, 5/8" bars, hx = 11 cm, 3/8" ties (0.71 cm²).
    fn core(b: f64, h: f64) -> ConfinementInput {
        ConfinementInput {
            b,
            h,
            cover_to_tie: 2.0,
            db_long: 1.5875,
            hx: 11.0,
            tie_area: 0.71,
            material: MAT,
        }
    }

    #[test]
    fn crit_03_s2_so_and_smax_reproduce_the_sheet_and_round_down_to_the_list() {
        // so = 18 (not clamped to 15), s_max = min(9.525, 30/3, 18) = 9.525 -> 7.5 from the list.
        let (r, warns) = design_confinement_with(&core(30.0, 40.0), Criterio::Ingeniero);
        assert!((r.so - 18.0).abs() < 1e-12);
        assert!((r.s_max - 9.525).abs() < 1e-9);
        assert_eq!(r.s, 7.5);
        assert!(warns.is_empty(), "{warns:?}");
        // E.060 as before: so clamped to 15, s on the 2.5 cm grid.
        let old = design_confinement(&core(30.0, 40.0));
        assert_eq!((old.so, old.s), (15.0, 7.5));
        assert_eq!(old.criterio, Criterio::E060);
    }

    #[test]
    fn crit_03_s2_hx_max_is_two_thirds_of_b_up_to_35_cm() {
        let (r, _) = design_confinement_with(&core(25.0, 75.0), Criterio::Ingeniero);
        assert!((r.hx_max - 25.0 * 2.0 / 3.0).abs() < 1e-12);
        let (wide, _) = design_confinement_with(&core(90.0, 120.0), Criterio::Ingeniero);
        assert_eq!(wide.hx_max, 35.0);
        assert!(r.hx_ok && !design_confinement_with(&ConfinementInput { hx: 20.0, ..core(25.0, 75.0) }, Criterio::Ingeniero).0.hx_ok);
    }

    #[test]
    fn crit_03_s2_tie_area_follows_the_sheet_expressions() {
        // 25 x 75 core: bc = 21, hc = 71. With s = 7.5 (list value below s_max = 8.33):
        // Av2 across hc = 0.09·7.5·71·350/4200 = 3.994 cm² -> 6 legs of 3/8".
        let (r, _) = design_confinement_with(&core(25.0, 75.0), Criterio::Ingeniero);
        assert_eq!(r.s, 7.5);
        assert!((r.ash_across_h.1 - 0.09 * 7.5 * 71.0 * 350.0 / 4200.0).abs() < 1e-9);
        let ratio = (25.0 * 75.0) / (21.0 * 71.0);
        assert!((r.ash_across_h.0 - 0.3 * (ratio - 1.0) * 350.0 / 4200.0 * 7.5 * 71.0).abs() < 1e-9);
        assert_eq!(r.legs_across_h, 6);
    }

    #[test]
    fn crit_02_s4_restrained_bars_are_limited_to_15_cm_clear_along_the_wall() {
        let (r, _) = design_confinement_with(&core(90.0, 120.0), Criterio::Ingeniero);
        assert_eq!(r.hx_max, 35.0);
        assert!((r.hx_limit - (15.0 + 1.5875)).abs() < 1e-9);
        // Under E.060 nothing tightens hx_max.
        assert_eq!(design_confinement(&core(90.0, 120.0)).hx_limit, 35.0);
    }

    #[test]
    fn small_bars_whose_smax_is_under_7_5_cm_raise_a_pending_warning() {
        // 3/8" core bars: 6·0.95 = 5.7 cm; the list has nothing below 7.5.
        let (r, warns) = design_confinement_with(&ConfinementInput { db_long: 0.95, ..core(30.0, 40.0) }, Criterio::Ingeniero);
        assert_eq!(r.s, 5.0);
        let w = warns.iter().find(|w| w.criterio == "CRIT-00-§7.redondeo").expect("warning");
        assert_eq!(w.tipo, TipoAdvertencia::Pendiente);
    }

    #[test]
    fn a_so_above_15_cm_that_the_engineer_does_not_cap_is_named_against_e060() {
        // Wide core and thick wall (b/3 = 20), 1" bars (6·2.54 = 15.2): s_max 15.2 -> 15 passes; with hx = 5,
        // 6·db = 22.8 and so = 20: s = 20 > 15.
        let input = ConfinementInput { hx: 5.0, db_long: 3.8, ..core(60.0, 90.0) };
        let (r, warns) = design_confinement_with(&input, Criterio::Ingeniero);
        assert_eq!(r.s, 20.0);
        let w = warns.iter().find(|w| w.tipo == TipoAdvertencia::E060).expect("E.060 warning");
        assert_eq!(w.articulo, Some("E060_2009.21.6.4"));
    }
}
