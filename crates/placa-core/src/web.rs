//! Minimum distributed reinforcement of wall webs, E.060 11.10.7 / 21.9.4 and 11.10.10.
//!
//! Both ratios are checked on the web, horizontal (shear) and vertical, with a limit on the bar
//! spacing. Nothing here is verified line by line against the official text yet; the articles are
//! registered with `verified: false`.
//!
//! * Vu above 0.27·√f'c·Acw (the E.060 coefficient 0.27 is for f'c in kg/cm² and Acw in cm², result
//!   in kgf; in MPa and mm² the same limit has the coefficient 0.27·√0.0980665 ≈ 0.0845): ρh and ρv
//!   are at least 0.0025 (E.060 11.10.7 / 21.9.4).
//! * Otherwise ρh is at least 0.0020 and ρv at least 0.0015 (E.060 11.10.10).
//! * Spacing of either direction at most min(3·t, 40 cm).

use serde::{Deserialize, Serialize};

use crate::criterio::{self, Advertencia, Criterio};
use crate::section::Material;

/// kg/cm² to MPa.
pub const MPA_PER_KGCM2: f64 = 0.0980665;

/// Minimum ratios when the shear is above the threshold (both directions).
pub const RHO_ABOVE: f64 = 0.0025;
/// Minimum horizontal ratio at or below the threshold.
pub const RHO_H_BELOW: f64 = 0.0020;
/// Minimum vertical ratio at or below the threshold.
pub const RHO_V_BELOW: f64 = 0.0015;

/// Largest spacing of the distributed bars of a web of `thickness` cm: min(3·t, 40 cm).
pub fn spacing_max(thickness: f64) -> f64 {
    (3.0 * thickness).min(40.0)
}

/// Shear threshold 0.27·√f'c·Acw in tonf, for f'c in kg/cm² and Acw in cm². The 0.27 belongs to
/// the kg/cm² form of the expression; applying it to MPa and mm² overstates the threshold ~3.2x.
pub fn shear_threshold(fc: f64, acw: f64) -> f64 {
    // The coefficient 0.27 belongs to kg/cm² and cm²: the result is kgf, converted to tonf.
    0.27 * fc.sqrt() * acw / 1000.0
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct WebRequirement {
    /// Factored shear Vu (tonf) and the threshold 0.27·√f'c·Acw (tonf).
    pub vu: f64,
    pub vu_threshold: f64,
    pub above_threshold: bool,
    pub rho_h_min: f64,
    pub rho_v_min: f64,
    /// Largest bar spacing (cm).
    pub spacing_max: f64,
}

/// Minimum ratios and spacing for a web of thickness `thickness` (cm) and shear area `acw` (cm²).
pub fn web_requirement(vu: f64, acw: f64, thickness: f64, mat: &Material) -> WebRequirement {
    let vu_threshold = shear_threshold(mat.fc, acw);
    let above_threshold = vu > vu_threshold;
    let (rho_h_min, rho_v_min) = if above_threshold {
        (RHO_ABOVE, RHO_ABOVE)
    } else {
        (RHO_H_BELOW, RHO_V_BELOW)
    };
    WebRequirement {
        vu,
        vu_threshold,
        above_threshold,
        rho_h_min,
        rho_v_min,
        spacing_max: spacing_max(thickness),
    }
}

/// One direction of distributed bars: area of one bar (cm²), spacing (cm) and number of curtains.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct DistributedSteel {
    pub bar_area: f64,
    pub spacing: f64,
    pub layers: u32,
}

impl DistributedSteel {
    /// Steel ratio over a web of `thickness` cm.
    pub fn ratio(&self, thickness: f64) -> f64 {
        self.layers as f64 * self.bar_area / (thickness * self.spacing)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct WebInput {
    /// Factored shear Vu (tonf), after any amplification.
    pub vu: f64,
    /// Shear area Acw (cm²).
    pub acw: f64,
    /// Thickness of the web (cm).
    pub thickness: f64,
    pub material: Material,
    #[serde(default)]
    pub horizontal: Option<DistributedSteel>,
    #[serde(default)]
    pub vertical: Option<DistributedSteel>,
}

/// Outcome for one direction.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct DirectionCheck {
    pub rho_required: f64,
    pub rho_provided: f64,
    pub spacing: f64,
    pub spacing_max: f64,
    pub ok: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct WebCheck {
    pub requirement: WebRequirement,
    /// `None` when that direction's steel was not given.
    pub horizontal: Option<DirectionCheck>,
    pub vertical: Option<DirectionCheck>,
    /// Every given direction meets the ratio and the spacing limit.
    pub ok: bool,
}

const TOL: f64 = 1e-9;

fn direction(
    steel: &DistributedSteel,
    thickness: f64,
    rho_required: f64,
    spacing_max: f64,
) -> DirectionCheck {
    let rho_provided = steel.ratio(thickness);
    DirectionCheck {
        rho_required,
        rho_provided,
        spacing: steel.spacing,
        spacing_max,
        ok: rho_provided >= rho_required - TOL && steel.spacing <= spacing_max + TOL,
    }
}

/// Checks the distributed steel of a web against the minimum ratios and the spacing limit
/// (E.060 rules, as the engine always did).
pub fn check_web(i: &WebInput) -> Result<WebCheck, String> {
    check_web_with(i, Criterio::E060).map(|(check, _)| check)
}

/// Web check under the chosen profile. Under `Criterio::Ingeniero` the vertical ratio must reach
/// 0.0025 whatever the shear (CRIT-02-§2) and the horizontal steel has no minimum of its own
/// (CRIT-03-§1.no-verifica): the E.060 minimum ratio and spacing are then reported as warnings
/// naming the article instead of failing the check, and `requirement` keeps the E.060 values as
/// a reference except for the vertical ratio.
pub fn check_web_with(
    i: &WebInput,
    criterio: Criterio,
) -> Result<(WebCheck, Vec<Advertencia>), String> {
    let finite_positive = |v: f64| v.is_finite() && v > 0.0;
    if !(finite_positive(i.acw) && finite_positive(i.thickness) && i.vu.is_finite() && i.vu >= 0.0)
    {
        return Err("Vu, Acw y espesor deben ser finitos y positivos".into());
    }
    for s in i.horizontal.iter().chain(i.vertical.iter()) {
        if !(finite_positive(s.bar_area) && finite_positive(s.spacing) && s.layers > 0) {
            return Err("área, espaciamiento y capas de las barras deben ser positivos".into());
        }
    }
    let mut requirement = web_requirement(i.vu, i.acw, i.thickness, &i.material);
    if !criterio.is_ingeniero() {
        let horizontal = i.horizontal.map(|s| {
            direction(&s, i.thickness, requirement.rho_h_min, requirement.spacing_max)
        });
        let vertical = i.vertical.map(|s| {
            direction(&s, i.thickness, requirement.rho_v_min, requirement.spacing_max)
        });
        let ok = horizontal.iter().chain(vertical.iter()).all(|d| d.ok);
        return Ok((
            WebCheck {
                requirement,
                horizontal,
                vertical,
                ok,
            },
            Vec::new(),
        ));
    }
    // The engineer's rules: ρv ≥ 0.0025 always; no horizontal minimum, no spacing limit.
    let e060 = requirement;
    requirement.rho_v_min = criterio::RHO_V_ALMA;
    let mut warns = Vec::new();
    let mut reference = |d: DirectionCheck, name: &str, horizontal: bool| -> DirectionCheck {
        if horizontal && d.rho_provided + TOL < e060.rho_h_min {
            warns.push(Advertencia::e060(
                "CRIT-03-§1.no-verifica",
                if e060.above_threshold {
                    "E060_2009.11.10.7"
                } else {
                    "E060_2009.11.10.10"
                },
                format!(
                    "{name}: ρh = {:.5} queda bajo el mínimo de E.060 ({:.4}); el criterio no pide cuantía horizontal mínima.",
                    d.rho_provided, e060.rho_h_min
                ),
            ));
        }
        if d.spacing > e060.spacing_max + TOL {
            warns.push(Advertencia::e060(
                "CRIT-03-§1.no-verifica",
                "E060_2009.11.10.7",
                format!(
                    "{name}: s = {} cm supera el espaciamiento máximo de E.060 ({:.1} cm); el criterio no lo acota.",
                    d.spacing, e060.spacing_max
                ),
            ));
        }
        d
    };
    let horizontal = i.horizontal.map(|s| {
        let mut d = direction(&s, i.thickness, 0.0, e060.spacing_max);
        d.ok = true;
        reference(d, "acero horizontal", true)
    });
    let vertical = i.vertical.map(|s| {
        let mut d = direction(&s, i.thickness, criterio::RHO_V_ALMA, e060.spacing_max);
        d.ok = d.rho_provided >= criterio::RHO_V_ALMA - TOL;
        reference(d, "acero vertical", false)
    });
    let ok = horizontal.iter().chain(vertical.iter()).all(|d| d.ok);
    Ok((
        WebCheck {
            requirement,
            horizontal,
            vertical,
            ok,
        },
        warns,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAT: Material = Material {
        fc: 210.0,
        fy: 4200.0,
    };

    fn steel(bar_area: f64, spacing: f64) -> DistributedSteel {
        DistributedSteel {
            bar_area,
            spacing,
            layers: 2,
        }
    }

    #[test]
    fn threshold_is_027_sqrt_fc_kgcm2_times_acw() {
        // E.060 11.10.7 / 21.9.4, hand check in the code's own units: 0.27·√f'c·Acw with f'c in
        // kg/cm² and Acw in cm² gives kgf. f'c 210, Acw = 35 x 200 = 7000 cm²:
        // 0.27 · 14.4914 · 7000 = 27 388 kgf = 27.39 tonf (tolerance 0.05 tonf).
        let t = shear_threshold(210.0, 35.0 * 200.0);
        assert!((t - 27.39).abs() < 0.05, "{t}");
    }

    #[test]
    fn threshold_in_si_uses_the_equivalent_coefficient_0_0845() {
        // 0.27 (kg/cm² units) is 0.27·√0.0980665 = 0.08455 in MPa and mm². f'c 210 kg/cm² =
        // 20.594 MPa, Acw = 700000 mm²: 0.08455 · 4.5381 · 700000 = 268.6 kN = 27.39 tonf.
        let fc_mpa = 210.0 * MPA_PER_KGCM2;
        let n = 0.27 * MPA_PER_KGCM2.sqrt() * fc_mpa.sqrt() * 700_000.0;
        assert!((n / 9806.65 - 27.39).abs() < 0.05, "{}", n / 9806.65);
        assert!((shear_threshold(210.0, 7000.0) - n / 9806.65).abs() < 1e-9);
    }

    #[test]
    fn above_the_threshold_both_ratios_are_0_0025() {
        // E.060 11.10.7 / 21.9.4
        let r = web_requirement(90.0, 7000.0, 35.0, &MAT);
        assert!(r.above_threshold);
        assert_eq!((r.rho_h_min, r.rho_v_min), (0.0025, 0.0025));
    }

    #[test]
    fn at_or_below_the_threshold_the_lower_ratios_apply() {
        // E.060 11.10.10: rho_h 0.0020, rho_v 0.0015
        let r = web_requirement(20.0, 7000.0, 35.0, &MAT);
        assert!(!r.above_threshold);
        assert_eq!((r.rho_h_min, r.rho_v_min), (0.0020, 0.0015));
        let at = web_requirement(r.vu_threshold, 7000.0, 35.0, &MAT);
        assert!(!at.above_threshold, "the threshold itself is not 'above'");
    }

    #[test]
    fn spacing_is_the_smaller_of_three_thicknesses_and_40_cm() {
        assert_eq!(spacing_max(35.0), 40.0);
        assert_eq!(spacing_max(12.0), 36.0);
        assert_eq!(web_requirement(0.0, 7000.0, 35.0, &MAT).spacing_max, 40.0);
    }

    #[test]
    fn p4_web_3_8_at_20_in_35_cm_is_below_0_0025() {
        // 2 x 0.71 / (35 x 20) = 0.00203: fine under the low threshold, short above it.
        let web = Some(steel(0.71, 20.0));
        let input = |vu| WebInput {
            vu,
            acw: 7000.0,
            thickness: 35.0,
            material: MAT,
            horizontal: web,
            vertical: web,
        };
        let low = check_web(&input(20.0)).unwrap();
        assert!(low.ok);
        assert!(!check_web(&input(50.0)).unwrap().ok, "Vu 50 t > 27.39 t needs 0.0025");
        let v = low.vertical.unwrap();
        assert!(
            (v.rho_provided - 0.0020286).abs() < 1e-6,
            "{}",
            v.rho_provided
        );
        let high = check_web(&input(120.0)).unwrap();
        assert!(!high.ok && !high.vertical.unwrap().ok && !high.horizontal.unwrap().ok);
    }

    #[test]
    fn vertical_and_horizontal_are_judged_apart() {
        // 3/8" @ 15 in 35 cm: 2 x 0.71 / 525 = 0.002705 passes 0.0025; 1/2" @ 25: 0.002949 passes too.
        let i = WebInput {
            vu: 120.0,
            acw: 7000.0,
            thickness: 35.0,
            material: MAT,
            horizontal: Some(steel(0.71, 15.0)),
            vertical: Some(steel(0.71, 20.0)),
        };
        let c = check_web(&i).unwrap();
        assert!(c.horizontal.unwrap().ok && !c.vertical.unwrap().ok && !c.ok);
    }

    #[test]
    fn spacing_above_the_limit_fails_even_with_enough_steel() {
        // 1" bars @ 45 cm in a 35 cm web: ratio 0.0065 but spacing 45 > 40.
        let c = check_web(&WebInput {
            vu: 10.0,
            acw: 7000.0,
            thickness: 35.0,
            material: MAT,
            horizontal: None,
            vertical: Some(steel(5.10, 45.0)),
        })
        .unwrap();
        assert!(!c.ok && c.vertical.unwrap().rho_provided > 0.006);
        assert!(c.horizontal.is_none());
    }

    #[test]
    fn invalid_input_is_refused() {
        let bad = WebInput {
            vu: 1.0,
            acw: 0.0,
            thickness: 35.0,
            material: MAT,
            horizontal: None,
            vertical: None,
        };
        assert!(check_web(&bad).is_err());
        let zero = WebInput {
            acw: 7000.0,
            vertical: Some(steel(0.71, 0.0)),
            ..bad
        };
        assert!(check_web(&zero).is_err());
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

    fn input(vu: f64, horizontal: (f64, f64), vertical: (f64, f64)) -> WebInput {
        let steel = |(bar_area, spacing): (f64, f64)| DistributedSteel {
            bar_area,
            spacing,
            layers: 2,
        };
        WebInput {
            vu,
            acw: 30.0 * 150.0,
            thickness: 30.0,
            material: MAT,
            horizontal: Some(steel(horizontal)),
            vertical: Some(steel(vertical)),
        }
    }

    #[test]
    fn crit_02_s2_the_vertical_ratio_must_reach_0_0025_even_at_low_shear() {
        // P4A web: 3/8" (0.71) two curtains at 17.5 cm over 30 cm: ρv = 0.00270 passes;
        // at 25 cm ρv = 0.00189 < 0.0025 fails, although E.060 only asks 0.0015 at low shear.
        let (ok, _) = check_web_with(&input(5.0, (0.71, 17.5), (0.71, 17.5)), Criterio::Ingeniero).unwrap();
        let v = ok.vertical.unwrap();
        assert!((v.rho_provided - 0.0027048).abs() < 1e-6 && v.rho_required == 0.0025 && v.ok);
        let (bad, _) = check_web_with(&input(5.0, (0.71, 17.5), (0.71, 25.0)), Criterio::Ingeniero).unwrap();
        assert!(!bad.vertical.unwrap().ok && !bad.ok);
        let (e060, _) = check_web_with(&input(5.0, (0.71, 17.5), (0.71, 25.0)), Criterio::E060).unwrap();
        assert!(e060.vertical.unwrap().ok, "E.060 at low shear only asks 0.0015");
    }

    #[test]
    fn crit_03_s1_no_verifica_horizontal_minimum_becomes_an_e060_warning() {
        // Low shear (5 tonf), one 3/8" curtain pair at 25 cm: ρh = 0.00189 < 0.0020 (E.060 11.10.10).
        let (c, warns) = check_web_with(&input(5.0, (0.71, 25.0), (0.71, 17.5)), Criterio::Ingeniero).unwrap();
        assert!(c.horizontal.unwrap().ok && c.ok, "the criterion does not fail it");
        let w = warns.iter().find(|w| w.articulo == Some("E060_2009.11.10.10")).expect("warning");
        assert_eq!((w.criterio, w.tipo), ("CRIT-03-§1.no-verifica", TipoAdvertencia::E060));
        // Under E.060 the same steel fails.
        let (e060, none) = check_web_with(&input(5.0, (0.71, 25.0), (0.71, 17.5)), Criterio::E060).unwrap();
        assert!(!e060.horizontal.unwrap().ok && none.is_empty());
    }

    #[test]
    fn spacing_above_the_e060_limit_is_reported_not_failed() {
        // 35 cm bars on a 30 cm web exceed min(3·30, 40) = 40? no: 35 < 40; use 45 cm.
        let (c, warns) = check_web_with(&input(5.0, (5.1, 45.0), (5.1, 45.0)), Criterio::Ingeniero).unwrap();
        assert!(c.ok);
        assert!(warns.iter().filter(|w| w.mensaje.contains("espaciamiento máximo")).count() == 2);
    }

    #[test]
    fn the_e060_profile_matches_the_legacy_check() {
        let i = input(40.0, (0.71, 20.0), (0.71, 20.0));
        assert_eq!(check_web_with(&i, Criterio::E060).unwrap().0, check_web(&i).unwrap());
    }
}
