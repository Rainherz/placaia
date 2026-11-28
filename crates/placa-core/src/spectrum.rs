//! Design acceleration spectrum, E.030-2018 (Diseño Sismorresistente).
//!
//! Sa = Z·U·C·S / R · g (art. 29.2) with the amplification factor C of art. 14:
//! C = 2.5 for T < Tp, 2.5·Tp/T for Tp ≤ T < TL, 2.5·Tp·TL/T² for T ≥ TL.
//! The site and system parameters (Z, U, S, Tp, TL, R) are the engineer's input; this module
//! only evaluates the code expressions. Articles are reported as not yet checked line by line
//! against the official text.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct SpectrumInput {
    /// Zone factor Z (fraction of g).
    pub z: f64,
    /// Use factor U.
    pub u: f64,
    /// Soil factor S.
    pub s: f64,
    /// Platform and long periods Tp, TL (s).
    pub tp: f64,
    pub tl: f64,
    /// Seismic reduction factor R = R0·Ia·Ip.
    pub r: f64,
    /// Gravity in the output acceleration unit (9.80665 for m/s², 1.0 for fractions of g).
    pub g: f64,
    /// Short-period branch C = 1 + 7.5·T/Tp for T < 0.2·Tp, as in the engineer's spectrum
    /// files. Off by default (the plateau then starts at T = 0).
    #[serde(default)]
    pub short_period: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SpectrumPoint {
    pub t: f64,
    pub c: f64,
    pub sa: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Article {
    pub code: &'static str,
    pub description: &'static str,
    pub verified: bool,
    pub reference: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Spectrum {
    pub norm: &'static str,
    pub points: Vec<SpectrumPoint>,
    pub articles: Vec<Article>,
}

pub const ARTICLES: [Article; 2] = [
    Article {
        code: "E030_2018.14",
        description: "Factor de amplificación sísmica C según T, Tp y TL",
        verified: false,
        reference: "E.030-2018, art. 14 (por contrastar con el texto oficial)",
    },
    Article {
        code: "E030_2018.29.2",
        description: "Aceleración espectral Sa = ZUCS/R·g",
        verified: false,
        reference: "E.030-2018, art. 29.2 (por contrastar con el texto oficial)",
    },
];

/// Amplification factor C (E.030-2018 art. 14).
pub fn amplification_short(t: f64, tp: f64, tl: f64) -> f64 {
    if t < 0.2 * tp {
        1.0 + 7.5 * t / tp
    } else {
        amplification(t, tp, tl)
    }
}

/// Amplification factor C without the short-period branch (E.030-2018 art. 14).
pub fn amplification(t: f64, tp: f64, tl: f64) -> f64 {
    if t < tp {
        2.5
    } else if t < tl {
        2.5 * tp / t
    } else {
        2.5 * tp * tl / (t * t)
    }
}

/// Spectrum at the given periods (s), in the order given.
pub fn spectrum(input: &SpectrumInput, periods: &[f64]) -> Result<Spectrum, String> {
    let i = input;
    let positive = [i.z, i.u, i.s, i.tp, i.tl, i.r, i.g];
    if positive.iter().any(|v| !(v.is_finite() && *v > 0.0)) {
        return Err("Z, U, S, Tp, TL, R y g deben ser positivos".into());
    }
    if i.tl <= i.tp {
        return Err("TL debe ser mayor que Tp".into());
    }
    if periods.iter().any(|t| !(t.is_finite() && *t >= 0.0)) {
        return Err("los periodos deben ser no negativos".into());
    }
    let k = i.z * i.u * i.s / i.r * i.g;
    let points = periods
        .iter()
        .map(|&t| {
            let c = if i.short_period {
                amplification_short(t, i.tp, i.tl)
            } else {
                amplification(t, i.tp, i.tl)
            };
            SpectrumPoint { t, c, sa: k * c }
        })
        .collect();
    Ok(Spectrum {
        norm: "E030_2018",
        points,
        articles: ARTICLES.to_vec(),
    })
}

/// Period grid 0..t_max at step dt, with Tp and TL inserted so the corners are exact.
pub fn periods(t_max: f64, dt: f64, tp: f64, tl: f64) -> Vec<f64> {
    let n = (t_max / dt).round() as usize;
    let mut ts: Vec<f64> = (0..=n).map(|k| k as f64 * dt).collect();
    ts.extend([tp, tl].into_iter().filter(|t| *t <= t_max));
    ts.sort_by(f64::total_cmp);
    ts.dedup_by(|a, b| (*a - *b).abs() < 1e-9);
    ts
}

#[cfg(test)]
mod tests {
    use super::*;

    // Juliaca, multifamily housing on S3 soil, walls with Ia = Ip = 0.9 (engineer's input).
    const JULIACA: SpectrumInput = SpectrumInput {
        z: 0.35,
        u: 1.0,
        s: 1.20,
        tp: 1.0,
        tl: 1.6,
        r: 4.86,
        g: 9.80665,
        short_period: false,
    };
    const PLATEAU: f64 = 0.35 * 1.0 * 2.5 * 1.20 / 4.86;

    #[test]
    fn amplification_has_three_branches_and_is_continuous() {
        assert_eq!(amplification(0.3, 1.0, 1.6), 2.5);
        assert!((amplification(1.25, 1.0, 1.6) - 2.0).abs() < 1e-12);
        assert!((amplification(2.0, 1.0, 1.6) - 1.0).abs() < 1e-12);
        for corner in [1.0, 1.6] {
            let (a, b) = (
                amplification(corner - 1e-9, 1.0, 1.6),
                amplification(corner, 1.0, 1.6),
            );
            assert!((a - b).abs() < 1e-6, "jump at {corner}: {a} vs {b}");
        }
    }

    #[test]
    fn plateau_matches_the_static_coefficient_of_the_model() {
        // ZUCS/R on the plateau is 0.2160, the coefficient C of load patterns AEX/AEY.
        assert!((PLATEAU - 0.216).abs() < 5e-5);
        let s = spectrum(&SpectrumInput { g: 1.0, ..JULIACA }, &[0.0, 0.5]).unwrap();
        assert!(s.points.iter().all(|p| (p.sa - PLATEAU).abs() < 1e-12));
        let m = spectrum(&JULIACA, &[0.5]).unwrap();
        assert!((m.points[0].sa - PLATEAU * 9.80665).abs() < 1e-12); // m/s²
    }

    #[test]
    fn descending_branches_follow_tp_over_t_and_tp_tl_over_t_squared() {
        let s = spectrum(&SpectrumInput { g: 1.0, ..JULIACA }, &[1.25, 3.2]).unwrap();
        assert!((s.points[0].sa - PLATEAU / 2.5 * 2.0).abs() < 1e-12);
        assert!((s.points[1].sa - PLATEAU * 1.6 / (3.2 * 3.2)).abs() < 1e-12);
    }

    #[test]
    fn articles_are_reported_as_unverified() {
        let s = spectrum(&JULIACA, &[1.0]).unwrap();
        assert_eq!(s.norm, "E030_2018");
        assert!(s.articles.iter().all(|a| !a.verified));
    }

    #[test]
    fn invalid_input_is_refused() {
        assert!(spectrum(&SpectrumInput { r: 0.0, ..JULIACA }, &[1.0]).is_err());
        assert!(spectrum(&SpectrumInput { tl: 0.5, ..JULIACA }, &[1.0]).is_err());
        assert!(spectrum(&JULIACA, &[-1.0]).is_err());
    }

    #[test]
    fn period_grid_includes_the_corners_once() {
        let ts = periods(10.0, 0.05, 1.0, 1.6);
        assert_eq!(ts.first(), Some(&0.0));
        assert!((ts.last().unwrap() - 10.0).abs() < 1e-9);
        assert_eq!(ts.iter().filter(|t| (**t - 1.6).abs() < 1e-9).count(), 1);
        assert!(ts.windows(2).all(|w| w[0] < w[1]));
    }

    // Engineer's ESPXX.txt (Juliaca): Tp = 0.9 s, TL = 1.6 s, with the short-period branch.
    const REAL: [(f64, f64); 9] = [
        (0.0, 0.847),
        (0.09, 1.483),
        (0.18, 2.119),
        (0.5, 2.119),
        (1.0, 1.907),
        (1.2, 1.589),
        (1.6, 1.192),
        (2.0, 0.763),
        (3.0, 0.339),
    ];

    #[test]
    fn short_period_branch_reproduces_the_engineer_spectrum_file() {
        let input = SpectrumInput {
            tp: 0.9,
            tl: 1.6,
            short_period: true,
            ..JULIACA
        };
        let ts: Vec<f64> = REAL.iter().map(|p| p.0).collect();
        let s = spectrum(&input, &ts).unwrap();
        for (p, (t, sa)) in s.points.iter().zip(REAL) {
            assert!(
                (p.sa - sa).abs() < 1e-3,
                "T {t}: engine {} vs file {sa}",
                p.sa
            );
        }
        assert!((amplification_short(0.0, 0.9, 1.6) - 1.0).abs() < 1e-12);
        assert!((amplification_short(0.18, 0.9, 1.6) - 2.5).abs() < 1e-12);
    }
}
