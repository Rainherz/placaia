//! Minimum dynamic base shear, E.030-2018 art. 29.4.
//!
//! The base shear of the modal spectral analysis must be at least 80 % of the static one for
//! regular structures and 90 % for irregular ones. When it is lower, every result except the
//! displacements is scaled by `required · Vs / Vd`. The shears are the engineer's input (taken
//! from the model); this module only evaluates the code rule. The article is reported as not
//! yet checked line by line against the official text.

use serde::Serialize;

use crate::spectrum::Article;

pub const ARTICLES: [Article; 1] = [Article {
    code: "E030_2018.29.4",
    description: "Fuerza cortante mínima en la base: V dinámico ≥ 80 % (regular) o 90 % (irregular) del V estático; factor de escala",
    verified: false,
    reference: "E.030-2018, art. 29.4 (por contrastar con el texto oficial)",
}];

/// Required dynamic / static ratio of regular structures.
pub const REQUIRED_RATIO_REGULAR: f64 = 0.80;
/// Required dynamic / static ratio of irregular structures.
pub const REQUIRED_RATIO_IRREGULAR: f64 = 0.90;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DynamicShearCheck {
    /// Vd / Vs.
    pub ratio: f64,
    /// 0.80 (regular) or 0.90 (irregular).
    pub required_ratio: f64,
    /// Vd / Vs ≥ required ratio.
    pub ok: bool,
    /// Factor applied to all dynamic results except displacements: max(1, required · Vs / Vd).
    pub scale_factor: f64,
    pub articles: Vec<Article>,
}

/// Minimum dynamic base shear check (E.030-2018 art. 29.4). `v_static` and `v_dynamic` are
/// base shears in the same unit and direction.
pub fn dynamic_shear_check(
    v_static: f64,
    v_dynamic: f64,
    regular: bool,
) -> Result<DynamicShearCheck, String> {
    if !(v_static.is_finite() && v_static > 0.0 && v_dynamic.is_finite() && v_dynamic > 0.0) {
        return Err("los cortantes estático y dinámico deben ser positivos".into());
    }
    let required_ratio = if regular {
        REQUIRED_RATIO_REGULAR
    } else {
        REQUIRED_RATIO_IRREGULAR
    };
    let ratio = v_dynamic / v_static;
    Ok(DynamicShearCheck {
        ratio,
        required_ratio,
        ok: ratio >= required_ratio,
        scale_factor: (required_ratio * v_static / v_dynamic).max(1.0),
        articles: ARTICLES.to_vec(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // Worked example: static shear Vs = 2287 kN (irregular: 90 % required, 2058.3 kN).
    #[test]
    fn irregular_structure_above_ninety_percent_needs_no_scaling() {
        let c = dynamic_shear_check(2287.0, 2197.0, false).unwrap();
        assert!((c.ratio - 0.9606).abs() < 1e-4, "{}", c.ratio);
        assert_eq!(c.required_ratio, 0.90);
        assert!(c.ok);
        assert_eq!(c.scale_factor, 1.0);
    }

    #[test]
    fn regular_structure_below_eighty_percent_is_scaled_up() {
        // required Vd = 0.8·2287 = 1829.6 kN; scale = 1829.6 / 1500.
        let c = dynamic_shear_check(2287.0, 1500.0, true).unwrap();
        assert!((c.ratio - 0.6559).abs() < 1e-4, "{}", c.ratio);
        assert_eq!(c.required_ratio, 0.80);
        assert!(!c.ok);
        assert!((c.scale_factor - 1.2197).abs() < 1e-4, "{}", c.scale_factor);
        assert!((c.scale_factor * 1500.0 - 1829.6).abs() < 1e-9);
    }

    #[test]
    fn same_shear_passes_as_regular_but_fails_as_irregular() {
        let (vs, vd) = (2000.0, 1700.0); // ratio 0.85
        assert!(dynamic_shear_check(vs, vd, true).unwrap().ok);
        let irregular = dynamic_shear_check(vs, vd, false).unwrap();
        assert!(!irregular.ok);
        assert!((irregular.scale_factor - 1800.0 / 1700.0).abs() < 1e-12);
    }

    #[test]
    fn exactly_the_required_ratio_is_accepted_without_scaling() {
        let c = dynamic_shear_check(1000.0, 800.0, true).unwrap();
        assert!(c.ok && c.scale_factor == 1.0);
    }

    #[test]
    fn invalid_shears_are_refused() {
        assert!(dynamic_shear_check(0.0, 100.0, true).is_err());
        assert!(dynamic_shear_check(-5.0, 100.0, true).is_err());
        assert!(dynamic_shear_check(100.0, 0.0, true).is_err());
        assert!(dynamic_shear_check(f64::NAN, 100.0, false).is_err());
        assert!(dynamic_shear_check(100.0, f64::INFINITY, false).is_err());
    }

    #[test]
    fn article_is_reported_as_unverified_with_its_reference() {
        let c = dynamic_shear_check(2287.0, 2197.0, false).unwrap();
        assert_eq!(c.articles, ARTICLES.to_vec());
        assert!(c.articles.iter().all(|a| !a.verified));
        assert!(ARTICLES[0].reference.contains("por contrastar"));
        assert_eq!(ARTICLES[0].code, "E030_2018.29.4");
    }
}
