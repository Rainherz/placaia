//! Need and extent of special boundary elements, E.060 21.9.7, along the wall length (strong axis).
//! Follows the office template procedure, with c from strain compatibility on the real section.

use serde::{Deserialize, Serialize};

use crate::check::{PierForce, SignConvention};
use crate::confinement::{EndDetail, end_detail};
use crate::criterio::{self, Advertencia, Criterio};
use crate::interaction::Axis;
pub use crate::interaction::{End, neutral_axis_depth};
use crate::section::{Material, Section};

/// Inputs that come from the engineer's model, not from the section.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct BoundaryInput {
    /// Design displacement at the top of the wall, δu (cm).
    pub delta_u: f64,
    /// Total wall height, hm (m).
    pub hm: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EndCheck {
    pub end: End,
    /// Largest neutral-axis depth with this end compressed (cm).
    pub c_max: f64,
    pub governing: Option<String>,
    pub c_limit: f64,
    pub needs_by_displacement: bool,
    /// Largest extreme-fibre compressive stress, gross section, linear elastic (kg/cm²).
    pub stress_max: f64,
    pub needs_by_stress: bool,
    /// Horizontal extent of the boundary element from the compressed edge (cm).
    pub length: f64,
    /// Longitudinal steel ratio within 0.15·lm of this end.
    pub rho_end: f64,
    pub rho_ok: bool,
    /// A special boundary element is needed here (by displacement or by stress).
    pub needs_special: bool,
    /// Transverse reinforcement this end gets: special where one is needed, otherwise ordinary ties
    /// or nothing by the longitudinal ratio at the end (rule in `confinement::end_detail`).
    pub detail: EndDetail,
    /// 2.8/fy (fy in MPa): the ratio above which an end without a special element gets ordinary ties.
    pub rho_limit: f64,
    /// Largest tie spacing (cm) when `detail` is ordinary.
    pub tie_spacing_max: Option<f64>,
    /// Rules the end was checked with.
    pub criterio: Criterio,
    /// Length before adopting a constructive value (cm): `length` is this one under E.060 and its
    /// round-up to 5 cm under the engineer's criterion.
    pub length_initial: f64,
    /// Largest depth by strain compatibility on the real section (cm), the E.060 reference: equal
    /// to `c_max` under E.060 and shown beside the engineer's `c_max` under the criterion.
    pub c_max_strain: f64,
    /// Pending points, E.060 differences and notes of the criterion (empty under E.060).
    pub advertencias: Vec<Advertencia>,
}

/// c_lim = lm / (600 · δu/hm), with δu/hm not less than 0.005. lm and δu in cm, hm in m.
pub fn c_limit(lm: f64, delta_u: f64, hm: f64) -> f64 {
    lm / (600.0 * (delta_u / (hm * 100.0)).max(0.005))
}

/// Boundary element length: max(c − 0.1·lm, c/2).
pub fn boundary_length(c: f64, lm: f64) -> f64 {
    (c - 0.1 * lm).max(c / 2.0)
}

pub fn check_boundaries(
    sec: &Section,
    mat: &Material,
    forces: &[PierForce],
    sign: SignConvention,
    input: &BoundaryInput,
) -> Vec<EndCheck> {
    check_boundaries_with(sec, mat, forces, sign, input, Criterio::E060)
}

/// Boundary-element check under the chosen profile. Under `Criterio::Ingeniero` the neutral-axis
/// depth is the engineer's closed form (CRIT-01-§2) with the steel inside 0.15·Lm of each end as
/// the assumed core and the web steel between those zones as ρv; the length is rounded up to 5 cm
/// (CRIT-01-§4). The need by stress, the edge ratio and the end detail are the same.
pub fn check_boundaries_with(
    sec: &Section,
    mat: &Material,
    forces: &[PierForce],
    sign: SignConvention,
    input: &BoundaryInput,
    criterio: Criterio,
) -> Vec<EndCheck> {
    let axis = Axis::Strong;
    let props = sec.props();
    let (lo, hi) = axis.extents(sec);
    let lm = hi - lo;
    let inertia = sec.inertia(true);
    let k = match sign {
        SignConvention::AsExported => 1.0,
        SignConvention::Inverted => -1.0,
    };
    let c_lim = c_limit(lm, input.delta_u, input.hm);
    let zone = 0.15 * lm;
    let rho_min = crate::confinement::rho_min_end(mat);
    let web = sec.web_thickness();
    let ingeniero = criterio.is_ingeniero();
    // Steel assumed in the cores (inside 0.15·Lm of each end) and the web ratio between them.
    let zone_steel = |end: End| -> f64 {
        sec.bars
            .iter()
            .filter(|b| match end {
                End::Low => b.y - lo <= zone,
                End::High => hi - b.y <= zone,
            })
            .map(|b| b.area)
            .sum()
    };
    let web_span = lm - 2.0 * zone;
    let web_steel: f64 = sec
        .bars
        .iter()
        .filter(|b| b.y - lo > zone && hi - b.y > zone)
        .map(|b| b.area)
        .sum();
    let rho_v = if web_span > 0.0 && web > 0.0 {
        web_steel / (web * web_span)
    } else {
        0.0
    };

    [End::Low, End::High]
        .into_iter()
        .map(|end| {
            let (mut c_max, mut governing, mut stress_max) = (0.0, None, 0.0_f64);
            let mut c_strain_max = 0.0_f64;
            let other = match end {
                End::Low => End::High,
                End::High => End::Low,
            };
            let fibre = match end {
                End::Low => props.cy - lo,
                End::High => hi - props.cy,
            };
            for f in forces {
                let (pu, mu) = (-f.p, k * f.m3);
                if End::for_moment(mu) != end {
                    continue;
                }
                let sigma = pu * 1000.0 / props.area + mu.abs() * 1e5 * fibre / inertia;
                stress_max = stress_max.max(sigma);
                let c_strain = neutral_axis_depth(sec, mat, axis, end, pu);
                if let Some(c) = c_strain {
                    c_strain_max = c_strain_max.max(c);
                }
                let c = if ingeniero {
                    Some(criterio::eje_neutro_c(&criterio::EjeNeutroIn {
                        pu,
                        as_tension: zone_steel(other),
                        as_compresion: zone_steel(end),
                        rho_v,
                        em: web,
                        lm,
                        fc: mat.fc,
                        fy: mat.fy,
                    }))
                } else {
                    c_strain
                };
                if let Some(c) = c
                    && c > c_max
                {
                    c_max = c;
                    governing = Some(format!("{} {} {}", f.story, f.combo, f.location));
                }
            }
            let steel: f64 = sec
                .bars
                .iter()
                .filter(|b| match end {
                    End::Low => b.y - lo <= zone,
                    End::High => hi - b.y <= zone,
                })
                .map(|b| b.area)
                .sum();
            let rho_end = steel / (web * zone);
            let needs_special = c_max >= c_lim || stress_max >= 0.2 * mat.fc;
            let tie = end_detail(needs_special, rho_end, mat);
            let length_initial = if ingeniero {
                criterio::leb_inicial(c_max, lm)
            } else {
                boundary_length(c_max, lm)
            };
            let length = if ingeniero {
                criterio::leb_adoptada(length_initial)
            } else {
                length_initial
            };
            let mut advertencias = Vec::new();
            if ingeniero {
                if governing.is_some() {
                    advertencias.push(Advertencia::pendiente(
                        "CRIT-01-§1.combinacion-critica",
                        "La hoja elige a mano la combinación crítica; se tomó la de mayor c de las dadas en este extremo.",
                    ));
                }
                advertencias.push(Advertencia::pendiente(
                    "CRIT-01-§2",
                    "As y A's de la fórmula de c son el acero supuesto del núcleo: se tomó el acero dentro de 0.15·Lm de cada extremo, y ρv es el del alma entre esas zonas.",
                ));
                if (c_max >= c_lim) != (stress_max >= 0.2 * mat.fc) {
                    advertencias.push(Advertencia::pendiente(
                        "CRIT-01-§3.uno-basta",
                        "Un criterio pide elemento de borde y el otro no: se asumió que basta uno (en el ejemplo de la hoja se colocó núcleo con uno solo).",
                    ));
                }
                advertencias.push(Advertencia::pendiente(
                    "CRIT-01-§4.leb-adoptada",
                    format!(
                        "Longitud inicial {length_initial:.1} cm; la hoja adopta el valor a mano, aquí se propone Leb ≥ inicial redondeada hacia arriba a 5 cm ({length:.0} cm)."
                    ),
                ));
                if c_strain_max >= c_lim && c_max < c_lim {
                    advertencias.push(Advertencia::e060(
                        "CRIT-01-§2",
                        "E060_2009.21.9.7",
                        format!(
                            "La c de la fórmula del ingeniero ({c_max:.1} cm) queda bajo c_lim ({c_lim:.1} cm) pero la compatibilidad de deformaciones sobre la sección real da {c_strain_max:.1} cm: E.060 pediría elemento de borde por desplazamiento."
                        ),
                    ));
                }
            }
            EndCheck {
                end,
                c_max,
                governing,
                c_limit: c_lim,
                needs_by_displacement: c_max >= c_lim,
                stress_max,
                needs_by_stress: stress_max >= 0.2 * mat.fc,
                length,
                rho_end,
                rho_ok: rho_end >= rho_min,
                needs_special,
                detail: tie.detail,
                rho_limit: tie.rho_limit,
                tie_spacing_max: tie.tie_spacing_max,
                criterio,
                length_initial,
                c_max_strain: if ingeniero { c_strain_max } else { c_max },
                advertencias,
            }
        })
        .collect()
}
