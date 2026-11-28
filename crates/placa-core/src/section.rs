//! Wall cross-section geometry and materials.

use serde::{Deserialize, Serialize};

/// Axis-aligned concrete rectangle (cm). `x` runs along the thickness, `y` along the wall length.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Longitudinal bar: centre coordinates (cm) and area (cm²).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Bar {
    pub x: f64,
    pub y: f64,
    pub area: f64,
    #[serde(default)]
    pub designation: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Section {
    pub rects: Vec<Rect>,
    pub bars: Vec<Bar>,
}

/// Concrete f'c and steel fy, both in kg/cm².
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Material {
    pub fc: f64,
    pub fy: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Props {
    /// Gross concrete area (cm²).
    pub area: f64,
    /// Gross centroid (cm).
    pub cx: f64,
    pub cy: f64,
    /// Total longitudinal steel area (cm²).
    pub steel_area: f64,
}

impl Section {
    pub fn props(&self) -> Props {
        let (mut a, mut sx, mut sy) = (0.0, 0.0, 0.0);
        for r in &self.rects {
            let ar = r.w * r.h;
            a += ar;
            sx += ar * (r.x + r.w / 2.0);
            sy += ar * (r.y + r.h / 2.0);
        }
        Props {
            area: a,
            cx: sx / a,
            cy: sy / a,
            steel_area: self.bars.iter().map(|b| b.area).sum(),
        }
    }
}

impl Section {
    /// Web thickness (cm): width of the rectangle that runs furthest along the wall length.
    pub fn web_thickness(&self) -> f64 {
        self.rects.iter().max_by(|a, b| a.h.total_cmp(&b.h)).map_or(0.0, |r| r.w)
    }

    /// Wall length lm (cm): extent along y.
    pub fn length(&self) -> f64 {
        let lo = self.rects.iter().map(|r| r.y).fold(f64::INFINITY, f64::min);
        let hi = self.rects.iter().map(|r| r.y + r.h).fold(f64::NEG_INFINITY, f64::max);
        hi - lo
    }

    /// Second moment of area (cm⁴) about the gross centroid, for bending along y (`strong`) or x.
    pub fn inertia(&self, strong: bool) -> f64 {
        let p = self.props();
        self.rects
            .iter()
            .map(|r| {
                let a = r.w * r.h;
                if strong {
                    r.w * r.h.powi(3) / 12.0 + a * (r.y + r.h / 2.0 - p.cy).powi(2)
                } else {
                    r.h * r.w.powi(3) / 12.0 + a * (r.x + r.w / 2.0 - p.cx).powi(2)
                }
            })
            .sum()
    }
}

/// Whitney block factor β1 (E.060 10.2.7.3).
pub fn beta1(fc: f64) -> f64 {
    if fc <= 280.0 {
        0.85
    } else {
        (0.85 - 0.05 * (fc - 280.0) / 70.0).max(0.65)
    }
}
