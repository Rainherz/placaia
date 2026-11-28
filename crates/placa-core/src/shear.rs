//! In-plane shear design of walls, E.060 11.10 and 21.9.5. The minimum web ratios and the
//! spacing limit live in the `web` module.

use serde::{Deserialize, Serialize};

use crate::check::{PierForce, SignConvention};
use crate::criterio::{self, Advertencia, Criterio};
use crate::interaction::{Axis, interaction};
use crate::section::{Material, Section};
use crate::web::web_requirement;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ShearInput {
    /// Factored shear from analysis, Vua (tonf).
    pub vua: f64,
    /// Factored moment from analysis, Mua (tonf·m).
    pub mua: f64,
    /// Nominal moment capacity at Pu, Mn (tonf·m), taken from the interaction diagram.
    pub mn: f64,
    /// Seismic reduction factor R.
    pub r: f64,
    /// Total wall height hm and length lm (m).
    pub hm: f64,
    pub lm: f64,
    /// Web thickness (cm).
    pub thickness: f64,
    pub material: Material,
    /// Area of one horizontal bar (cm²) and number of curtains.
    pub bar_area: f64,
    pub layers: u32,
    /// Where the story sits, to limit the Mn/Mua amplification to the critical height
    /// (E.060 21.9.5.3). `None` amplifies at every level, as before.
    #[serde(default)]
    pub critical: Option<CriticalHeight>,
    /// Shear area Acw (cm²) when several parallel webs resist the shear together: Σ t·l of the
    /// webs along the shear direction (E.060 11.10 / 21.9.5). `thickness` is then the thickest web,
    /// which needs the closest horizontal bars. `None`: Acw = thickness · lm.
    #[serde(default)]
    pub web_area: Option<f64>,
}

/// Position of the designed story along the wall height (m, measured from the wall base).
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct CriticalHeight {
    /// Height of the story's bottom section above the wall base.
    pub z_bottom: f64,
    /// Height of the first two stories.
    pub two_stories: f64,
    /// Wall base values (governing combination at the base): with them the amplification
    /// factor Mn/Mua and the critical height are taken at the base and applied to every story
    /// inside the critical height. Without them each story uses its own values.
    #[serde(default)]
    pub base: Option<BaseDemand>,
}

/// Governing demand and capacity at the wall base (tonf, tonf·m).
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct BaseDemand {
    pub vua: f64,
    pub mua: f64,
    pub mn: f64,
}

/// Critical height for the shear amplification: the largest of lm, Mua/(4·Vua) and the
/// height of the first two stories (E.060 21.9.5.3, not yet checked line by line against the
/// official text).
pub fn critical_height(lm: f64, mua: f64, vua: f64, two_stories: f64) -> f64 {
    let lever = if vua > 0.0 { mua / (4.0 * vua) } else { 0.0 };
    lm.max(lever).max(two_stories)
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct ShearResult {
    pub amplification: f64,
    pub vu: f64,
    pub alpha_c: f64,
    pub vc: f64,
    pub vs: f64,
    pub rho_h: f64,
    /// Minimum horizontal ratio of the web at this Vu (see `web`) and the threshold
    /// 0.27·√f'c·Acw (tonf) that selects it.
    pub rho_h_min: f64,
    pub vu_threshold: f64,
    /// Ratio the rounded spacing provides; `None` when no spacing of at least 2.5 cm works.
    pub rho_h_provided: Option<f64>,
    pub spacing_required: f64,
    pub spacing_max: f64,
    /// Spacing used, rounded down to 2.5 cm (cm).
    pub spacing: f64,
    pub within_max_strength: bool,
    /// Critical height (m) when the story position was given.
    pub critical_height: Option<f64>,
    /// Whether the Mn/Mua amplification was applied at this story.
    pub amplified: bool,
    /// Rules the result was computed with.
    pub criterio: Criterio,
    /// Effective depth d (cm) of the engineer's expressions (0 under E.060, which uses Acw).
    pub d: f64,
    /// Area of the horizontal legs, ramales · Ab (cm²).
    pub av: f64,
}

const PHI: f64 = 0.85;

/// Shear design with the E.060 rules the engine had before the engineer's criterion existed.
pub fn design_shear(i: &ShearInput) -> ShearResult {
    design_shear_e060(i)
}

/// Shear design under the chosen profile, with the warnings the engineer's criterion raises
/// (`Criterio::E060` never warns).
pub fn design_shear_with(i: &ShearInput, criterio: Criterio) -> (ShearResult, Vec<Advertencia>) {
    match criterio {
        Criterio::E060 => (design_shear_e060(i), Vec::new()),
        Criterio::Ingeniero => design_shear_ingeniero(i),
    }
}

/// In-plane shear of the engineer's sheet (CRIT-03-§1.2-2): Vu_d = Vu·min(Mn/Mua, R) at every
/// level, Vc = 0.53·√f'c·b·d with b the web thickness and d = 0.8·Lm, Vs = Vu_d/0.85 − Vc and
/// s = Av·fy·d/Vs rounded down to the standard list (CRIT-00-§7). What the sheet does not check
/// (Vn limit, minimum horizontal ratio, maximum spacing) is compared with E.060 and reported.
fn design_shear_ingeniero(i: &ShearInput) -> (ShearResult, Vec<Advertencia>) {
    let mut warns = Vec::new();
    let acw = i.web_area.unwrap_or(i.thickness * i.lm * 100.0);
    let d = 0.8 * acw / i.thickness;
    // The sheet writes Vu_d = Vu·min(Mn/Mua, R) but does not say which Mua, nor up to what height.
    // Project decision (2026-11-28): what the sheet leaves undefined is completed with E.060
    // 21.9.5.3 — the base section's Mn/Mua, applied within the critical height and bounded to
    // [1, R]. The sheet's Vc, Vs and s expressions are kept.
    let factor = e060_amplification(i);
    let out = criterio::corte_alma(&criterio::CorteIn {
        vu: i.vua,
        mn: factor,
        mua: 1.0,
        r: i.r,
        fc: i.material.fc,
        fy: i.material.fy,
        b: i.thickness,
        d,
        ramales: i.layers,
        ab: i.bar_area,
    });
    let critical_height = i.critical.map(|c| {
        let (m, v) = c.base.map_or((i.mua, i.vua), |b| (b.mua, b.vua));
        (critical_height(i.lm, m, v, c.two_stories), c.z_bottom)
    });
    warns.push(Advertencia::info(
        "CRIT-03-§1.2-2",
        "Factor de amplificación completado con E.060 21.9.5.3 (la hoja no define qué Mua ni hasta qué altura): \
         Mn/Mua de la sección de la base, solo dentro de la altura crítica y acotado entre 1 y R."
            .to_string(),
    ));
    let top = criterio::ESPACIAMIENTOS_CM[criterio::ESPACIAMIENTOS_CM.len() - 1];
    let (spacing_required, spacing) = match out.s {
        Some(s) => match criterio::round_spacing_down(s) {
            Some(v) => (s, v),
            None => {
                warns.push(Advertencia::pendiente(
                    "CRIT-00-§7.redondeo",
                    format!(
                        "El espaciamiento calculado ({s:.1} cm) es menor que 7.5 cm: ningún valor de la lista lo cubre; \
                         aumenta el diámetro o los ramales."
                    ),
                ));
                (s, 0.0)
            }
        },
        None => {
            warns.push(Advertencia::pendiente(
                "CRIT-03-§1.vs-cero",
                format!(
                    "Vs = {:.2} tonf ≤ 0: la fórmula del criterio daría un espaciamiento negativo y no dice qué hacer; \
                     se reporta el tope de la lista ({top} cm) y no se agrega armadura por resistencia.",
                    out.vs
                ),
            ));
            (top, top)
        }
    };
    let web = web_requirement(out.vu_d, acw, i.thickness, &i.material);
    let layers = i.layers as f64;
    let rho_h_provided = (spacing > 0.0).then(|| layers * i.bar_area / (i.thickness * spacing));
    if let Some(rp) = rho_h_provided {
        if rp + 1e-12 < web.rho_h_min {
            warns.push(Advertencia::e060(
                "CRIT-03-§1.no-verifica",
                if web.above_threshold {
                    "E060_2009.11.10.7"
                } else {
                    "E060_2009.11.10.10"
                },
                format!(
                    "ρh = {rp:.5} queda bajo el mínimo de E.060 ({:.4}): la hoja del ingeniero no verifica la cuantía horizontal mínima.",
                    web.rho_h_min
                ),
            ));
        }
        if spacing > web.spacing_max + 1e-9 {
            warns.push(Advertencia::e060(
                "CRIT-03-§1.no-verifica",
                "E060_2009.11.10.7",
                format!(
                    "s = {spacing} cm supera el espaciamiento máximo de E.060 ({:.1} cm): la hoja no lo verifica.",
                    web.spacing_max
                ),
            ));
        }
    }
    let vn_max = 2.6 * i.material.fc.sqrt() * acw / 1000.0;
    let within_max_strength = out.vu_d / PHI <= vn_max;
    if !within_max_strength {
        warns.push(Advertencia::e060(
            "CRIT-03-§1.no-verifica",
            "E060_2009.11.10",
            format!(
                "Vu/φ = {:.1} tonf supera el límite de E.060 2.6·√f'c·Acw = {vn_max:.1} tonf: la hoja no verifica el límite de Vn.",
                out.vu_d / PHI
            ),
        ));
    }
    let result = ShearResult {
        amplification: out.factor,
        vu: out.vu_d,
        alpha_c: 0.53,
        vc: out.vc,
        vs: out.vs.max(0.0),
        rho_h: layers * i.bar_area / (i.thickness * spacing_required),
        rho_h_min: web.rho_h_min,
        vu_threshold: web.vu_threshold,
        rho_h_provided,
        spacing_required,
        spacing_max: top,
        spacing,
        within_max_strength,
        critical_height: critical_height.map(|(h, _)| h),
        amplified: factor_applies(i),
        criterio: Criterio::Ingeniero,
        d,
        av: out.av,
    };
    (result, warns)
}

/// Whether E.060 21.9.5.3 amplifies this story (inside the critical height, or no position given).
fn factor_applies(i: &ShearInput) -> bool {
    let base = i.critical.and_then(|c| c.base);
    let (ref_mua, ref_vua) = base.map_or((i.mua, i.vua), |b| (b.mua, b.vua));
    match i.critical {
        Some(c) => c.z_bottom < critical_height(i.lm, ref_mua, ref_vua, c.two_stories),
        None => true,
    }
}

/// E.060 21.9.5.3 factor: the base section's Mn/Mua bounded to [1, R] within the critical height, 1 above.
fn e060_amplification(i: &ShearInput) -> f64 {
    let base = i.critical.and_then(|c| c.base);
    let (ref_mua, ref_mn) = base.map_or((i.mua, i.mn), |b| (b.mua, b.mn));
    if factor_applies(i) {
        (ref_mn / ref_mua.max(1e-6)).clamp(1.0, i.r)
    } else {
        1.0
    }
}

fn design_shear_e060(i: &ShearInput) -> ShearResult {
    let base = i.critical.and_then(|c| c.base);
    let (ref_mua, ref_vua) = base.map_or((i.mua, i.vua), |b| (b.mua, b.vua));
    let critical_height = i
        .critical
        .map(|c| critical_height(i.lm, ref_mua, ref_vua, c.two_stories));
    let amplified = factor_applies(i);
    let amplification = e060_amplification(i);
    let vu = i.vua * amplification;
    let acw = i.web_area.unwrap_or(i.thickness * i.lm * 100.0);
    let ratio = i.hm / i.lm;
    let alpha_c = if ratio <= 1.5 {
        0.8
    } else if ratio >= 2.0 {
        0.53
    } else {
        0.8 - (ratio - 1.5) / 0.5 * 0.27
    };
    let sq = i.material.fc.sqrt();
    let vc = alpha_c * sq * acw / 1000.0;
    let vn_max = 2.6 * sq * acw / 1000.0;
    let vs = (vu / PHI - vc).max(0.0);
    let web = web_requirement(vu, acw, i.thickness, &i.material);
    let rho_h = (vs * 1000.0 / (acw * i.material.fy)).max(web.rho_h_min);
    let spacing_required = i.layers as f64 * i.bar_area / (i.thickness * rho_h);
    let spacing_max = web.spacing_max;
    let spacing = (spacing_required.min(spacing_max) / 2.5).floor() * 2.5;
    let rho_h_provided =
        (spacing > 0.0).then(|| i.layers as f64 * i.bar_area / (i.thickness * spacing));
    ShearResult {
        amplification,
        vu,
        alpha_c,
        vc,
        vs,
        rho_h,
        rho_h_min: web.rho_h_min,
        vu_threshold: web.vu_threshold,
        rho_h_provided,
        spacing_required,
        spacing_max,
        spacing,
        within_max_strength: vu / PHI <= vn_max,
        critical_height,
        amplified,
        criterio: Criterio::E060,
        d: 0.0,
        av: i.layers as f64 * i.bar_area,
    }
}

/// What the engineer provides for the wall-level shear design.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WallShearParams {
    pub story: String,
    /// Total wall height hm (m), from the engineer's model.
    pub hm: f64,
    /// Seismic reduction factor R.
    pub r: f64,
    /// Horizontal bar designation, e.g. `3/8"`.
    pub bar: String,
    pub layers: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct WallShear {
    /// Combination with the largest |V2| in the story.
    pub governing: PierForce,
    /// Nominal moment capacity at its Pu, from the strong-axis diagram (tonf·m).
    pub mn: f64,
    pub lm: f64,
    pub thickness: f64,
    pub result: ShearResult,
}

/// In-plane shear design of one story: picks the governing combination, takes Mn from the
/// interaction diagram and designs the horizontal steel.
pub fn design_wall(
    sec: &Section,
    mat: &Material,
    forces: &[PierForce],
    sign: SignConvention,
    p: &WallShearParams,
) -> Result<WallShear, String> {
    let bar_area =
        crate::rebar::area(&p.bar).ok_or_else(|| format!("unknown bar diameter {}", p.bar))?;
    let governing = forces
        .iter()
        .filter(|f| f.story == p.story)
        .max_by(|a, b| a.v2.abs().total_cmp(&b.v2.abs()))
        .ok_or_else(|| format!("no combinations for story {}", p.story))?
        .clone();
    let k = match sign {
        SignConvention::AsExported => 1.0,
        SignConvention::Inverted => -1.0,
    };
    let m3 = k * governing.m3;
    let mn = interaction(sec, mat, Axis::Strong)
        .nominal_capacity(-governing.p, if m3 < 0.0 { -1.0 } else { 1.0 });
    let lm = sec.length() / 100.0;
    let thickness = sec.web_thickness();
    let result = design_shear(&ShearInput {
        vua: governing.v2.abs(),
        mua: m3.abs(),
        mn,
        r: p.r,
        hm: p.hm,
        lm,
        thickness,
        material: *mat,
        bar_area,
        layers: p.layers,
        critical: None,
        web_area: None,
    });
    Ok(WallShear {
        governing,
        mn,
        lm,
        thickness,
        result,
    })
}

#[cfg(test)]
mod critical_height_tests {
    use super::*;

    fn input(critical: Option<CriticalHeight>) -> ShearInput {
        ShearInput {
            vua: 100.0,
            mua: 1000.0,
            mn: 3000.0,
            r: 4.86,
            hm: 37.25,
            lm: 6.25,
            thickness: 40.0,
            material: Material {
                fc: 350.0,
                fy: 4200.0,
            },
            bar_area: 1.99,
            layers: 2,
            critical,
            web_area: None,
        }
    }

    #[test]
    fn critical_height_is_the_largest_of_lm_lever_arm_and_two_stories() {
        assert_eq!(critical_height(6.25, 1000.0, 100.0, 5.6), 6.25); // lm
        assert_eq!(critical_height(6.25, 4000.0, 100.0, 5.6), 10.0); // Mua/(4 Vua)
        assert_eq!(critical_height(3.0, 400.0, 100.0, 5.6), 5.6); // two stories
        assert_eq!(critical_height(3.0, 400.0, 0.0, 5.6), 5.6); // no shear: lever arm ignored
    }

    #[test]
    fn amplification_applies_only_inside_the_critical_height() {
        let base = design_shear(&input(Some(CriticalHeight {
            z_bottom: 0.0,
            two_stories: 5.6,
            base: None,
        })));
        assert!(base.amplified && (base.amplification - 3.0).abs() < 1e-12);
        assert!((base.vu - 300.0).abs() < 1e-9);
        assert_eq!(base.critical_height, Some(6.25));

        let above = design_shear(&input(Some(CriticalHeight {
            z_bottom: 8.3,
            two_stories: 5.6,
            base: None,
        })));
        assert!(!above.amplified && above.amplification == 1.0);
        assert!((above.vu - 100.0).abs() < 1e-9);
    }

    #[test]
    fn base_factor_is_applied_to_every_story_inside_the_critical_height() {
        // Base: Mn/Mua = 2000/1000 = 2; second story has a smaller Mua (500) that would give 6 -> R.
        let base = BaseDemand {
            vua: 150.0,
            mua: 1000.0,
            mn: 2000.0,
        };
        let story2 = ShearInput {
            vua: 120.0,
            mua: 500.0,
            critical: Some(CriticalHeight {
                z_bottom: 3.0,
                two_stories: 5.6,
                base: Some(base),
            }),
            ..input(None)
        };
        let r = design_shear(&story2);
        assert!(
            r.amplified && (r.amplification - 2.0).abs() < 1e-12,
            "{}",
            r.amplification
        );
        assert!((r.vu - 240.0).abs() < 1e-9);
        assert_eq!(r.critical_height, Some(6.25)); // max(lm 6.25, 1000/(4·150) = 1.67, 5.6)

        let own = design_shear(&ShearInput {
            critical: Some(CriticalHeight {
                z_bottom: 3.0,
                two_stories: 5.6,
                base: None,
            }),
            ..story2
        });
        assert!((own.amplification - 4.86).abs() < 1e-12); // story's own Mn/Mua capped at R
    }

    #[test]
    fn base_lever_arm_sets_the_critical_height() {
        let base = BaseDemand {
            vua: 100.0,
            mua: 4000.0,
            mn: 6000.0,
        };
        let r = design_shear(&ShearInput {
            critical: Some(CriticalHeight {
                z_bottom: 9.0,
                two_stories: 5.6,
                base: Some(base),
            }),
            ..input(None)
        });
        assert_eq!(r.critical_height, Some(10.0)); // 4000/(4·100)
        assert!(r.amplified && (r.amplification - 1.5).abs() < 1e-12);
    }

    #[test]
    fn without_a_story_position_every_level_is_amplified_as_before() {
        let r = design_shear(&input(None));
        assert!(r.amplified && r.critical_height.is_none() && (r.vu - 300.0).abs() < 1e-9);
    }

    #[test]
    fn parallel_webs_add_their_areas_and_the_thickest_sets_the_spacing() {
        let one = design_shear(&input(None));
        let two_webs = design_shear(&ShearInput {
            web_area: Some(2.0 * 40.0 * 625.0),
            ..input(None)
        });
        // Same Vu, double Acw: Vc doubles, the section maximum doubles, rho_h needed halves.
        assert!((two_webs.vc - 2.0 * one.vc).abs() < 1e-9);
        assert!(two_webs.rho_h <= one.rho_h);
        assert!((two_webs.spacing_required - 2.0 * 1.99 / (40.0 * two_webs.rho_h)).abs() < 1e-9);
    }
}

#[cfg(test)]
mod web_minimum_tests {
    use super::*;

    fn wall(vua: f64) -> ShearInput {
        // P4-like web: 35 x 200 cm, f'c 210 kg/cm²; threshold 0.27·√f'c·Acw = 27.39 tonf.
        ShearInput {
            vua,
            mua: 100.0,
            mn: 100.0,
            r: 4.5,
            hm: 18.0,
            lm: 2.0,
            thickness: 35.0,
            material: Material {
                fc: 210.0,
                fy: 4200.0,
            },
            bar_area: 0.71,
            layers: 2,
            critical: None,
            web_area: None,
        }
    }

    #[test]
    fn low_shear_asks_only_for_rho_h_0_0020() {
        // Vu 20 tonf <= 27.39 -> rho_h_min 0.0020 (11.10.10 article of the web module);
        // vs = 0 since Vu/phi < Vc, so the floor sets the spacing: 2 x 0.71 / (35 x 0.002) = 20.3 -> 20 cm.
        let r = design_shear(&wall(20.0));
        assert_eq!(r.rho_h_min, 0.0020);
        assert!((r.rho_h - 0.0020).abs() < 1e-12);
        assert!((r.spacing_required - 20.2857).abs() < 1e-3);
        assert_eq!(r.spacing, 20.0);
        assert!((r.rho_h_provided.unwrap() - 2.0 * 0.71 / (35.0 * 20.0)).abs() < 1e-12);
        assert!((r.vu_threshold - 27.39).abs() < 0.05);
    }

    #[test]
    fn high_shear_asks_for_rho_h_0_0025() {
        // Vu 100 tonf > 27.39: floor 0.0025 -> 2 x 0.71 / (35 x 0.0025) = 16.2 -> 15 cm (or the shear demand governs)
        let r = design_shear(&wall(100.0));
        assert_eq!(r.rho_h_min, 0.0025);
        assert!(r.rho_h >= 0.0025 && r.rho_h_provided.unwrap() >= r.rho_h - 1e-12);
        assert!(r.spacing <= 15.0);
    }

    #[test]
    fn spacing_never_exceeds_the_web_limit() {
        let r = design_shear(&ShearInput {
            bar_area: 5.10,
            ..wall(10.0)
        });
        assert_eq!(r.spacing_max, 40.0);
        assert!(r.spacing <= 40.0);
    }
}

#[cfg(test)]
mod criterio_tests {
    use super::*;
    use crate::criterio::TipoAdvertencia;

    /// P2C sheet, direction 2-2: 30 x 150 cm wall, f'c 350, fy 4200, two curtains of 1/2" (π·d²/4).
    fn p2c() -> ShearInput {
        ShearInput {
            vua: 22.84,
            mua: 94.0,
            mn: 200.0,
            r: 6.0,
            hm: 34.5,
            lm: 1.5,
            thickness: 30.0,
            material: Material {
                fc: 350.0,
                fy: 4200.0,
            },
            bar_area: 1.267,
            layers: 2,
            critical: None,
            web_area: None,
        }
    }

    #[test]
    fn crit_03_s1_2_2_the_engineer_profile_reproduces_the_p2c_sheet() {
        let (r, warns) = design_shear_with(&p2c(), Criterio::Ingeniero);
        assert_eq!(r.criterio, Criterio::Ingeniero);
        assert!((r.amplification - 200.0 / 94.0).abs() < 1e-9);
        assert!((r.vu - 48.60).abs() < 0.01, "{}", r.vu);
        assert!((r.vc - 35.70).abs() < 0.01, "{}", r.vc);
        assert!((r.vs - 21.48).abs() < 0.02, "{}", r.vs);
        assert!((r.d - 120.0).abs() < 1e-9 && (r.av - 2.534).abs() < 1e-9);
        assert!((r.spacing_required - 59.4).abs() < 0.1, "{}", r.spacing_required);
        // 59.4 cm is above the list: its largest value, 25 cm.
        assert_eq!((r.spacing, r.spacing_max), (25.0, 25.0));
        assert!(r.amplified && r.within_max_strength);
        // Only the note that the undefined amplification is completed with E.060 21.9.5.3.
        assert_eq!(warns.len(), 1, "{warns:?}");
        assert!(warns[0].tipo == TipoAdvertencia::Info && warns[0].mensaje.contains("21.9.5.3"));
    }

    #[test]
    fn crit_03_s1_s_final_rounds_down_to_the_list() {
        // More shear: s falls below 25; the list value is never above the computed one.
        let (r, _) = design_shear_with(&ShearInput { vua: 60.0, mua: 300.0, mn: 600.0, ..p2c() }, Criterio::Ingeniero);
        assert!(r.spacing_required < 25.0 && r.spacing > 0.0);
        assert!(r.spacing <= r.spacing_required + 1e-9);
        assert!((r.spacing * 2.0 % 5.0).abs() < 1e-9, "on the 2.5 cm list: {}", r.spacing);
    }

    #[test]
    fn crit_03_s1_vs_zero_is_reported_as_pending_not_assumed_silently() {
        let (r, warns) =
            design_shear_with(&ShearInput { vua: 1.0, mua: 100.0, mn: 100.0, ..p2c() }, Criterio::Ingeniero);
        assert!(r.vs == 0.0 && r.spacing == 25.0);
        let w = warns.iter().find(|w| w.criterio == "CRIT-03-§1.vs-cero").expect("pending warning");
        assert_eq!(w.tipo, TipoAdvertencia::Pendiente);
    }

    #[test]
    fn crit_03_s1_below_7_5_cm_no_list_value_fits() {
        // A single thin curtain against a huge demand: s < 7.5.
        let (r, warns) = design_shear_with(
            &ShearInput { vua: 150.0, mua: 300.0, mn: 600.0, bar_area: 0.71, layers: 1, ..p2c() },
            Criterio::Ingeniero,
        );
        assert!(r.spacing_required < 7.5 && r.spacing == 0.0 && r.rho_h_provided.is_none());
        assert!(warns.iter().any(|w| w.criterio == "CRIT-00-§7.redondeo"));
    }

    #[test]
    fn engineer_less_strict_than_e060_names_the_article() {
        // Low shear (Vs <= 0): the sheet asks for nothing horizontal, 25 cm with one 3/8" curtain gives
        // rho_h = 0.71/(30·25) = 0.00095, under the 0.0020 minimum of the low-shear web article.
        let (_, warns) = design_shear_with(
            &ShearInput { vua: 1.0, mua: 100.0, mn: 100.0, bar_area: 0.71, layers: 1, ..p2c() },
            Criterio::Ingeniero,
        );
        let w = warns
            .iter()
            .find(|w| w.tipo == TipoAdvertencia::E060 && w.articulo == Some("E060_2009.11.10.10"))
            .expect("E.060 11.10.10 warning");
        assert_eq!(w.criterio, "CRIT-03-§1.no-verifica");
    }

    #[test]
    fn a_factor_below_one_is_bounded_to_one_by_e060() {
        // The sheet does not bound Mn/Mua from below; completed with E.060 21.9.5.3 it is never under 1,
        // so the design shear never drops below the acting one.
        let (r, warns) =
            design_shear_with(&ShearInput { mn: 80.0, mua: 100.0, ..p2c() }, Criterio::Ingeniero);
        assert!((r.amplification - 1.0).abs() < 1e-12 && (r.vu - 22.84).abs() < 1e-9);
        assert!(warns.iter().any(|w| w.mensaje.contains("21.9.5.3")));
    }

    #[test]
    fn above_the_critical_height_the_engineer_profile_does_not_amplify_like_e060() {
        let high = ShearInput {
            critical: Some(CriticalHeight { z_bottom: 20.0, two_stories: 5.6, base: None }),
            ..p2c()
        };
        let (r, warns) = design_shear_with(&high, Criterio::Ingeniero);
        // Completed with E.060 21.9.5.3: no amplification above the critical height (project decision).
        assert!(!r.amplified && r.amplification == 1.0 && (r.vu - 22.84).abs() < 1e-9);
        assert!(warns.iter().any(|w| w.tipo == TipoAdvertencia::Info && w.mensaje.contains("21.9.5.3")));
        // The E.060 profile of the same input is today's behaviour: no amplification above the critical height.
        let (e, none) = design_shear_with(&high, Criterio::E060);
        assert!(!e.amplified && e.amplification == 1.0 && none.is_empty());
        assert_eq!(e, design_shear(&high));
    }

    #[test]
    fn the_e060_profile_is_bit_identical_to_the_legacy_entry_point() {
        for vua in [5.0, 22.84, 100.0] {
            let i = ShearInput { vua, ..p2c() };
            let (r, _) = design_shear_with(&i, Criterio::E060);
            assert_eq!(r, design_shear(&i));
            assert_eq!(r.criterio, Criterio::E060);
        }
    }
}
