//! Story drift check, E.030-2018 arts. 31 and 32.
//!
//! The inelastic drift is the elastic drift of the analysis times a factor (the engineer's
//! `0.75 R` for regular structures or the larger value of irregular ones, given by the caller),
//! and it must not exceed the limit of the structural material (Table N° 11). This module only
//! evaluates those two rules; the elastic drifts are read from the model. Both articles are
//! reported as not yet checked line by line against the official text.

use serde::Serialize;

use crate::spectrum::Article;

pub const ARTICLES: [Article; 2] = [
    Article {
        code: "E030_2018.31",
        description: "Desplazamientos laterales: deriva inelástica = factor (0.75 R regular, mayor en irregular) × deriva elástica",
        verified: false,
        reference: "E.030-2018, art. 31 (por contrastar con el texto oficial)",
    },
    Article {
        code: "E030_2018.32",
        description: "Desplazamientos laterales relativos admisibles por material (Tabla N° 11; concreto armado 0.007)",
        verified: false,
        reference: "E.030-2018, art. 32, Tabla N° 11 (por contrastar con el texto oficial)",
    },
];

/// Drift limit (Δ/h) of each material of Table N° 11.
pub const MATERIALS: [(&str, f64); 5] = [
    ("concreto_armado", 0.007),
    ("acero", 0.010),
    ("albanileria", 0.005),
    ("madera", 0.010),
    ("concreto_armado_muros_ductilidad_limitada", 0.005),
];

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DriftCheck {
    /// Elastic drift of the analysis (Δ/h).
    pub elastic: f64,
    /// Factor applied to the elastic drift (given by the caller).
    pub factor: f64,
    /// `factor · elastic`.
    pub inelastic: f64,
    /// Limit of the material.
    pub limit: f64,
    pub material: String,
    /// `inelastic / limit`.
    pub ratio: f64,
    /// `inelastic ≤ limit`.
    pub ok: bool,
    pub articles: Vec<Article>,
}

/// Limit of a material of Table N° 11, or `None` when the name is unknown.
pub fn limit_of(material: &str) -> Option<f64> {
    MATERIALS
        .iter()
        .find(|(m, _)| *m == material)
        .map(|(_, l)| *l)
}

/// Drift check of one story and direction (E.030-2018 arts. 31 and 32). `elastic_drift` is the
/// elastic Δ/h of the model (zero is accepted), `factor` the inelastic amplification.
pub fn drift_check(elastic_drift: f64, factor: f64, material: &str) -> Result<DriftCheck, String> {
    if !(elastic_drift.is_finite() && elastic_drift >= 0.0) {
        return Err("la deriva elástica debe ser un número no negativo".into());
    }
    if !(factor.is_finite() && factor > 0.0) {
        return Err("el factor de la deriva inelástica debe ser positivo".into());
    }
    let limit = limit_of(material).ok_or_else(|| {
        let known: Vec<&str> = MATERIALS.iter().map(|(m, _)| *m).collect();
        format!("material desconocido {material:?}: usa uno de {known:?}")
    })?;
    let inelastic = factor * elastic_drift;
    Ok(DriftCheck {
        elastic: elastic_drift,
        factor,
        inelastic,
        limit,
        material: material.to_string(),
        ratio: inelastic / limit,
        ok: inelastic <= limit,
        articles: ARTICLES.to_vec(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // Worked example: R = 8, irregular, factor 0.85·R = 6.8; concreto armado limit 0.007.
    #[test]
    fn elastic_drift_below_the_limit_over_the_factor_passes() {
        let c = drift_check(0.00100, 6.8, "concreto_armado").unwrap();
        assert!((c.inelastic - 0.0068).abs() < 1e-12, "{}", c.inelastic);
        assert_eq!(c.limit, 0.007);
        assert!((c.ratio - 0.971_428_57).abs() < 1e-7, "{}", c.ratio);
        assert!(c.ok);
    }

    #[test]
    fn elastic_drift_above_the_limit_over_the_factor_fails() {
        // 0.00103 · 6.8 = 0.007004 > 0.007
        let c = drift_check(0.00103, 6.8, "concreto_armado").unwrap();
        assert!((c.inelastic - 0.007004).abs() < 1e-12);
        assert!(c.ratio > 1.0 && !c.ok);
    }

    #[test]
    fn a_drift_at_the_limit_is_accepted() {
        let c = drift_check(0.0035, 2.0, "concreto_armado").unwrap();
        assert!((c.ratio - 1.0).abs() < 1e-9 && c.ok);
    }

    #[test]
    fn each_material_has_its_own_limit() {
        assert_eq!(drift_check(0.001, 1.0, "acero").unwrap().limit, 0.010);
        assert_eq!(drift_check(0.001, 1.0, "albanileria").unwrap().limit, 0.005);
        assert_eq!(
            drift_check(0.001, 1.0, "concreto_armado_muros_ductilidad_limitada")
                .unwrap()
                .limit,
            0.005
        );
        // the same inelastic drift (0.0064) passes for steel and fails for masonry
        assert!(drift_check(0.0008, 8.0, "acero").unwrap().ok);
        assert!(!drift_check(0.0008, 8.0, "albanileria").unwrap().ok);
    }

    #[test]
    fn zero_drift_is_fine_and_invalid_input_is_refused() {
        let c = drift_check(0.0, 6.8, "concreto_armado").unwrap();
        assert!(c.ok && c.ratio == 0.0);
        assert!(drift_check(-0.001, 6.8, "concreto_armado").is_err());
        assert!(drift_check(f64::NAN, 6.8, "concreto_armado").is_err());
        assert!(drift_check(0.001, 0.0, "concreto_armado").is_err());
        assert!(drift_check(0.001, f64::INFINITY, "concreto_armado").is_err());
        assert!(drift_check(0.001, 6.8, "adobe").is_err());
    }

    #[test]
    fn articles_are_reported_as_unverified_with_their_reference() {
        let c = drift_check(0.001, 6.8, "concreto_armado").unwrap();
        assert_eq!(c.articles, ARTICLES.to_vec());
        assert!(
            c.articles
                .iter()
                .all(|a| !a.verified && a.reference.contains("por contrastar"))
        );
        assert_eq!(ARTICLES[0].code, "E030_2018.31");
        assert_eq!(ARTICLES[1].code, "E030_2018.32");
    }
}
