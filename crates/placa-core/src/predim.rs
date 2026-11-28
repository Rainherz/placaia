//! Preliminary sizing rules (predimensionamiento) for slabs, beams, walls and gravity columns,
//! plus the wall-density check per direction.
//!
//! Units: m, kN, MPa (the proposal contract `placaia-proposal/1` works in metres and kN). Every
//! function is pure and deterministic. The rules are rules of thumb that frame the E.060 / E.030
//! articles listed in [`ARTICLES`]; none of them has been checked line by line against the
//! official text, so every article is reported with `verified: false`. The results are only a
//! proposal: the engineer confirms or replaces them.
//!
//! Rounding: dimensions are rounded UP to a constructive step (slab 1 cm, beam / wall / column
//! 5 cm) so a rounded value never falls below the rule.

use serde::{Deserialize, Serialize};

use crate::spectrum::Article;

pub const ARTICLES: [Article; 6] = [
    Article {
        code: "E060_2009.9.6.3",
        description: "Espesor de losa maciza: ln/25 en una dirección, ln/30 a ln/33 en dos direcciones (criterio práctico)",
        verified: false,
        reference: "E.060-2009, art. 9.6 control de deflexiones (por contrastar con el texto oficial)",
    },
    Article {
        code: "E060_2009.9.6.2",
        description: "Peralte de viga h ≈ ln/10 (simple) a ln/12 (continua)",
        verified: false,
        reference: "E.060-2009, art. 9.6.2 (por contrastar con el texto oficial)",
    },
    Article {
        code: "E060_2009.21.5.1",
        description: "Ancho de viga sismorresistente b ≥ 0.25 m y b/h ≥ 0.3",
        verified: false,
        reference: "E.060-2009, art. 21.5.1 (por contrastar con el texto oficial)",
    },
    Article {
        code: "E060_2009.21.9.3",
        description: "Espesor mínimo de muros estructurales: ≥ 0.15 m y ≥ hn/25",
        verified: false,
        reference: "E.060-2009, art. 21.9.3 (por contrastar con el texto oficial)",
    },
    Article {
        code: "E030_2018.16",
        description: "Sistema estructural de muros: densidad de muros Σ(t·L)/A por dirección (criterio de predimensionamiento)",
        verified: false,
        reference: "E.030-2018, art. 16 (por contrastar con el texto oficial)",
    },
    Article {
        code: "E060_2009.10.3.6",
        description: "Columna de gravedad: Ag ≥ P/(0.45·f'c), lado mínimo 0.25 m (criterio práctico)",
        verified: false,
        reference: "E.060-2009, art. 10.3.6 y 21.6.1 (por contrastar con el texto oficial)",
    },
];

fn article(code: &str) -> Article {
    ARTICLES
        .iter()
        .find(|a| a.code == code)
        .cloned()
        .expect("article registered in ARTICLES")
}

/// Rounds `x` up to a multiple of `step`, tolerant of binary floating-point noise.
fn ceil_to(x: f64, step: f64) -> f64 {
    let n = (x / step - 1e-9).ceil();
    (n * step * 1e9).round() / 1e9
}

fn positive(what: &str, v: f64) -> Result<(), String> {
    if v.is_finite() && v > 0.0 {
        Ok(())
    } else {
        Err(format!("{what} debe ser un número positivo"))
    }
}

// ---------------------------------------------------------------- slab

/// Support condition of the governing slab panel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SlabSupport {
    /// One-way slab: t = ln/25.
    OneWay,
    /// Two-way slab with a discontinuous edge: t = ln/30.
    TwoWayEdge,
    /// Two-way slab continuous over all its edges: t = ln/33.
    TwoWayContinuous,
}

fn default_slab_min_t() -> f64 {
    0.12
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SlabInput {
    /// Longest clear span of the governing panel (m).
    pub ln_m: f64,
    pub support: SlabSupport,
    /// Practical minimum thickness (m); an assumption, E.060 gives none for solid slabs.
    #[serde(default = "default_slab_min_t")]
    pub min_t_m: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SlabResult {
    pub divisor: f64,
    /// Thickness before rounding and before the practical minimum (m).
    pub t_raw_m: f64,
    /// Adopted thickness (m), rounded up to 1 cm.
    pub t_m: f64,
    pub articles: Vec<Article>,
}

pub fn predim_slab(i: &SlabInput) -> Result<SlabResult, String> {
    positive("la luz libre ln", i.ln_m)?;
    if !(i.min_t_m.is_finite() && i.min_t_m >= 0.0) {
        return Err("el espesor mínimo debe ser un número no negativo".into());
    }
    let divisor = match i.support {
        SlabSupport::OneWay => 25.0,
        SlabSupport::TwoWayEdge => 30.0,
        SlabSupport::TwoWayContinuous => 33.0,
    };
    let t_raw_m = i.ln_m / divisor;
    Ok(SlabResult {
        divisor,
        t_raw_m,
        t_m: ceil_to(t_raw_m.max(i.min_t_m), 0.01),
        articles: vec![article("E060_2009.9.6.3")],
    })
}

// ---------------------------------------------------------------- beam

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BeamSupport {
    /// h = ln/10.
    Simple,
    /// h = ln/12.
    Continuous,
}

fn default_beam_min_b() -> f64 {
    0.25
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct BeamInput {
    /// Longest clear span (m).
    pub ln_m: f64,
    pub support: BeamSupport,
    /// Minimum width (m), E.060 art. 21.5.1.
    #[serde(default = "default_beam_min_b")]
    pub min_b_m: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BeamResult {
    pub divisor: f64,
    pub h_raw_m: f64,
    /// Adopted depth (m), rounded up to 5 cm.
    pub h_m: f64,
    /// Adopted width (m), rounded up to 5 cm.
    pub b_m: f64,
    pub b_over_h: f64,
    pub articles: Vec<Article>,
}

pub fn predim_beam(i: &BeamInput) -> Result<BeamResult, String> {
    positive("la luz libre ln", i.ln_m)?;
    positive("el ancho mínimo", i.min_b_m)?;
    let divisor = match i.support {
        BeamSupport::Simple => 10.0,
        BeamSupport::Continuous => 12.0,
    };
    let h_raw_m = i.ln_m / divisor;
    let h_m = ceil_to(h_raw_m, 0.05);
    // b = h/2 (b/h = 0.5 >= 0.3 of art. 21.5.1), never below the minimum width.
    let b_m = ceil_to(i.min_b_m.max(h_m / 2.0), 0.05);
    Ok(BeamResult {
        divisor,
        h_raw_m,
        h_m,
        b_m,
        b_over_h: b_m / h_m,
        articles: vec![article("E060_2009.9.6.2"), article("E060_2009.21.5.1")],
    })
}

// ---------------------------------------------------------------- wall

fn default_wall_abs_min() -> f64 {
    0.15
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct WallInput {
    /// Unsupported (clear) height hn (m).
    pub hn_m: f64,
    /// Absolute minimum thickness (m), E.060 art. 21.9.3.
    #[serde(default = "default_wall_abs_min")]
    pub min_t_m: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WallResult {
    /// max(min_t, hn/25) (m), not rounded.
    pub t_min_m: f64,
    /// Minimum thickness rounded up to 5 cm (m).
    pub t_m: f64,
    /// "absolute" when 0.15 m governs, "height" when hn/25 governs.
    pub governing: &'static str,
    pub articles: Vec<Article>,
}

pub fn predim_wall(i: &WallInput) -> Result<WallResult, String> {
    positive("la altura libre hn", i.hn_m)?;
    positive("el espesor mínimo", i.min_t_m)?;
    let by_height = i.hn_m / 25.0;
    let t_min_m = i.min_t_m.max(by_height);
    Ok(WallResult {
        t_min_m,
        t_m: ceil_to(t_min_m, 0.05),
        governing: if i.min_t_m >= by_height {
            "absolute"
        } else {
            "height"
        },
        articles: vec![article("E060_2009.21.9.3")],
    })
}

// ---------------------------------------------------------------- wall density

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct WallSegment {
    /// Length of the wall axis along the direction considered (m).
    pub length_m: f64,
    pub t_m: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WallDensityInput {
    /// Floor plan area A (m²).
    pub floor_area_m2: f64,
    /// Walls running along the direction considered.
    pub walls: Vec<WallSegment>,
    /// Target ratio given by the caller (for example 0.01 for 1 %).
    pub target_ratio: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WallDensity {
    /// Σ t·L (m²).
    pub area_m2: f64,
    /// Σ(t·L) / A.
    pub ratio: f64,
    pub target_ratio: f64,
    pub meets: bool,
    pub articles: Vec<Article>,
}

pub fn wall_density(i: &WallDensityInput) -> Result<WallDensity, String> {
    positive("el área de planta", i.floor_area_m2)?;
    if !(i.target_ratio.is_finite() && i.target_ratio >= 0.0) {
        return Err("la densidad objetivo debe ser un número no negativo".into());
    }
    let mut area_m2 = 0.0;
    for w in &i.walls {
        if !(w.length_m.is_finite() && w.length_m >= 0.0 && w.t_m.is_finite() && w.t_m > 0.0) {
            return Err("cada muro necesita longitud no negativa y espesor positivo".into());
        }
        area_m2 += w.t_m * w.length_m; // fixed input order: deterministic sum
    }
    let ratio = area_m2 / i.floor_area_m2;
    Ok(WallDensity {
        area_m2,
        ratio,
        target_ratio: i.target_ratio,
        meets: ratio + 1e-12 >= i.target_ratio,
        articles: vec![article("E030_2018.16")],
    })
}

// ---------------------------------------------------------------- column

fn default_col_factor() -> f64 {
    0.45
}
fn default_col_min() -> f64 {
    0.25
}
fn default_col_allowance() -> f64 {
    1.10
}
fn default_col_aspect() -> f64 {
    1.0
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ColumnInput {
    /// Tributary floor area of the column per story (m²).
    pub trib_area_m2: f64,
    pub n_stories: u32,
    /// Slab thickness (m), for its self-weight.
    pub slab_t_m: f64,
    /// Concrete unit weight (kN/m³).
    pub gamma_kn_m3: f64,
    /// Superimposed dead load: finishes + partitions + services (kN/m²).
    pub sdl_kn_m2: f64,
    /// Live load of a typical story (kN/m²).
    pub live_kn_m2: f64,
    /// Live load of the roof (kN/m²).
    pub live_roof_kn_m2: f64,
    pub fc_mpa: f64,
    /// Fraction of f'c in Ag ≥ P/(factor·f'c).
    #[serde(default = "default_col_factor")]
    pub factor: f64,
    /// Minimum side (m).
    #[serde(default = "default_col_min")]
    pub b_min_m: f64,
    /// Multiplier on the dead load for the weight of beams and columns.
    #[serde(default = "default_col_allowance")]
    pub dead_allowance: f64,
    /// h/b of the section (≥ 1).
    #[serde(default = "default_col_aspect")]
    pub aspect: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ColumnResult {
    /// Service axial load at the base: A·[n·D·allowance + (n−1)·L + L_roof] (kN).
    pub p_kn: f64,
    /// Ag required = P/(factor·f'c) (m²).
    pub ag_required_m2: f64,
    pub b_m: f64,
    pub h_m: f64,
    pub ag_provided_m2: f64,
    pub articles: Vec<Article>,
}

pub fn predim_column(i: &ColumnInput) -> Result<ColumnResult, String> {
    positive("el área tributaria", i.trib_area_m2)?;
    positive("el espesor de losa", i.slab_t_m)?;
    positive("el peso específico", i.gamma_kn_m3)?;
    positive("f'c", i.fc_mpa)?;
    positive("el factor de f'c", i.factor)?;
    positive("el lado mínimo", i.b_min_m)?;
    positive("el factor de peso de vigas y columnas", i.dead_allowance)?;
    for (what, v) in [
        ("la carga muerta superpuesta", i.sdl_kn_m2),
        ("la sobrecarga de piso", i.live_kn_m2),
        ("la sobrecarga de cubierta", i.live_roof_kn_m2),
    ] {
        if !(v.is_finite() && v >= 0.0) {
            return Err(format!("{what} debe ser un número no negativo"));
        }
    }
    if i.n_stories == 0 {
        return Err("el número de pisos debe ser al menos 1".into());
    }
    if !(i.aspect.is_finite() && i.aspect >= 1.0) {
        return Err("la relación h/b debe ser al menos 1".into());
    }
    let n = f64::from(i.n_stories);
    let dead = (i.gamma_kn_m3 * i.slab_t_m + i.sdl_kn_m2) * i.dead_allowance;
    let p_kn = i.trib_area_m2 * (n * dead + (n - 1.0) * i.live_kn_m2 + i.live_roof_kn_m2);
    // f'c in MPa = 1000 kN/m²
    let ag_required_m2 = p_kn / (i.factor * i.fc_mpa * 1000.0);
    let b_m = ceil_to((ag_required_m2 / i.aspect).sqrt(), 0.05).max(i.b_min_m);
    let h_m = ceil_to(ag_required_m2 / b_m, 0.05).max(b_m);
    Ok(ColumnResult {
        p_kn,
        ag_required_m2,
        b_m,
        h_m,
        ag_provided_m2: b_m * h_m,
        articles: vec![article("E060_2009.10.3.6")],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOL: f64 = 1e-9;

    fn close(a: f64, b: f64) {
        assert!((a - b).abs() < TOL, "{a} != {b}");
    }

    #[test]
    fn ceil_to_ignores_float_noise_and_rounds_up() {
        close(ceil_to(0.15, 0.01), 0.15); // 0.15/0.01 = 15.000000000000002 in binary
        close(ceil_to(0.1767, 0.01), 0.18);
        close(ceil_to(0.6, 0.05), 0.60);
        close(ceil_to(0.351, 0.05), 0.40);
    }

    // Slab: two-way edge-supported, ln = 5.30 m -> 5.30/30 = 0.17667 -> 0.18 m.
    #[test]
    fn slab_two_way_edge_is_ln_over_30() {
        let r = predim_slab(&SlabInput {
            ln_m: 5.30,
            support: SlabSupport::TwoWayEdge,
            min_t_m: 0.12,
        })
        .unwrap();
        close(r.divisor, 30.0);
        close(r.t_raw_m, 5.30 / 30.0);
        close(r.t_m, 0.18);
        assert!(r.articles.iter().all(|a| !a.verified));
    }

    // Continuous on all edges: 5.30/33 = 0.16061 -> 0.17 m.
    #[test]
    fn slab_two_way_continuous_is_ln_over_33() {
        let r = predim_slab(&SlabInput {
            ln_m: 5.30,
            support: SlabSupport::TwoWayContinuous,
            min_t_m: 0.12,
        })
        .unwrap();
        close(r.t_m, 0.17);
    }

    // One-way: 3.15/25 = 0.126 -> 0.13 m; 3.75/25 = 0.15 exactly stays 0.15.
    #[test]
    fn slab_one_way_is_ln_over_25() {
        let a = predim_slab(&SlabInput {
            ln_m: 3.15,
            support: SlabSupport::OneWay,
            min_t_m: 0.12,
        })
        .unwrap();
        close(a.t_m, 0.13);
        let b = predim_slab(&SlabInput {
            ln_m: 3.75,
            support: SlabSupport::OneWay,
            min_t_m: 0.12,
        })
        .unwrap();
        close(b.t_m, 0.15);
    }

    // Short span: 2.0/25 = 0.08 -> practical minimum 0.12 m governs.
    #[test]
    fn slab_minimum_thickness_governs_on_short_spans() {
        let r = predim_slab(&SlabInput {
            ln_m: 2.0,
            support: SlabSupport::OneWay,
            min_t_m: 0.12,
        })
        .unwrap();
        close(r.t_raw_m, 0.08);
        close(r.t_m, 0.12);
    }

    #[test]
    fn slab_rejects_non_positive_span() {
        assert!(predim_slab(&SlabInput {
            ln_m: 0.0,
            support: SlabSupport::OneWay,
            min_t_m: 0.12
        })
        .is_err());
        assert!(predim_slab(&SlabInput {
            ln_m: f64::NAN,
            support: SlabSupport::OneWay,
            min_t_m: 0.12
        })
        .is_err());
    }

    // Beam: ln = 4.25 continuous -> 4.25/12 = 0.3542 -> 0.40 m; b = max(0.25, 0.20) = 0.25.
    #[test]
    fn beam_continuous_is_ln_over_12_rounded_up_to_5_cm() {
        let r = predim_beam(&BeamInput {
            ln_m: 4.25,
            support: BeamSupport::Continuous,
            min_b_m: 0.25,
        })
        .unwrap();
        close(r.divisor, 12.0);
        close(r.h_m, 0.40);
        close(r.b_m, 0.25);
        close(r.b_over_h, 0.625);
    }

    // Simple 6.0 m: h = 0.60 exactly, b = ceil5(0.30) = 0.30.
    #[test]
    fn beam_simple_is_ln_over_10_and_width_is_half_the_depth() {
        let r = predim_beam(&BeamInput {
            ln_m: 6.0,
            support: BeamSupport::Simple,
            min_b_m: 0.25,
        })
        .unwrap();
        close(r.h_m, 0.60);
        close(r.b_m, 0.30);
    }

    // With a very small min_b the width is still h/2, so b/h = 0.5 >= 0.3 (art. 21.5.1).
    #[test]
    fn beam_width_keeps_b_over_h_above_0_3() {
        let r = predim_beam(&BeamInput {
            ln_m: 6.0,
            support: BeamSupport::Simple,
            min_b_m: 0.10,
        })
        .unwrap();
        close(r.b_m, 0.30);
        assert!(r.b_over_h >= 0.3 - TOL);
    }

    // Wall: hn = 3.0 -> 3.0/25 = 0.12 < 0.15 -> 0.15 (absolute governs).
    #[test]
    fn wall_absolute_minimum_governs_for_3_m_stories() {
        let r = predim_wall(&WallInput {
            hn_m: 3.0,
            min_t_m: 0.15,
        })
        .unwrap();
        close(r.t_min_m, 0.15);
        close(r.t_m, 0.15);
        assert_eq!(r.governing, "absolute");
    }

    // hn = 4.5 -> 0.18 > 0.15 -> t_min 0.18, adopted 0.20.
    #[test]
    fn wall_height_ratio_governs_for_tall_stories() {
        let r = predim_wall(&WallInput {
            hn_m: 4.5,
            min_t_m: 0.15,
        })
        .unwrap();
        close(r.t_min_m, 0.18);
        close(r.t_m, 0.20);
        assert_eq!(r.governing, "height");
    }

    // Walls 5.0 + 5.0 + 2.5 m at t = 0.20 -> 2.5 m²; A = 360 m² -> 0.69444 %; target 1 % fails.
    #[test]
    fn wall_density_is_sum_t_l_over_floor_area() {
        let d = wall_density(&WallDensityInput {
            floor_area_m2: 360.0,
            walls: vec![
                WallSegment {
                    length_m: 5.0,
                    t_m: 0.20,
                },
                WallSegment {
                    length_m: 5.0,
                    t_m: 0.20,
                },
                WallSegment {
                    length_m: 2.5,
                    t_m: 0.20,
                },
            ],
            target_ratio: 0.01,
        })
        .unwrap();
        close(d.area_m2, 2.5);
        close(d.ratio, 2.5 / 360.0);
        assert!(!d.meets);
    }

    // 10 m x 0.20 = 2.0 m² over 100 m² -> 2 %; target 1.5 % passes; exactly on target passes.
    #[test]
    fn wall_density_meets_target_when_ratio_reaches_it() {
        let w = vec![WallSegment {
            length_m: 10.0,
            t_m: 0.20,
        }];
        let ok = wall_density(&WallDensityInput {
            floor_area_m2: 100.0,
            walls: w.clone(),
            target_ratio: 0.015,
        })
        .unwrap();
        assert!(ok.meets);
        close(ok.ratio, 0.02);
        let on = wall_density(&WallDensityInput {
            floor_area_m2: 100.0,
            walls: w,
            target_ratio: 0.02,
        })
        .unwrap();
        assert!(on.meets);
    }

    #[test]
    fn wall_density_rejects_bad_input() {
        assert!(wall_density(&WallDensityInput {
            floor_area_m2: 0.0,
            walls: vec![],
            target_ratio: 0.01
        })
        .is_err());
        assert!(wall_density(&WallDensityInput {
            floor_area_m2: 10.0,
            walls: vec![WallSegment {
                length_m: -1.0,
                t_m: 0.2
            }],
            target_ratio: 0.01
        })
        .is_err());
    }

    fn col() -> ColumnInput {
        ColumnInput {
            trib_area_m2: 12.0,
            n_stories: 4,
            slab_t_m: 0.18,
            gamma_kn_m3: 24.0,
            sdl_kn_m2: 2.25,
            live_kn_m2: 2.0,
            live_roof_kn_m2: 1.0,
            fc_mpa: 28.0,
            factor: 0.45,
            b_min_m: 0.25,
            dead_allowance: 1.10,
            aspect: 1.0,
        }
    }

    // D = (24*0.18 + 2.25)*1.10 = 7.227 kN/m²; P = 12*(4*7.227 + 3*2.0 + 1.0) = 430.896 kN;
    // Ag = 430.896/(0.45*28000) = 0.034198 m² -> side 0.185 -> 0.20 -> minimum 0.25 governs.
    #[test]
    fn column_axial_load_and_required_area_from_tributary_area() {
        let r = predim_column(&col()).unwrap();
        close(r.p_kn, 430.896);
        close(r.ag_required_m2, 430.896 / 12600.0);
        close(r.b_m, 0.25);
        close(r.h_m, 0.25);
        assert!(r.articles.iter().all(|a| !a.verified));
    }

    // A = 40 m²: P = 1436.32 kN, Ag = 0.113994 m², side 0.3377 -> 0.35 square;
    // aspect 2: b = ceil5(sqrt(Ag/2)=0.2387) = 0.25, h = ceil5(Ag/b = 0.456) = 0.50.
    #[test]
    fn column_square_and_rectangular_sections() {
        let big = ColumnInput {
            trib_area_m2: 40.0,
            ..col()
        };
        let sq = predim_column(&big).unwrap();
        close(sq.p_kn, 1436.32);
        close(sq.b_m, 0.35);
        close(sq.h_m, 0.35);
        let rect = predim_column(&ColumnInput { aspect: 2.0, ..big }).unwrap();
        close(rect.b_m, 0.25);
        close(rect.h_m, 0.50);
        close(rect.ag_provided_m2, 0.125);
    }

    // One story: only the roof live load acts: P = A*(D + L_roof).
    #[test]
    fn column_single_story_carries_only_roof_live_load() {
        let r = predim_column(&ColumnInput {
            n_stories: 1,
            ..col()
        })
        .unwrap();
        close(r.p_kn, 12.0 * (7.227 + 1.0));
    }

    #[test]
    fn column_rejects_bad_input() {
        assert!(predim_column(&ColumnInput {
            trib_area_m2: 0.0,
            ..col()
        })
        .is_err());
        assert!(predim_column(&ColumnInput {
            n_stories: 0,
            ..col()
        })
        .is_err());
        assert!(predim_column(&ColumnInput {
            fc_mpa: -1.0,
            ..col()
        })
        .is_err());
        assert!(predim_column(&ColumnInput {
            aspect: 0.5,
            ..col()
        })
        .is_err());
    }

    #[test]
    fn every_article_is_unverified_and_has_a_unique_code() {
        assert!(ARTICLES.iter().all(|a| !a.verified));
        let mut codes: Vec<_> = ARTICLES.iter().map(|a| a.code).collect();
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), ARTICLES.len());
    }

    #[test]
    fn inputs_deserialize_with_defaults_and_results_serialize() {
        let i: SlabInput =
            serde_json::from_str(r#"{"ln_m":4.0,"support":"two_way_edge"}"#).unwrap();
        close(i.min_t_m, 0.12);
        let v = serde_json::to_value(predim_slab(&i).unwrap()).unwrap();
        assert!(v.get("t_m").is_some() && v.get("articles").is_some());
        let c: ColumnInput = serde_json::from_str(
            r#"{"trib_area_m2":12.0,"n_stories":4,"slab_t_m":0.18,"gamma_kn_m3":24.0,"sdl_kn_m2":2.25,
                "live_kn_m2":2.0,"live_roof_kn_m2":1.0,"fc_mpa":28.0}"#,
        )
        .unwrap();
        close(c.factor, 0.45);
        close(c.dead_allowance, 1.10);
    }
}
