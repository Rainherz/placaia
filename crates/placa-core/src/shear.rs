//! In-plane shear design of walls, E.060 11.10 and 21.9.5. The minimum web ratios and the
//! spacing limit live in the `web` module.

use serde::{Deserialize, Serialize};

use crate::check::{PierForce, SignConvention};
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
}

const PHI: f64 = 0.85;

pub fn design_shear(i: &ShearInput) -> ShearResult {
    let base = i.critical.and_then(|c| c.base);
    let (ref_mua, ref_vua, ref_mn) = match base {
        Some(b) => (b.mua, b.vua, b.mn),
        None => (i.mua, i.vua, i.mn),
    };
    let critical_height = i
        .critical
        .map(|c| critical_height(i.lm, ref_mua, ref_vua, c.two_stories));
    let amplified = match (i.critical, critical_height) {
        (Some(c), Some(h)) => c.z_bottom < h,
        _ => true,
    };
    let amplification = if amplified {
        (ref_mn / ref_mua.max(1e-6)).clamp(1.0, i.r)
    } else {
        1.0
    };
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
        assert!((r.vu_threshold - 27.389).abs() < 0.01);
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
