//! In-plane shear design of walls, E.060 11.10 and 21.9.5.

use serde::{Deserialize, Serialize};

use crate::check::{PierForce, SignConvention};
use crate::interaction::{interaction, Axis};
use crate::section::{Material, Section};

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
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct ShearResult {
    pub amplification: f64,
    pub vu: f64,
    pub alpha_c: f64,
    pub vc: f64,
    pub vs: f64,
    pub rho_h: f64,
    pub spacing_required: f64,
    pub spacing_max: f64,
    /// Spacing used, rounded down to 2.5 cm (cm).
    pub spacing: f64,
    pub within_max_strength: bool,
}

const PHI: f64 = 0.85;

pub fn design_shear(i: &ShearInput) -> ShearResult {
    let amplification = (i.mn / i.mua.max(1e-6)).clamp(1.0, i.r);
    let vu = i.vua * amplification;
    let acw = i.thickness * i.lm * 100.0;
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
    let rho_h = (vs * 1000.0 / (acw * i.material.fy)).max(0.0025);
    let spacing_required = i.layers as f64 * i.bar_area / (i.thickness * rho_h);
    let spacing_max = (3.0 * i.thickness).min(40.0);
    let spacing = (spacing_required.min(spacing_max) / 2.5).floor() * 2.5;
    ShearResult {
        amplification,
        vu,
        alpha_c,
        vc,
        vs,
        rho_h,
        spacing_required,
        spacing_max,
        spacing,
        within_max_strength: vu / PHI <= vn_max,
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
    let bar_area = crate::rebar::area(&p.bar).ok_or_else(|| format!("unknown bar diameter {}", p.bar))?;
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
    let mn = interaction(sec, mat, Axis::Strong).nominal_capacity(-governing.p, if m3 < 0.0 { -1.0 } else { 1.0 });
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
    });
    Ok(WallShear { governing, mn, lm, thickness, result })
}
