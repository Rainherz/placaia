//! 1-D beam solver by the direct stiffness method (Euler-Bernoulli elements).
//!
//! Units: m, kN, kN/m, kN·m, MPa for the section data. Vertical load is positive downward.
//! Supports restrain the vertical displacement only (pin or roller; rotation is free). Shear
//! V(x) is positive when the left part of the beam pushes up on the cut (so a simple beam has
//! V = +wL/2 at the left end) and moment M(x) is positive when it sags.
//!
//! Section data (b, h, f'c) is carried for reporting: I = b·h³/12 and Ec = 4700·√f'c (MPa)
//! per E.060-2009, art. 8.5.5 (modulus of elasticity). The article is reported as not yet
//! checked line by line against the official text. The solver itself is deterministic: fixed
//! assembly order, Gaussian elimination with partial pivoting, no parallel reductions.

use serde::{Deserialize, Serialize};

use crate::spectrum::Article;

pub const ARTICLES: [Article; 1] = [Article {
    code: "E060_2009.8.5.5",
    description: "Módulo de elasticidad del concreto Ec = 4700·√f'c (MPa)",
    verified: false,
    reference: "E.060-2009, art. 8.5.5 (por contrastar con el texto oficial)",
}];

/// Rectangular section and concrete strength, used for EI and for reporting.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct BeamSection {
    /// Width (cm).
    pub b_cm: f64,
    /// Depth (cm).
    pub h_cm: f64,
    /// Concrete compressive strength f'c (MPa).
    pub fc_mpa: f64,
}

impl BeamSection {
    /// Gross second moment of area b·h³/12 (m⁴).
    pub fn inertia_m4(&self) -> f64 {
        let (b, h) = (self.b_cm / 100.0, self.h_cm / 100.0);
        b * h * h * h / 12.0
    }
    /// Ec = 4700·√f'c (MPa).
    pub fn ec_mpa(&self) -> f64 {
        4700.0 * self.fc_mpa.sqrt()
    }
    /// Flexural rigidity Ec·I (kN·m²); 1 MPa = 1000 kN/m².
    pub fn ei_knm2(&self) -> f64 {
        self.ec_mpa() * 1000.0 * self.inertia_m4()
    }
    fn validate(&self) -> Result<(), String> {
        let positive = [self.b_cm, self.h_cm, self.fc_mpa];
        if positive.iter().any(|v| !(v.is_finite() && *v > 0.0)) {
            return Err("b, h y f'c deben ser positivos".into());
        }
        Ok(())
    }
}

/// A value and the abscissa where it occurs.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Extreme {
    pub x: f64,
    pub value: f64,
}

/// Shear and moment at one abscissa.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Station {
    pub x: f64,
    pub shear: f64,
    pub moment: f64,
}

/// Beam model: nodes in ascending order, one element between consecutive nodes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Beam {
    /// Node abscissae (m), strictly increasing.
    pub nodes: Vec<f64>,
    /// Flexural rigidity of each element (kN·m²); `nodes.len() - 1` entries.
    pub ei: Vec<f64>,
    /// Uniform downward load of each element (kN/m); `nodes.len() - 1` entries.
    pub w: Vec<f64>,
    /// Indices of the nodes with a vertical support.
    pub supports: Vec<usize>,
}

/// One support reaction (kN, positive upward).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Reaction {
    pub node: usize,
    pub x: f64,
    pub force: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BeamSolution {
    pub reactions: Vec<Reaction>,
    /// Nodal vertical displacement (m, positive upward) and rotation (rad, counterclockwise).
    pub displacements: Vec<f64>,
    pub rotations: Vec<f64>,
    /// Shear and moment at the requested stations, in ascending abscissa.
    pub stations: Vec<Station>,
    /// Shear of largest magnitude (signed) and where it occurs.
    pub v_max: Extreme,
    /// Moment of largest magnitude (signed) and where it occurs.
    pub m_max: Extreme,
    #[serde(skip)]
    beam: Beam,
}

impl BeamSolution {
    /// Sum of the reactions (kN).
    pub fn total_reaction(&self) -> f64 {
        self.reactions.iter().map(|r| r.force).sum()
    }

    /// Vertical displacement (m, positive upward) at abscissa `x` (clamped to the beam).
    /// Hermite interpolation of the nodal values plus the fixed-end deflection of the
    /// uniform load, w·x²·(l-x)²/(24·EI), which makes the result exact inside each element.
    pub fn deflection_at(&self, x: f64) -> f64 {
        let nodes = &self.beam.nodes;
        let x = x.clamp(nodes[0], nodes[nodes.len() - 1]);
        let e = nodes.partition_point(|&n| n <= x).clamp(1, nodes.len() - 1) - 1;
        let l = nodes[e + 1] - nodes[e];
        let s = x - nodes[e];
        let xi = s / l;
        let (v1, t1) = (self.displacements[e], self.rotations[e]);
        let (v2, t2) = (self.displacements[e + 1], self.rotations[e + 1]);
        let n1 = 1.0 - 3.0 * xi * xi + 2.0 * xi * xi * xi;
        let n2 = l * (xi - 2.0 * xi * xi + xi * xi * xi);
        let n3 = 3.0 * xi * xi - 2.0 * xi * xi * xi;
        let n4 = l * (-xi * xi + xi * xi * xi);
        let load = -self.beam.w[e] * s * s * (l - s) * (l - s) / (24.0 * self.beam.ei[e]);
        n1 * v1 + n2 * t1 + n3 * v2 + n4 * t2 + load
    }
}

/// Solves the dense system `a·x = b` (row-major `n`×`n`) by Gaussian elimination with partial
/// pivoting. Returns `None` when a pivot is negligible against the matrix scale.
fn solve_dense(mut a: Vec<f64>, mut b: Vec<f64>) -> Option<Vec<f64>> {
    let n = b.len();
    let scale = (0..n).map(|i| a[i * n + i].abs()).fold(0.0, f64::max);
    for col in 0..n {
        let mut piv = col;
        for r in col + 1..n {
            if a[r * n + col].abs() > a[piv * n + col].abs() {
                piv = r;
            }
        }
        let pivot = a[piv * n + col].abs();
        if pivot.is_nan() || pivot <= 1e-12 * scale {
            return None;
        }
        if piv != col {
            for c in 0..n {
                a.swap(col * n + c, piv * n + c);
            }
            b.swap(col, piv);
        }
        for r in col + 1..n {
            let f = a[r * n + col] / a[col * n + col];
            if f != 0.0 {
                for c in col..n {
                    a[r * n + c] -= f * a[col * n + c];
                }
                b[r] -= f * b[col];
            }
        }
    }
    let mut x = vec![0.0; n];
    for r in (0..n).rev() {
        let mut s = b[r];
        for c in r + 1..n {
            s -= a[r * n + c] * x[c];
        }
        x[r] = s / a[r * n + r];
    }
    Some(x)
}

/// Euler-Bernoulli element stiffness in the order (v1, θ1, v2, θ2).
fn element_stiffness(ei: f64, l: f64) -> [[f64; 4]; 4] {
    let k = ei / (l * l * l);
    let (a, b, c) = (12.0 * k, 6.0 * k * l, 2.0 * k * l * l);
    [
        [a, b, -a, b],
        [b, 2.0 * c, -b, c],
        [-a, -b, a, -b],
        [b, c, -b, 2.0 * c],
    ]
}

/// Consistent nodal loads of a uniform downward load `w` on an element of length `l`.
fn element_loads(w: f64, l: f64) -> [f64; 4] {
    [
        -w * l / 2.0,
        -w * l * l / 12.0,
        -w * l / 2.0,
        w * l * l / 12.0,
    ]
}

/// Keeps the first of two near-equal magnitudes so that rounding noise never moves a peak.
fn better(candidate: Extreme, best: Extreme, scale: f64) -> bool {
    candidate.value.abs() > best.value.abs() + 1e-12 * scale
}

impl Beam {
    /// Prismatic beam of `length` split into `n_elements` equal elements under the uniform
    /// load `w`, simply supported at both ends.
    pub fn simply_supported(
        length: f64,
        n_elements: usize,
        ei: f64,
        w: f64,
    ) -> Result<Beam, String> {
        if !(length.is_finite() && length > 0.0) {
            return Err("la luz debe ser positiva".into());
        }
        if n_elements == 0 {
            return Err("se requiere al menos un elemento".into());
        }
        if !(ei.is_finite() && ei > 0.0) {
            return Err("EI debe ser positivo".into());
        }
        if !w.is_finite() {
            return Err("la carga debe ser finita".into());
        }
        let nodes = (0..=n_elements)
            .map(|i| {
                if i == n_elements {
                    length
                } else {
                    length * i as f64 / n_elements as f64
                }
            })
            .collect();
        Ok(Beam {
            nodes,
            ei: vec![ei; n_elements],
            w: vec![w; n_elements],
            supports: vec![0, n_elements],
        })
    }

    fn validate(&self) -> Result<(), String> {
        let n_el = self.nodes.len().saturating_sub(1);
        if n_el == 0 {
            return Err("se requieren al menos dos nodos".into());
        }
        if self.ei.len() != n_el || self.w.len() != n_el {
            return Err("ei y w deben tener un valor por elemento".into());
        }
        if self.nodes.iter().any(|x| !x.is_finite()) || self.nodes.windows(2).any(|p| p[1] <= p[0])
        {
            return Err("los nodos deben ser finitos y estrictamente crecientes".into());
        }
        if self.ei.iter().any(|v| !(v.is_finite() && *v > 0.0))
            || self.w.iter().any(|v| !v.is_finite())
        {
            return Err("EI debe ser positivo y las cargas finitas".into());
        }
        if self.supports.iter().any(|&s| s >= self.nodes.len()) {
            return Err("apoyo fuera de rango".into());
        }
        let mut sorted = self.supports.clone();
        sorted.sort_unstable();
        if sorted.windows(2).any(|p| p[0] == p[1]) {
            return Err("apoyos repetidos".into());
        }
        Ok(())
    }

    /// Solves the beam; `stations_per_element` ≥ 1 sample points per element (the last node
    /// is always included).
    pub fn solve(&self, stations_per_element: usize) -> Result<BeamSolution, String> {
        self.validate()?;
        if stations_per_element == 0 {
            return Err("se requiere al menos una estación por elemento".into());
        }
        let (nn, n_el) = (self.nodes.len(), self.nodes.len() - 1);
        let ndof = 2 * nn;
        let mut k = vec![0.0; ndof * ndof];
        let mut f = vec![0.0; ndof];
        let mut ke = Vec::with_capacity(n_el);
        let mut fe = Vec::with_capacity(n_el);
        for e in 0..n_el {
            let l = self.nodes[e + 1] - self.nodes[e];
            let (ks, fs) = (
                element_stiffness(self.ei[e], l),
                element_loads(self.w[e], l),
            );
            for i in 0..4 {
                f[2 * e + i] += fs[i];
                for j in 0..4 {
                    k[(2 * e + i) * ndof + 2 * e + j] += ks[i][j];
                }
            }
            ke.push(ks);
            fe.push(fs);
        }

        let mut supports = self.supports.clone();
        supports.sort_unstable();
        let free: Vec<usize> = (0..ndof)
            .filter(|d| d % 2 == 1 || !supports.contains(&(d / 2)))
            .collect();
        let nf = free.len();
        let mut kr = vec![0.0; nf * nf];
        for (i, &di) in free.iter().enumerate() {
            for (j, &dj) in free.iter().enumerate() {
                kr[i * nf + j] = k[di * ndof + dj];
            }
        }
        let fr: Vec<f64> = free.iter().map(|&d| f[d]).collect();
        let ur = solve_dense(kr, fr).ok_or("modelo inestable: apoyos insuficientes")?;
        let mut u = vec![0.0; ndof];
        for (&d, v) in free.iter().zip(ur) {
            u[d] = v;
        }

        let reactions = supports
            .iter()
            .map(|&s| {
                let row = 2 * s;
                let ku: f64 = (0..ndof).map(|j| k[row * ndof + j] * u[j]).sum();
                Reaction {
                    node: s,
                    x: self.nodes[s],
                    force: ku - f[row],
                }
            })
            .collect();

        // Member end forces q = k·u - f; V(x) = q0 - w·x and M(x) = -q1 + q0·x - w·x²/2 inside
        // an element (shear positive up on the left face, moment positive when sagging).
        let mut stations = Vec::new();
        let mut candidates = Vec::new();
        for e in 0..n_el {
            let l = self.nodes[e + 1] - self.nodes[e];
            let ue = [u[2 * e], u[2 * e + 1], u[2 * e + 2], u[2 * e + 3]];
            let q: Vec<f64> = (0..4)
                .map(|i| (0..4).map(|j| ke[e][i][j] * ue[j]).sum::<f64>() - fe[e][i])
                .collect();
            let w = self.w[e];
            let at = |s: f64| Station {
                x: self.nodes[e] + s,
                shear: q[0] - w * s,
                moment: -q[1] + q[0] * s - w * s * s / 2.0,
            };
            for i in 0..stations_per_element {
                let st = at(l * i as f64 / stations_per_element as f64);
                stations.push(st);
                candidates.push(st);
            }
            if e == n_el - 1 {
                let st = at(l);
                stations.push(Station {
                    x: self.nodes[nn - 1],
                    ..st
                });
                candidates.push(Station {
                    x: self.nodes[nn - 1],
                    ..st
                });
            }
            // Zero shear strictly inside the element: the moment peak is not at a station.
            if w != 0.0 {
                let s = q[0] / w;
                if s > 1e-9 * l && s < l * (1.0 - 1e-9) {
                    candidates.push(at(s));
                }
            }
        }

        let span = self.nodes[nn - 1] - self.nodes[0];
        let (mut v_max, mut m_max) = (
            Extreme {
                x: candidates[0].x,
                value: candidates[0].shear,
            },
            Extreme {
                x: candidates[0].x,
                value: candidates[0].moment,
            },
        );
        let load_scale = self.w.iter().fold(0.0_f64, |a, w| a.max(w.abs())) * span;
        let moment_scale = load_scale * span;
        for c in &candidates {
            let (v, m) = (
                Extreme {
                    x: c.x,
                    value: c.shear,
                },
                Extreme {
                    x: c.x,
                    value: c.moment,
                },
            );
            if better(v, v_max, load_scale) {
                v_max = v;
            }
            if better(m, m_max, moment_scale) {
                m_max = m;
            }
        }

        Ok(BeamSolution {
            reactions,
            displacements: (0..nn).map(|i| u[2 * i]).collect(),
            rotations: (0..nn).map(|i| u[2 * i + 1]).collect(),
            stations,
            v_max,
            m_max,
            beam: self.clone(),
        })
    }
}

/// Closed-form results of a simply supported beam under a uniform load.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct SimpleClosedForm {
    pub reaction_a: f64,
    pub reaction_b: f64,
    pub v_max: f64,
    pub m_max: f64,
    pub x_m_max: f64,
    /// Midspan deflection 5·w·L⁴/(384·EI) (m, downward magnitude).
    pub deflection_mid: f64,
}

/// wL/2, wL²/8 and 5wL⁴/(384EI) for a simply supported beam (L in m, w in kN/m, EI in kN·m²).
pub fn simple_closed_form(length: f64, w: f64, ei: f64) -> SimpleClosedForm {
    let r = w * length / 2.0;
    SimpleClosedForm {
        reaction_a: r,
        reaction_b: r,
        v_max: r,
        m_max: w * length * length / 8.0,
        x_m_max: length / 2.0,
        deflection_mid: 5.0 * w * length.powi(4) / (384.0 * ei),
    }
}

/// Input of the simply supported case reported by the validation tools.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SimpleInput {
    pub length_m: f64,
    /// Total service load including self weight (kN/m).
    pub w_kn_m: f64,
    pub section: BeamSection,
    /// Number of elements of the stiffness model (default 8).
    #[serde(default = "default_elements")]
    pub elements: usize,
}

fn default_elements() -> usize {
    8
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SimpleReport {
    pub reaction_a: f64,
    pub reaction_b: f64,
    pub v_max: Extreme,
    pub m_max: Extreme,
    /// Midspan deflection from the stiffness model (m, downward magnitude).
    pub deflection_mid: f64,
    pub inertia_m4: f64,
    pub ec_mpa: f64,
    pub ei_knm2: f64,
    pub elements: usize,
    pub closed_form: SimpleClosedForm,
    pub stations: Vec<Station>,
    pub articles: Vec<Article>,
}

/// Stiffness-method report of a simply supported beam (with the closed form beside it).
pub fn simple_report(input: &SimpleInput) -> Result<SimpleReport, String> {
    input.section.validate()?;
    let ei = input.section.ei_knm2();
    let beam = Beam::simply_supported(input.length_m, input.elements, ei, input.w_kn_m)?;
    let sol = beam.solve(4)?;
    Ok(SimpleReport {
        reaction_a: sol.reactions[0].force,
        reaction_b: sol.reactions[1].force,
        v_max: sol.v_max,
        m_max: sol.m_max,
        deflection_mid: -sol.deflection_at(input.length_m / 2.0),
        inertia_m4: input.section.inertia_m4(),
        ec_mpa: input.section.ec_mpa(),
        ei_knm2: ei,
        elements: input.elements,
        closed_form: simple_closed_form(input.length_m, input.w_kn_m, ei),
        stations: sol.stations,
        articles: ARTICLES.to_vec(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// (L m, w kN/m, b cm, h cm, f'c MPa) of the validation cases A, B and C.
    const CASES: [(f64, f64, f64, f64, f64); 3] = [
        (6.0, 25.0, 30.0, 60.0, 28.0),
        (5.0, 30.0, 25.0, 50.0, 21.0),
        (7.0, 35.0, 35.0, 70.0, 35.0),
    ];

    fn rel(a: f64, b: f64) -> f64 {
        (a - b).abs() / b.abs()
    }

    fn solve_case(c: (f64, f64, f64, f64, f64), n: usize, per_element: usize) -> BeamSolution {
        let ei = BeamSection {
            b_cm: c.2,
            h_cm: c.3,
            fc_mpa: c.4,
        }
        .ei_knm2();
        Beam::simply_supported(c.0, n, ei, c.1)
            .unwrap()
            .solve(per_element)
            .unwrap()
    }

    #[test]
    fn section_properties() {
        let s = BeamSection {
            b_cm: 30.0,
            h_cm: 60.0,
            fc_mpa: 28.0,
        };
        assert!(rel(s.inertia_m4(), 0.3 * 0.6_f64.powi(3) / 12.0) < 1e-12);
        assert!(rel(s.ec_mpa(), 4700.0 * 28.0_f64.sqrt()) < 1e-12);
        assert!(rel(s.ei_knm2(), s.ec_mpa() * 1000.0 * s.inertia_m4()) < 1e-12);
    }

    #[test]
    fn stiffness_matches_closed_form_for_cases_a_b_c() {
        // Reference values written by hand: wL/2 and wL²/8.
        let want = [(75.0, 112.5), (75.0, 93.75), (122.5, 214.375)];
        for (c, (v, m)) in CASES.iter().zip(want) {
            let sol = solve_case(*c, 8, 4);
            assert!(rel(sol.reactions[0].force, v) < 1e-9, "RA {c:?}");
            assert!(rel(sol.reactions[1].force, v) < 1e-9, "RB {c:?}");
            assert!(rel(sol.v_max.value.abs(), v) < 1e-9, "Vmax {c:?}");
            assert!(rel(sol.m_max.value, m) < 1e-9, "Mmax {c:?}");
            assert!((sol.m_max.x - c.0 / 2.0).abs() < 1e-9, "x(Mmax) {c:?}");
        }
    }

    #[test]
    fn closed_form_values() {
        let ei = BeamSection {
            b_cm: 30.0,
            h_cm: 60.0,
            fc_mpa: 28.0,
        }
        .ei_knm2();
        let cf = simple_closed_form(6.0, 25.0, ei);
        assert_eq!(cf.reaction_a, 75.0);
        assert_eq!(cf.reaction_b, 75.0);
        assert_eq!(cf.v_max, 75.0);
        assert_eq!(cf.m_max, 112.5);
        assert_eq!(cf.x_m_max, 3.0);
        assert!(
            rel(
                cf.deflection_mid,
                5.0 * 25.0 * 6.0_f64.powi(4) / (384.0 * ei)
            ) < 1e-12
        );
    }

    #[test]
    fn equilibrium_sum_of_reactions_equals_total_load() {
        for c in CASES {
            let sol = solve_case(c, 6, 2);
            assert!(rel(sol.total_reaction(), c.0 * c.1) < 1e-12);
        }
    }

    #[test]
    fn symmetry_of_reactions_and_antisymmetry_of_shear() {
        let sol = solve_case(CASES[0], 8, 4);
        assert!((sol.reactions[0].force - sol.reactions[1].force).abs() < 1e-9);
        let n = sol.stations.len();
        for i in 0..n {
            let (a, b) = (sol.stations[i], sol.stations[n - 1 - i]);
            assert!((a.x + b.x - 6.0).abs() < 1e-12);
            assert!((a.shear + b.shear).abs() < 1e-9, "shear at {}", a.x);
            assert!((a.moment - b.moment).abs() < 1e-9, "moment at {}", a.x);
        }
    }

    #[test]
    fn mesh_independence() {
        for c in CASES {
            let (ra, m) = (c.1 * c.0 / 2.0, c.1 * c.0 * c.0 / 8.0);
            for n in [1, 2, 3, 5, 8, 16, 33] {
                let sol = solve_case(c, n, 3);
                assert!(rel(sol.reactions[0].force, ra) < 1e-9, "n={n}");
                assert!(rel(sol.m_max.value, m) < 1e-9, "n={n}");
                assert!((sol.m_max.x - c.0 / 2.0).abs() < 1e-9, "n={n}");
            }
        }
    }

    #[test]
    fn midspan_deflection_matches_closed_form_for_any_mesh() {
        for c in CASES {
            let ei = BeamSection {
                b_cm: c.2,
                h_cm: c.3,
                fc_mpa: c.4,
            }
            .ei_knm2();
            let cf = simple_closed_form(c.0, c.1, ei);
            for n in [1, 4, 7] {
                let sol = solve_case(c, n, 1);
                assert!(
                    rel(-sol.deflection_at(c.0 / 2.0), cf.deflection_mid) < 1e-9,
                    "n={n}"
                );
            }
        }
    }

    #[test]
    fn moment_at_stations_follows_wx_l_minus_x_over_2() {
        let sol = solve_case(CASES[1], 5, 3);
        for s in &sol.stations {
            let m = 30.0 * s.x * (5.0 - s.x) / 2.0;
            let v = 30.0 * (2.5 - s.x);
            assert!((s.moment - m).abs() < 1e-9, "M({})", s.x);
            assert!((s.shear - v).abs() < 1e-9, "V({})", s.x);
        }
    }

    #[test]
    fn continuous_two_span_beam_has_the_three_moment_reactions() {
        // Two equal spans L under w: R_end = 3wL/8 and R_mid = 10wL/8, M_mid = -wL²/8.
        let (l, w) = (4.0, 20.0);
        let beam = Beam {
            nodes: vec![0.0, 2.0, 4.0, 6.0, 8.0],
            ei: vec![5.0e4; 4],
            w: vec![w; 4],
            supports: vec![0, 2, 4],
        };
        let sol = beam.solve(2).unwrap();
        assert!(rel(sol.reactions[0].force, 3.0 * w * l / 8.0) < 1e-9);
        assert!(rel(sol.reactions[1].force, 10.0 * w * l / 8.0) < 1e-9);
        assert!(rel(sol.reactions[2].force, 3.0 * w * l / 8.0) < 1e-9);
        assert!(rel(sol.m_max.value.abs(), w * l * l / 8.0) < 1e-9);
        assert!((sol.m_max.x - l).abs() < 1e-9);
        assert!(sol.m_max.value < 0.0);
    }

    #[test]
    fn solution_is_bit_for_bit_repeatable() {
        let a = solve_case(CASES[2], 12, 3);
        let b = solve_case(CASES[2], 12, 3);
        assert_eq!(
            serde_json::to_string(&a).unwrap(),
            serde_json::to_string(&b).unwrap()
        );
    }

    #[test]
    fn invalid_models_are_rejected() {
        assert!(Beam::simply_supported(0.0, 4, 1.0e4, 10.0).is_err());
        assert!(Beam::simply_supported(5.0, 0, 1.0e4, 10.0).is_err());
        assert!(Beam::simply_supported(5.0, 4, -1.0, 10.0).is_err());
        let one_support = Beam {
            nodes: vec![0.0, 1.0],
            ei: vec![1.0e4],
            w: vec![1.0],
            supports: vec![0],
        };
        assert!(one_support.solve(1).unwrap_err().contains("inestable"));
        let unsorted = Beam {
            nodes: vec![0.0, 0.0],
            ei: vec![1.0e4],
            w: vec![1.0],
            supports: vec![0, 1],
        };
        assert!(unsorted.solve(1).is_err());
        let bad_support = Beam {
            nodes: vec![0.0, 1.0],
            ei: vec![1.0e4],
            w: vec![1.0],
            supports: vec![0, 5],
        };
        assert!(bad_support.solve(1).is_err());
    }

    #[test]
    fn simple_report_for_case_a() {
        let input = SimpleInput {
            length_m: 6.0,
            w_kn_m: 25.0,
            section: BeamSection {
                b_cm: 30.0,
                h_cm: 60.0,
                fc_mpa: 28.0,
            },
            elements: 8,
        };
        let r = simple_report(&input).unwrap();
        assert!(rel(r.reaction_a, 75.0) < 1e-9);
        assert!(rel(r.m_max.value, 112.5) < 1e-9);
        assert!(rel(r.deflection_mid, r.closed_form.deflection_mid) < 1e-9);
        assert!(r.articles.iter().all(|a| !a.verified));
        assert!(!r.articles.is_empty());
    }

    #[test]
    fn articles_are_not_verified() {
        assert!(ARTICLES.iter().all(|a| !a.verified));
    }
}
