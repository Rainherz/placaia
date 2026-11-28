//! Engineer's design criterion (`CriterioIngeniero`): the wall-design rules of the engineer's
//! repository Proyecto_BIM, `HACKATHON/criterios/` (files 00 to 04), selectable per design next to
//! the E.060 profile that the engine applied until now.
//!
//! The rules are facts about how the engineer designs (formulas and parameters); this module
//! restates them in its own words and code. Nothing here is checked against the official norm and
//! nothing is confirmed by the engineer yet: every criterion is registered with `verified: false`
//! and the reference `Proyecto_BIM HACKATHON/criterios/<file> §<section> — pendiente de confirmar
//! por el ingeniero`, together with its status in the source (transcribed and pending confirmation,
//! `⚠ VERIFICAR`, or `PENDIENTE`).
//!
//! Where a rule is incomplete or ambiguous in the source, the engine either keeps the E.060
//! behaviour or applies the documented default and says so in an [`Advertencia`] of kind
//! `Pendiente`; where the engineer's rule is less strict than a code-mandated limit it is applied
//! all the same and an [`Advertencia`] of kind `E060` names the E.060 article.
//!
//! Units follow the rest of the crate: cm, kg/cm², tonf, tonf·m.

use serde::{Deserialize, Serialize};

use crate::check::PierForce;

/// Which set of rules a design applies.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Criterio {
    /// The engineer's criterion (Proyecto_BIM). The product default.
    #[default]
    Ingeniero,
    /// The behaviour the engine had before the criterion existed (E.060 as implemented).
    E060,
}

impl Criterio {
    pub fn parse(text: &str) -> Result<Criterio, String> {
        match text.trim().to_lowercase().as_str() {
            "ingeniero" => Ok(Criterio::Ingeniero),
            "e060" => Ok(Criterio::E060),
            other => Err(format!(
                "criterio desconocido {other:?}: usa \"ingeniero\" o \"e060\""
            )),
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Criterio::Ingeniero => "ingeniero",
            Criterio::E060 => "e060",
        }
    }

    pub fn is_ingeniero(self) -> bool {
        self == Criterio::Ingeniero
    }
}

// ---------------------------------------------------------------- warnings

/// Why a warning is raised.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TipoAdvertencia {
    /// The source leaves the point open (`⚠ VERIFICAR` / `PENDIENTE`): the engine says which
    /// default it used instead of assuming silently.
    Pendiente,
    /// The engineer's rule is less strict than a code-mandated limit; it was applied (user
    /// decision) and the E.060 article is named so the engineer sees it.
    E060,
    /// A difference worth showing that needs no decision.
    Info,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Advertencia {
    /// Criterion id that raised it (e.g. `CRIT-03-§1.2-2`).
    pub criterio: &'static str,
    pub tipo: TipoAdvertencia,
    /// E.060 article code (registry code, e.g. `E060_2009.11.10.7`) for `E060` warnings.
    pub articulo: Option<&'static str>,
    pub mensaje: String,
}

impl Advertencia {
    pub fn pendiente(criterio: &'static str, mensaje: impl Into<String>) -> Self {
        Advertencia {
            criterio,
            tipo: TipoAdvertencia::Pendiente,
            articulo: None,
            mensaje: mensaje.into(),
        }
    }

    pub fn e060(criterio: &'static str, articulo: &'static str, mensaje: impl Into<String>) -> Self {
        Advertencia {
            criterio,
            tipo: TipoAdvertencia::E060,
            articulo: Some(articulo),
            mensaje: mensaje.into(),
        }
    }

    pub fn info(criterio: &'static str, mensaje: impl Into<String>) -> Self {
        Advertencia {
            criterio,
            tipo: TipoAdvertencia::Info,
            articulo: None,
            mensaje: mensaje.into(),
        }
    }
}

// ---------------------------------------------------------------- registry

/// Status of a rule in the engineer's repository.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EstadoFuente {
    /// Transcribed from the engineer's Excel formulas; the file asks the engineer to confirm it.
    PendienteDeConfirmar,
    /// Marked `⚠ VERIFICAR` in the source.
    Verificar,
    /// Marked `PENDIENTE` / not covered by the source.
    Pendiente,
}

impl EstadoFuente {
    pub fn label(self) -> &'static str {
        match self {
            EstadoFuente::PendienteDeConfirmar => "pendiente de confirmar",
            EstadoFuente::Verificar => "⚠ VERIFICAR",
            EstadoFuente::Pendiente => "PENDIENTE",
        }
    }
}

/// One criterion of the engineer, traceable like an article.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CriterioRef {
    pub id: &'static str,
    /// Engine module that applies it (`shear`, `boundary`, `confinement`, `web`, `rebar`,
    /// `forces`, `predim_nucleo`, `interaction`, `adapter`).
    pub modulo: &'static str,
    pub descripcion: &'static str,
    pub formula: &'static str,
    /// Source file and section, e.g. `03_acero_transversal.md §1`.
    pub fuente: &'static str,
    pub estado: EstadoFuente,
    /// The engine applies the rule (otherwise it is only listed as pending).
    pub implementado: bool,
    pub verificado: bool,
    pub referencia: &'static str,
}

macro_rules! crit {
    ($id:expr, $modulo:expr, $file:expr, $sec:expr, $estado:expr, $impl:expr, $desc:expr, $formula:expr) => {
        CriterioRef {
            id: $id,
            modulo: $modulo,
            descripcion: $desc,
            formula: $formula,
            fuente: concat!($file, " §", $sec),
            estado: $estado,
            implementado: $impl,
            verificado: false,
            referencia: concat!(
                "Proyecto_BIM HACKATHON/criterios/",
                $file,
                " §",
                $sec,
                " — pendiente de confirmar por el ingeniero"
            ),
        }
    };
}

use EstadoFuente::{Pendiente as P, PendienteDeConfirmar as T, Verificar as V};


/// Every criterion of the source, applied or pending, in a fixed order (deterministic output).
pub fn registry() -> Vec<CriterioRef> {
    vec![
        // ---- 00 generales
        crit!("CRIT-00-§3.beta1", "section", "00_generales.md", "3", T, true,
            "β1 del bloque de esfuerzos: 0.85 hasta f'c 280, 0.65 desde 560, lineal entre ambos",
            "β1 = 0.85 − 0.05·(f'c − 280)/70, entre 0.65 y 0.85"),
        crit!("CRIT-00-§3.phi", "interaction", "00_generales.md", "3", V, false,
            "Øf = 0.9 y Øc = 0.85 aparecen en la hoja pero ninguna fórmula los usa",
            "—"),
        crit!("CRIT-00-§4.areas", "rebar", "00_generales.md", "4", T, true,
            "Tabla de áreas de barras: redondeada en el predimensionamiento (hoja PRE) y π·d²/4 en la verificación final y el corte (hoja DIS)",
            "predim: 3/8\"=0.71, 1/2\"=1.27, 5/8\"=1.99, 3/4\"=2.85, 1\"=5.10 cm²; final: π·d²/4"),
        crit!("CRIT-00-§4.espaciamientos", "rebar", "00_generales.md", "4", T, true,
            "Espaciamientos estándar de barras",
            "7.5, 10, 12.5, 15, 17.5, 20, 22.5, 25 cm"),
        crit!("CRIT-00-§5.recubrimiento", "rebar", "00_generales.md", "5", T, true,
            "Recubrimiento de la hoja de diseño",
            "rec = 5 cm"),
        crit!("CRIT-00-§5.offsets", "adapter", "00_generales.md", "5", V, false,
            "Offsets de dibujo 0.05 y 0.03 m en AutoCAD: no se sabe qué representa cada uno",
            "—"),
        crit!("CRIT-00-§6.combinaciones", "forces", "00_generales.md", "6", T, true,
            "Combinaciones de diseño (COMB 1 a 9): se exponen como datos; el diseño usa las combinaciones que el ingeniero elige en ETABS",
            "1.4CM+1.7CV; 1.25(CM+CV)±S; 0.9CM±S"),
        crit!("CRIT-00-§6.signos", "forces", "00_generales.md", "6", V, true,
            "Signos: P de ETABS es negativa en compresión (se invierte) y el signo de M2/M3 lo elige el ingeniero; mientras no lo confirme se diseña con ambos",
            "P = −P_ETABS"),
        crit!("CRIT-00-§6.redundante", "forces", "00_generales.md", "6", T, true,
            "Placa redundante: todas las fuerzas (P, M, V) se multiplican por 1.25",
            "F' = 1.25·F si redundante"),
        crit!("CRIT-00-§7.redondeo", "rebar", "00_generales.md", "7", T, true,
            "Un espaciamiento calculado se redondea hacia abajo al valor de la lista estándar",
            "18.93 → 17.5 cm"),
        // ---- 01 predimensionamiento de núcleos
        crit!("CRIT-01-§1.combinacion-critica", "boundary", "01_predimensionamiento_nucleos.md", "1", V, true,
            "La hoja elige a mano la combinación crítica; el motor toma, en cada extremo, la de mayor c",
            "c = max sobre combinaciones"),
        crit!("CRIT-01-§2", "boundary", "01_predimensionamiento_nucleos.md", "2", T, true,
            "Profundidad del eje neutro c por equilibrio simplificado con el acero supuesto del núcleo (la c de ETABS no se usa)",
            "c = [Pu·1000 + As·fy + ρv·em·Lm·fy − A's·fy] / [0.85·f'c·em·β1 + 2·ρv·em·fy]"),
        crit!("CRIT-01-§3a", "boundary", "01_predimensionamiento_nucleos.md", "3", T, true,
            "Necesidad de elemento de borde por desplazamiento",
            "c_lim = Lm / (600·max(0.005, δu/(Hm·100))); necesita si c ≥ c_lim"),
        crit!("CRIT-01-§3b", "boundary", "01_predimensionamiento_nucleos.md", "3", T, true,
            "Necesidad de elemento de borde por esfuerzos (el motor calcula σ elástico de la sección bruta en lugar de leerlo del reporte de ETABS)",
            "necesita si σ ≥ 0.2·f'c"),
        crit!("CRIT-01-§3.uno-basta", "boundary", "01_predimensionamiento_nucleos.md", "3", V, true,
            "Si basta uno de los dos criterios para colocar núcleo confinado: se asume que sí (en el ejemplo de la hoja se colocó con uno solo)",
            "necesita = por desplazamiento OR por esfuerzos"),
        crit!("CRIT-01-§4.leb-inicial", "boundary", "01_predimensionamiento_nucleos.md", "4", T, true,
            "Longitud inicial del elemento de borde",
            "Leb_i = max(c/2, c − 0.1·Lm)"),
        crit!("CRIT-01-§4.leb-adoptada", "boundary", "01_predimensionamiento_nucleos.md", "4", V, true,
            "Longitud adoptada: la hoja la ingresa a mano; hasta que se aclare se propone Leb ≥ Leb_i redondeada hacia arriba a múltiplo de 5 cm",
            "Leb = ceil5(Leb_i)"),
        // ---- 02 acero longitudinal
        crit!("CRIT-02-§1.as-ext", "predim_nucleo", "02_acero_longitudinal.md", "1", T, true,
            "Acero estimado en los extremos del muro",
            "As_ext = (ρreq − ρmin)·em·Lm / 2"),
        crit!("CRIT-02-§1.arreglo", "predim_nucleo", "02_acero_longitudinal.md", "1", V, true,
            "Elección del arreglo de barras del núcleo: la hoja lista 13 arreglos; se propone el de menor área que cumple As_ext",
            "menor área ≥ As_ext"),
        crit!("CRIT-02-§2", "predim_nucleo", "02_acero_longitudinal.md", "2", T, true,
            "Acero vertical del alma con cuantía mínima fija 0.0025",
            "As_alma = 0.0025·100·em; s = Ab·capas·100/As_alma; ρv = capas·Ab/(s·em)"),
        crit!("CRIT-02-§2.s-final", "predim_nucleo", "02_acero_longitudinal.md", "2", V, true,
            "Espaciamiento final del alma: se toma el valor de la lista estándar menor o igual al calculado",
            "s_final = floor_lista(s_inicial)"),
        crit!("CRIT-02-§3", "boundary", "02_acero_longitudinal.md", "3", T, true,
            "Cuantía mínima en los bordes sobre la zona 0.15·Lm",
            "ρ_borde = As_borde / (em·0.15·Lm) ≥ 1.6·√f'c / fy"),
        crit!("CRIT-02-§4.orden", "adapter", "02_acero_longitudinal.md", "4", T, false,
            "Orden de distribución en AutoCAD: esquinas, núcleos y alma centrada (lo hace el adaptador de sección, no el motor)",
            "—"),
        crit!("CRIT-02-§4.15cm", "confinement", "02_acero_longitudinal.md", "4", T, true,
            "Separación libre máxima de 15 cm entre barras longitudinales sujetas por estribo o gancho (a lo largo del muro)",
            "c/c entre barras sujetas ≤ 15 + db"),
        crit!("CRIT-02-§5.phi", "interaction", "02_acero_longitudinal.md", "5", V, false,
            "φ escalonado (0.75 en compresión, 0.9 en tracción) de la hoja de verificación: sin confirmación el motor conserva φ de E.060 9.3.2",
            "φ = 0.75 si P>0; 0.9 si P≤0"),
        crit!("CRIT-02-§5.demandas", "interaction", "02_acero_longitudinal.md", "5", V, false,
            "Qué momento va con qué curva (0° / 90°) depende de la orientación del eje local 2",
            "—"),
        crit!("CRIT-02-§5.aceptacion", "interaction", "02_acero_longitudinal.md", "5", T, true,
            "Todos los puntos (Pu, Mu) dentro de la curva de diseño a 0° y 90°",
            "D/C ≤ 1 en ambos ejes"),
        crit!("CRIT-02-§5.nivel", "interaction", "02_acero_longitudinal.md", "5", V, false,
            "Qué nivel se verifica (cada cambio de armado o solo el crítico): lo decide el ingeniero",
            "—"),
        crit!("CRIT-02-§6.iteracion", "interaction", "02_acero_longitudinal.md", "6", T, false,
            "Cómo iterar si no cumple (aumentar diámetros, reducir s, barras puntuales): cada iteración es una propuesta",
            "—"),
        crit!("CRIT-02-§7", "adapter", "02_acero_longitudinal.md", "7", P, false,
            "Variación en altura, empalmes y anclajes: sin criterio en el repositorio",
            "—"),
        // ---- 03 acero transversal
        crit!("CRIT-03-§1.2-2", "shear", "03_acero_transversal.md", "1", T, true,
            "Diseño por cortante en el plano del muro (dirección 2-2): Vu amplificado, Vc, Vs, Av y s",
            "Vu_d = Vu·min(Mn/Mua, R); Vc = 0.53·√f'c·b·d/1000; Vs = Vu_d/0.85 − Vc; s = Av·fy·d/(Vs·1000); b = em, d = 0.8·Lm"),
        crit!("CRIT-03-§1.3-3", "shear", "03_acero_transversal.md", "1", V, false,
            "Dirección 3-3 (fuera del plano, b = Lm y d a mano): no se sabe si diseñar el alma también fuera del plano; no se aplica",
            "mismas fórmulas con b = Lm, d = espesor − rec"),
        crit!("CRIT-03-§1.no-verifica", "shear", "03_acero_transversal.md", "1", P, false,
            "La hoja no verifica límite de Vn, cuantía horizontal mínima ni espaciamiento máximo: el motor los reporta contra E.060 como advertencia",
            "—"),
        crit!("CRIT-03-§1.vs-cero", "shear", "03_acero_transversal.md", "1", P, true,
            "Si Vs ≤ 0 la fórmula da s negativo: el criterio no dice qué hacer; se reporta el tope de la lista con una advertencia",
            "s = 25 cm si Vs ≤ 0"),
        crit!("CRIT-03-§1.s-final", "shear", "03_acero_transversal.md", "1", V, true,
            "Paso de s calculado a espaciamiento final: se redondea hacia abajo en la lista 7.5–25 cm",
            "s = floor_lista(s_calc)"),
        crit!("CRIT-03-§1.mua", "shear", "03_acero_transversal.md", "1", V, false,
            "Si Mua es el de la combinación que da Vu o el máximo: lo decide el ingeniero (opción mua_at)",
            "—"),
        crit!("CRIT-03-§2.hx", "confinement", "03_acero_transversal.md", "2", T, true,
            "Separación horizontal máxima entre barras restringidas del núcleo",
            "hx_max = min(2·b/3, 35) cm"),
        crit!("CRIT-03-§2.so-smax", "confinement", "03_acero_transversal.md", "2", T, true,
            "Espaciamiento vertical de estribos, sin acotar so a 10–15 cm",
            "so = 10 + (35 − hx)/3; s_max = min(6·db, b/3, so)"),
        crit!("CRIT-03-§2.ash", "confinement", "03_acero_transversal.md", "2", T, true,
            "Área de estribos del núcleo en cada dirección",
            "Av1 = 0.3·(Ag/Ach − 1)·(f'c/fy)·s·bc; Av2 = 0.09·s·bc·f'c/fy; Av ≥ max(Av1, Av2)"),
        crit!("CRIT-03-§2.bc-hc", "confinement", "03_acero_transversal.md", "2", V, true,
            "bc = b − 4 y hc = h − 4 (2 cm de recubrimiento al estribo por lado)",
            "bc = b − 4; hc = h − 4"),
        crit!("CRIT-03-§3.notacion", "adapter", "03_acero_transversal.md", "3", T, true,
            "Notación en el plano",
            "1Ø1/2\"@0.175; 1Ø3/8\"@0.20; 16Ø3/4\"; 1 []Ø3/8\"@.10; ganchos Ø3/8\"@.30"),
        // ---- 04 placas irregulares
        crit!("CRIT-04-§1.tramos", "adapter", "04_placas_irregulares.md", "1", P, false,
            "Predimensionamiento tramo por tramo de placas irregulares (L, T, C, E): el motor verifica la sección completa, no cada tramo aislado",
            "—"),
        crit!("CRIT-04-§1.retorno", "adapter", "04_placas_irregulares.md", "1", V, false,
            "Retorno de 40 cm del ala al aislar un tramo: no se sabe si sale del núcleo de esquina o es regla fija",
            "—"),
        crit!("CRIT-04-§1.seccion-completa", "interaction", "04_placas_irregulares.md", "1", T, true,
            "Verificar la sección compuesta completa con las fuerzas del pier unificado",
            "verificación P-M de la sección completa"),
        crit!("CRIT-04-§2.eje2", "adapter", "04_placas_irregulares.md", "2", T, true,
            "El eje local 2 del pier debe apuntar a +Y de la sección (se rota si apunta a +X)",
            "y de la sección = eje local 2"),
        crit!("CRIT-04-§2.curva-momento", "interaction", "04_placas_irregulares.md", "2", V, false,
            "Qué curva (0° o 90°) se compara con M2 y cuál con M3",
            "—"),
        crit!("CRIT-04-§2.giro", "interaction", "04_placas_irregulares.md", "2", V, false,
            "Si el sentido de giro importa en secciones asimétricas (L)",
            "—"),
    ]
}

/// Criteria the engine applies in one module for a profile (empty for `E060`).
pub fn for_module(module: &str, criterio: Criterio) -> Vec<CriterioRef> {
    if !criterio.is_ingeniero() {
        return Vec::new();
    }
    registry()
        .into_iter()
        .filter(|c| c.implementado && c.modulo == module)
        .collect()
}

/// Criteria of a module that stay open in the source (not applied): the standing pending list a
/// result carries so the engineer sees what the engine did not decide.
pub fn pendientes(module: &str, criterio: Criterio) -> Vec<CriterioRef> {
    if !criterio.is_ingeniero() {
        return Vec::new();
    }
    registry()
        .into_iter()
        .filter(|c| !c.implementado && c.modulo == module)
        .collect()
}

pub fn find(id: &str) -> Option<CriterioRef> {
    registry().into_iter().find(|c| c.id == id)
}

// ---------------------------------------------------------------- 00: parameters

/// CRIT-00-§5: concrete cover of the design sheet (cm).
pub const RECUBRIMIENTO_CM: f64 = 5.0;

/// CRIT-00-§4: standard bar spacings (cm).
pub const ESPACIAMIENTOS_CM: [f64; 8] = [7.5, 10.0, 12.5, 15.0, 17.5, 20.0, 22.5, 25.0];

/// CRIT-00-§6: factor on every force of a redundant wall.
pub const FACTOR_REDUNDANTE: f64 = 1.25;

/// CRIT-00-§3.beta1 is the engine's own `section::beta1`: the engineer's 0.85 / 0.65 / linear
/// rule coincides with it.
pub use crate::section::beta1;

/// Stage of the design that selects the bar-area table (CRIT-00-§4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Etapa {
    /// Predimensioning sheet: rounded areas.
    Predim,
    /// Final verification and shear: π·d²/4.
    Final,
}

/// Bars of the engineer's table: designation, diameter (cm) and rounded predimensioning area (cm²).
pub const BARRAS: [(&str, f64, f64); 8] = [
    ("1/4\"", 0.635, 0.32),
    ("8mm", 0.80, 0.50),
    ("3/8\"", 0.9525, 0.71),
    ("12mm", 1.20, 1.13),
    ("1/2\"", 1.27, 1.27),
    ("5/8\"", 1.5875, 1.99),
    ("3/4\"", 1.905, 2.85),
    ("1\"", 2.54, 5.10),
];

/// Area (cm²) of a bar of the engineer's table, or `None` when it is not in it (1 3/8", for
/// instance, is outside the engineer's list).
pub fn bar_area(designation: &str, etapa: Etapa) -> Option<f64> {
    BARRAS.iter().find(|b| b.0 == designation).map(|b| match etapa {
        Etapa::Predim => b.2,
        Etapa::Final => std::f64::consts::PI * b.1 * b.1 / 4.0,
    })
}

/// Diameter (cm) of a bar of the engineer's table.
pub fn bar_diameter(designation: &str) -> Option<f64> {
    BARRAS.iter().find(|b| b.0 == designation).map(|b| b.1)
}

/// CRIT-00-§7: the largest spacing of the standard list that does not exceed `s`; `None` below
/// the smallest one (7.5 cm). A spacing above the list is capped at its largest value (25 cm).
pub fn round_spacing_down(s: f64) -> Option<f64> {
    const TOL: f64 = 1e-9;
    ESPACIAMIENTOS_CM
        .iter()
        .rev()
        .find(|&&v| v <= s + TOL)
        .copied()
}

/// CRIT-00-§6: every force of a redundant wall is multiplied by 1.25 (P, V, M and T).
pub fn apply_redundancy(forces: &[PierForce], redundante: bool) -> Vec<PierForce> {
    let k = if redundante { FACTOR_REDUNDANTE } else { 1.0 };
    forces
        .iter()
        .map(|f| PierForce {
            p: f.p * k,
            v2: f.v2 * k,
            v3: f.v3 * k,
            t: f.t * k,
            m2: f.m2 * k,
            m3: f.m3 * k,
            ..f.clone()
        })
        .collect()
}

/// One design combination of the engineer's predimensioning sheet (CRIT-00-§6): the load cases
/// with their factors; `sismo` is the seismic case with its sign.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Combinacion {
    pub nombre: &'static str,
    pub cm: f64,
    pub cv: f64,
    /// `"SDX"` or `"SDY"` (amplified seismic case, "Max" envelope) and its factor, if any.
    pub sismo: Option<(&'static str, f64)>,
}

pub fn combinaciones() -> Vec<Combinacion> {
    let c = |nombre, cm, cv, sismo| Combinacion { nombre, cm, cv, sismo };
    vec![
        c("COMB 1", 1.4, 1.7, None),
        c("COMB 2", 1.25, 1.25, Some(("SDX", 1.0))),
        c("COMB 3", 1.25, 1.25, Some(("SDX", -1.0))),
        c("COMB 4", 1.25, 1.25, Some(("SDY", 1.0))),
        c("COMB 5", 1.25, 1.25, Some(("SDY", -1.0))),
        c("COMB 6", 0.9, 0.0, Some(("SDX", 1.0))),
        c("COMB 7", 0.9, 0.0, Some(("SDX", -1.0))),
        c("COMB 8", 0.9, 0.0, Some(("SDY", 1.0))),
        c("COMB 9", 0.9, 0.0, Some(("SDY", -1.0))),
    ]
}

// ---------------------------------------------------------------- 01: boundary elements

/// Inputs of the engineer's neutral-axis expression (CRIT-01-§2).
#[derive(Debug, Clone, Copy)]
pub struct EjeNeutroIn {
    /// Axial load of the combination, compression positive (tonf).
    pub pu: f64,
    /// Steel assumed in the core on the tension side and on the compression side (cm²).
    pub as_tension: f64,
    pub as_compresion: f64,
    /// Vertical ratio of the web.
    pub rho_v: f64,
    /// Web thickness em and wall length Lm (cm).
    pub em: f64,
    pub lm: f64,
    pub fc: f64,
    pub fy: f64,
}

/// Neutral-axis depth c (cm), never below zero. CRIT-01-§2.
pub fn eje_neutro_c(i: &EjeNeutroIn) -> f64 {
    let num = i.pu * 1000.0 + i.as_tension * i.fy + i.rho_v * i.em * i.lm * i.fy
        - i.as_compresion * i.fy;
    let den = 0.85 * i.fc * i.em * beta1(i.fc) + 2.0 * i.rho_v * i.em * i.fy;
    (num / den).max(0.0)
}

/// Initial boundary-element length (cm). CRIT-01-§4.leb-inicial.
pub fn leb_inicial(c: f64, lm: f64) -> f64 {
    (c / 2.0).max(c - 0.1 * lm)
}

/// Adopted length (cm): the initial one rounded up to a multiple of 5 cm. CRIT-01-§4.leb-adoptada.
pub fn leb_adoptada(leb_i: f64) -> f64 {
    ((leb_i / 5.0) - 1e-9).ceil().max(0.0) * 5.0
}

/// Stress above which a boundary element is needed (kg/cm²). CRIT-01-§3b.
pub fn esfuerzo_limite(fc: f64) -> f64 {
    0.2 * fc
}

// ---------------------------------------------------------------- 02: longitudinal steel

/// Steel at the wall ends (cm²). CRIT-02-§1.as-ext. A negative difference gives zero.
pub fn as_ext(rho_req: f64, rho_min: f64, em: f64, lm: f64) -> f64 {
    ((rho_req - rho_min) * em * lm / 2.0).max(0.0)
}

/// One core arrangement of the sheet: bars of one size.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Arreglo {
    pub n: u32,
    pub barra: &'static str,
    /// Area with the predimensioning table (cm²).
    pub area: f64,
}

/// The 13 arrangements of the sheet (6, 8, 10 and 12 bars of 5/8", 3/4" and 1", and 20 of 3/4"),
/// ordered by area. CRIT-02-§1.arreglo.
pub fn arreglos_nucleo() -> Vec<Arreglo> {
    let mut v: Vec<Arreglo> = Vec::new();
    for barra in ["5/8\"", "3/4\"", "1\""] {
        let ab = bar_area(barra, Etapa::Predim).expect("bar of the table");
        for n in [6u32, 8, 10, 12] {
            v.push(Arreglo { n, barra, area: n as f64 * ab });
        }
    }
    let ab = bar_area("3/4\"", Etapa::Predim).expect("bar of the table");
    v.push(Arreglo { n: 20, barra: "3/4\"", area: 20.0 * ab });
    v.sort_by(|a, b| a.area.total_cmp(&b.area).then(a.n.cmp(&b.n)));
    v
}

/// Smallest arrangement whose area covers `as_req` (cm²), if any. CRIT-02-§1.arreglo.
pub fn arreglo_para(as_req: f64) -> Option<Arreglo> {
    arreglos_nucleo().into_iter().find(|a| a.area + 1e-9 >= as_req)
}

/// Vertical web steel of the sheet. CRIT-02-§2.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct AlmaVertical {
    /// Minimum area per metre (cm²/m): 0.0025 · 100 · em.
    pub as_alma: f64,
    /// Spacing before rounding (cm).
    pub s_inicial: f64,
    /// Spacing from the standard list, `None` when even 7.5 cm is too wide.
    pub s_final: Option<f64>,
    /// Ratio the final spacing gives.
    pub rho_v: Option<f64>,
}

/// Minimum vertical ratio of the web in the sheet.
pub const RHO_V_ALMA: f64 = 0.0025;

pub fn alma_vertical(em: f64, bar_area_predim: f64, capas: u32) -> AlmaVertical {
    let as_alma = RHO_V_ALMA * 100.0 * em;
    let s_inicial = bar_area_predim * capas as f64 * 100.0 / as_alma;
    let s_final = round_spacing_down(s_inicial);
    AlmaVertical {
        as_alma,
        s_inicial,
        s_final,
        rho_v: s_final.map(|s| capas as f64 * bar_area_predim / (s * em)),
    }
}

/// Width of the end zone where the edge ratio is checked (cm): 0.15·Lm. CRIT-02-§3.
pub fn zona_borde(lm: f64) -> f64 {
    0.15 * lm
}

/// Minimum longitudinal ratio at the wall edge: 1.6·√f'c / fy. CRIT-02-§3.
pub fn rho_min_borde(fc: f64, fy: f64) -> f64 {
    1.6 * fc.sqrt() / fy
}

/// Largest centre-to-centre spacing (cm) between laterally restrained bars along the wall: a clear
/// distance of 15 cm plus the bar diameter, never above the tie rule `hx_max`. CRIT-02-§4.15cm.
pub fn separacion_restringida_max(hx_max: f64, db: f64) -> f64 {
    hx_max.min(LIBRE_MAX_RESTRINGIDAS_CM + db)
}

/// CRIT-02-§4.15cm: largest clear distance between restrained longitudinal bars (cm).
pub const LIBRE_MAX_RESTRINGIDAS_CM: f64 = 15.0;

// ---------------------------------------------------------------- 03: transverse steel

/// In-plane shear design of the web (direction 2-2). CRIT-03-§1.2-2.
#[derive(Debug, Clone, Copy)]
pub struct CorteIn {
    /// Largest |V| of the combinations (tonf).
    pub vu: f64,
    /// Nominal moment at the combination's Pu and the acting moment (tonf·m).
    pub mn: f64,
    pub mua: f64,
    /// Seismic reduction factor R, the cap of the amplification.
    pub r: f64,
    pub fc: f64,
    pub fy: f64,
    /// Web width and effective depth (cm).
    pub b: f64,
    pub d: f64,
    /// Legs of the horizontal bars (curtains) and area of one bar (cm²).
    pub ramales: u32,
    pub ab: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct CorteOut {
    /// min(Mn/Mua, R).
    pub factor: f64,
    pub vu_d: f64,
    pub vc: f64,
    pub vs: f64,
    pub av: f64,
    /// Spacing from the formula (cm); `None` when Vs ≤ 0.
    pub s: Option<f64>,
}

const PHI_CORTE: f64 = 0.85;

pub fn corte_alma(i: &CorteIn) -> CorteOut {
    let factor = (i.mn / i.mua.max(1e-6)).min(i.r);
    let vu_d = i.vu * factor;
    let vc = 0.53 * i.fc.sqrt() * i.b * i.d / 1000.0;
    let vs = vu_d / PHI_CORTE - vc;
    let av = i.ramales as f64 * i.ab;
    CorteOut {
        factor,
        vu_d,
        vc,
        vs,
        av,
        s: (vs > 0.0).then(|| av * i.fy * i.d / (vs * 1000.0)),
    }
}

/// Largest horizontal spacing between restrained bars of a core: min(2·b/3, 35) cm. CRIT-03-§2.hx.
pub fn hx_max(b: f64) -> f64 {
    (2.0 * b / 3.0).min(35.0)
}

/// so = 10 + (35 − hx)/3 cm, with no clamp. CRIT-03-§2.so-smax.
pub fn so(hx: f64) -> f64 {
    10.0 + (35.0 - hx) / 3.0
}

/// s_max = min(6·db, b/3, so) cm. CRIT-03-§2.so-smax.
pub fn s_max(db: f64, b: f64, hx: f64) -> f64 {
    (6.0 * db).min(b / 3.0).min(so(hx))
}

/// (Av1, Av2) in cm² for a dimension `dim` of the confined core (bc or hc). CRIT-03-§2.ash.
pub fn av_min(ag_over_ach: f64, s: f64, dim: f64, fc: f64, fy: f64) -> (f64, f64) {
    (
        0.3 * (ag_over_ach - 1.0) * (fc / fy) * s * dim,
        0.09 * s * dim * fc / fy,
    )
}

// ---------------------------------------------------------------- predimensioning sheet

/// Inputs of the engineer's predimensioning sheet ("M. Rectangulares") for one wall or run of
/// wall: the critical combination, the ETABS reinforcement ratio and the web bar are the
/// engineer's, as in the sheet.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct PredimNucleoIn {
    pub fc: f64,
    pub fy: f64,
    /// Wall length Lm and thickness em (cm), total height Hm (m) and top displacement δu (cm).
    pub lm: f64,
    pub em: f64,
    pub hm: f64,
    pub delta_u: f64,
    /// Axial load of the critical combination, compression positive (tonf).
    pub pu: f64,
    /// Compression stress of the ETABS report (Ton/m²), if the engineer gives it.
    #[serde(default)]
    pub sigma_etabs_ton_m2: Option<f64>,
    /// ρreq of the ETABS shear-wall design and its ρmin.
    pub rho_req: f64,
    pub rho_min: f64,
    /// Steel assumed in the tension and compression cores (cm²); without them the arrangement
    /// the sheet would pick for `as_ext` is used on both.
    #[serde(default)]
    pub as_tension: Option<f64>,
    #[serde(default)]
    pub as_compresion: Option<f64>,
    /// Area of one web bar with the predimensioning table (cm²) and curtains.
    pub web_bar_area: f64,
    pub web_layers: u32,
    /// Steel inside 0.15·Lm of the end (core + extra + web bars, cm²) for the edge check, if known.
    #[serde(default)]
    pub as_borde: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PredimNucleoOut {
    pub as_ext: f64,
    pub arreglo: Option<Arreglo>,
    pub as_tension: f64,
    pub as_compresion: f64,
    pub alma: AlmaVertical,
    pub c: f64,
    pub c_lim: f64,
    pub needs_by_displacement: bool,
    pub sigma: Option<f64>,
    pub sigma_lim: f64,
    pub needs_by_stress: bool,
    pub needs_boundary: bool,
    pub leb_inicial: f64,
    pub leb_adoptada: f64,
    pub zona_borde: f64,
    pub rho_min_borde: f64,
    pub rho_borde: Option<f64>,
    pub borde_cumple: Option<bool>,
    pub advertencias: Vec<Advertencia>,
}

/// The predimensioning sheet end to end: end steel, web steel, neutral-axis depth, the two needs
/// for a boundary element, its length and the edge ratio (CRIT-01 and CRIT-02).
pub fn predim_nucleo(i: &PredimNucleoIn) -> PredimNucleoOut {
    let mut advertencias = vec![Advertencia::pendiente(
        "CRIT-01-§1.combinacion-critica",
        "La combinación crítica y ρreq son datos del ingeniero (la hoja los elige a mano); el motor no los deduce.",
    )];
    let as_ext = as_ext(i.rho_req, i.rho_min, i.em, i.lm);
    let arreglo = arreglo_para(as_ext);
    if as_ext > 0.0 {
        advertencias.push(Advertencia::pendiente(
            "CRIT-02-§1.arreglo",
            match arreglo {
                Some(a) => format!(
                    "Arreglo propuesto: {}Ø{} ({:.2} cm²), el de menor área que cubre As_ext = {as_ext:.2} cm²; la hoja no dice cómo elegir entre arreglos.",
                    a.n, a.barra, a.area
                ),
                None => format!("Ningún arreglo de la hoja cubre As_ext = {as_ext:.2} cm²."),
            },
        ));
    }
    let proposed = arreglo.map_or(0.0, |a| a.area);
    let as_tension = i.as_tension.unwrap_or(proposed);
    let as_compresion = i.as_compresion.unwrap_or(proposed);
    let alma = alma_vertical(i.em, i.web_bar_area, i.web_layers);
    if alma.s_final.is_none() {
        advertencias.push(Advertencia::pendiente(
            "CRIT-00-§7.redondeo",
            format!(
                "s inicial del alma = {:.1} cm < 7.5 cm: ningún valor de la lista lo cubre; aumenta el diámetro o las capas.",
                alma.s_inicial
            ),
        ));
    }
    let rho_v = alma.rho_v.unwrap_or(0.0);
    let c = eje_neutro_c(&EjeNeutroIn {
        pu: i.pu,
        as_tension,
        as_compresion,
        rho_v,
        em: i.em,
        lm: i.lm,
        fc: i.fc,
        fy: i.fy,
    });
    let hm_cm = i.hm * 100.0;
    let c_lim = i.lm / (600.0 * (i.delta_u / hm_cm).max(0.005));
    let sigma = i.sigma_etabs_ton_m2.map(|t| t / 10.0);
    let sigma_lim = esfuerzo_limite(i.fc);
    let needs_by_displacement = c >= c_lim;
    let needs_by_stress = sigma.is_some_and(|s| s >= sigma_lim);
    if sigma.is_some() && needs_by_displacement != needs_by_stress {
        advertencias.push(Advertencia::pendiente(
            "CRIT-01-§3.uno-basta",
            "Un criterio pide elemento de borde y el otro no: se asumió que basta uno.",
        ));
    }
    let leb_i = leb_inicial(c, i.lm);
    let zona = zona_borde(i.lm);
    let rho_borde = i.as_borde.map(|a| a / (i.em * zona));
    let rho_min = rho_min_borde(i.fc, i.fy);
    PredimNucleoOut {
        as_ext,
        arreglo,
        as_tension,
        as_compresion,
        alma,
        c,
        c_lim,
        needs_by_displacement,
        sigma,
        sigma_lim,
        needs_by_stress,
        needs_boundary: needs_by_displacement || needs_by_stress,
        leb_inicial: leb_i,
        leb_adoptada: leb_adoptada(leb_i),
        zona_borde: zona,
        rho_min_borde: rho_min,
        rho_borde,
        borde_cumple: rho_borde.map(|r| r >= rho_min),
        advertencias,
    }
}

// ---------------------------------------------------------------- 03 §3: notation

/// Spacing in metres as the engineer's drawings write it: `0.175`, `0.20`. CRIT-03-§3.notacion.
pub fn spacing_label_m(s_cm: f64) -> String {
    let m = s_cm / 100.0;
    let mut text = format!("{m:.3}");
    if text.ends_with('0') {
        text.pop();
    }
    text
}

/// Spacing of ties as written in the cores: `.10`, `.075` (no leading zero). CRIT-03-§3.notacion.
pub fn tie_spacing_label(s_cm: f64) -> String {
    spacing_label_m(s_cm).replacen("0.", ".", 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: f64, b: f64, tol: f64) -> bool {
        (a - b).abs() <= tol
    }

    // ---- registry and profile

    #[test]
    fn profile_parses_and_defaults_to_the_engineer() {
        assert_eq!(Criterio::default(), Criterio::Ingeniero);
        assert_eq!(Criterio::parse("ingeniero"), Ok(Criterio::Ingeniero));
        assert_eq!(Criterio::parse(" E060 "), Ok(Criterio::E060));
        assert!(Criterio::parse("aci").is_err());
        assert_eq!(serde_json::to_string(&Criterio::E060).unwrap(), "\"e060\"");
    }

    #[test]
    fn every_criterion_is_traceable_and_unverified() {
        let all = registry();
        let mut ids: Vec<&str> = all.iter().map(|c| c.id).collect();
        let n = ids.len();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), n, "ids are unique");
        for c in &all {
            assert!(c.id.starts_with("CRIT-0"), "{}", c.id);
            assert!(!c.verificado, "{} must not claim verification", c.id);
            assert!(
                c.referencia
                    .starts_with("Proyecto_BIM HACKATHON/criterios/")
                    && c.referencia.ends_with("pendiente de confirmar por el ingeniero"),
                "{}: {}",
                c.id,
                c.referencia
            );
            assert!(c.referencia.contains(c.fuente.split(' ').next().unwrap()));
        }
    }

    #[test]
    fn the_e060_profile_applies_no_criterion() {
        assert!(for_module("shear", Criterio::E060).is_empty());
        assert!(!for_module("shear", Criterio::Ingeniero).is_empty());
        assert!(pendientes("shear", Criterio::E060).is_empty());
        assert!(pendientes("shear", Criterio::Ingeniero).iter().all(|c| !c.implementado));
    }

    // ---- 00 generales

    #[test]
    fn crit_00_s3_beta1_matches_the_sheet() {
        // CRIT-00-§3: f'c 350 gives β1 = 0.80; 280 -> 0.85; 560 -> 0.65 (the example of the file).
        assert!(close(beta1(350.0), 0.80, 1e-12));
        assert!(close(beta1(280.0), 0.85, 1e-12));
        assert!(close(beta1(560.0), 0.65, 1e-12));
    }

    #[test]
    fn crit_00_s4_areas_use_the_rounded_table_to_predimension_and_pi_d2_over_4_at_the_end() {
        // Table of the file: 5/8" 1.99 (PRE) and 1.9793 (DIS); 1/2" 1.27 and 1.2668; 1" 5.10 and 5.0671.
        assert_eq!(bar_area("5/8\"", Etapa::Predim), Some(1.99));
        assert!(close(bar_area("5/8\"", Etapa::Final).unwrap(), 1.9793, 5e-5));
        assert_eq!(bar_area("1/2\"", Etapa::Predim), Some(1.27));
        assert!(close(bar_area("1/2\"", Etapa::Final).unwrap(), 1.2668, 5e-5));
        assert!(close(bar_area("1\"", Etapa::Final).unwrap(), 5.0671, 5e-5));
        assert!(close(bar_area("3/8\"", Etapa::Final).unwrap(), 0.7126, 5e-5));
        assert_eq!(bar_area("1 3/8\"", Etapa::Final), None, "1 3/8\" is not in the engineer's list");
    }

    #[test]
    fn crit_00_s4_spacing_list_is_7_5_to_25_in_steps_of_2_5() {
        assert_eq!(ESPACIAMIENTOS_CM.len(), 8);
        for pair in ESPACIAMIENTOS_CM.windows(2) {
            assert!(close(pair[1] - pair[0], 2.5, 1e-12));
        }
        assert_eq!((ESPACIAMIENTOS_CM[0], ESPACIAMIENTOS_CM[7]), (7.5, 25.0));
    }

    #[test]
    fn crit_00_s5_cover_is_5_cm() {
        assert_eq!(RECUBRIMIENTO_CM, 5.0);
    }

    #[test]
    fn crit_00_s6_combinations_follow_the_sheet() {
        let c = combinaciones();
        assert_eq!(c.len(), 9);
        assert_eq!((c[0].cm, c[0].cv, c[0].sismo), (1.4, 1.7, None));
        assert_eq!((c[2].nombre, c[2].cm, c[2].cv, c[2].sismo), ("COMB 3", 1.25, 1.25, Some(("SDX", -1.0))));
        assert_eq!((c[8].cm, c[8].cv, c[8].sismo), (0.9, 0.0, Some(("SDY", -1.0))));
    }

    #[test]
    fn crit_00_s6_redundant_wall_multiplies_every_force_by_1_25() {
        // P4A critical row of the sheet: P = -339.6 tonf -> -424.5.
        let row = PierForce {
            story: "N1".into(),
            pier: "P4A".into(),
            combo: "COMB 3".into(),
            location: "Bottom".into(),
            p: -339.6,
            v2: 20.0,
            v3: 4.0,
            t: 2.0,
            m2: 10.0,
            m3: -80.0,
        };
        let r = apply_redundancy(std::slice::from_ref(&row), true);
        assert!(close(r[0].p, -424.5, 1e-9));
        assert!(close(r[0].v2, 25.0, 1e-9) && close(r[0].m3, -100.0, 1e-9));
        assert_eq!((r[0].story.as_str(), r[0].combo.as_str()), ("N1", "COMB 3"));
        let same = apply_redundancy(std::slice::from_ref(&row), false);
        assert_eq!(same[0], row);
    }

    #[test]
    fn crit_00_s7_a_spacing_is_rounded_down_to_the_list() {
        // The file's example: 18.93 -> 17.5.
        assert_eq!(round_spacing_down(18.93), Some(17.5));
        assert_eq!(round_spacing_down(10.0), Some(10.0));
        assert_eq!(round_spacing_down(9.99), Some(7.5));
        assert_eq!(round_spacing_down(59.4), Some(25.0), "above the list: its largest value");
        assert_eq!(round_spacing_down(7.4), None, "below 7.5 cm no spacing of the list fits");
    }

    // ---- 01 boundary elements (P4A example of the predimensioning sheet)

    #[test]
    fn crit_01_s2_neutral_axis_depth_reproduces_the_sheet() {
        // P4A: Pu = 339.6 tonf compression, 6Ø5/8" at each end (11.94 cm²), ρv = 0.0027,
        // em = 30, Lm = 180, f'c 350, fy 4200 -> c = 51.26 cm.
        let c = eje_neutro_c(&EjeNeutroIn {
            pu: 339.6,
            as_tension: 11.94,
            as_compresion: 11.94,
            rho_v: 0.0027,
            em: 30.0,
            lm: 180.0,
            fc: 350.0,
            fy: 4200.0,
        });
        assert!(close(c, 51.26, 0.01), "{c}");
    }

    #[test]
    fn crit_01_s2_neutral_axis_depth_is_never_negative() {
        let c = eje_neutro_c(&EjeNeutroIn {
            pu: -500.0,
            as_tension: 0.0,
            as_compresion: 30.0,
            rho_v: 0.0,
            em: 30.0,
            lm: 180.0,
            fc: 350.0,
            fy: 4200.0,
        });
        assert_eq!(c, 0.0);
    }

    #[test]
    fn crit_01_s3a_displacement_limit_reproduces_the_sheet() {
        // 180 / (600 · max(0.005, 4.6/3450)) = 60 cm, so c = 51.26 does not need a boundary element.
        let lim = crate::boundary::c_limit(180.0, 4.6, 34.5);
        assert!(close(lim, 60.0, 1e-9));
        assert!(51.26 < lim);
    }

    #[test]
    fn crit_01_s3b_stress_limit_reproduces_the_sheet() {
        // σ = 852 Ton/m² / 10 = 85.2 kg/cm² ≥ 0.2·350 = 70 -> needs a boundary element.
        assert!(close(esfuerzo_limite(350.0), 70.0, 1e-12));
        assert!(852.0 / 10.0 >= esfuerzo_limite(350.0));
    }

    #[test]
    fn crit_01_s4_initial_and_adopted_lengths_reproduce_the_sheet() {
        // Leb_i = max(51.26/2, 51.26 − 18) = max(25.63, 33.26) = 33.26 cm.
        let leb = leb_inicial(51.26, 180.0);
        assert!(close(leb, 33.26, 1e-9));
        assert_eq!(leb_adoptada(leb), 35.0);
        assert_eq!(leb_adoptada(40.0), 40.0, "an exact multiple stays");
        // Video P2b: 31.43 -> 35 with the engine's default (the engineer adopted 30 then 40).
        assert_eq!(leb_adoptada(31.43), 35.0);
    }

    // ---- 02 longitudinal steel

    #[test]
    fn crit_02_s1_end_steel_reproduces_the_sheet() {
        // (0.0051 − 0.0025)·30·180/2 = 7.02 cm²; the smallest arrangement above it is 6Ø5/8" = 11.94.
        let a = as_ext(0.0051, 0.0025, 30.0, 180.0);
        assert!(close(a, 7.02, 1e-9));
        let arr = arreglo_para(a).expect("arrangement");
        assert_eq!((arr.n, arr.barra), (6, "5/8\""));
        assert!(close(arr.area, 11.94, 1e-9));
        assert_eq!(as_ext(0.002, 0.0025, 30.0, 180.0), 0.0);
    }

    #[test]
    fn crit_02_s1_the_sheet_lists_thirteen_arrangements() {
        let v = arreglos_nucleo();
        assert_eq!(v.len(), 13);
        assert!(v.windows(2).all(|w| w[0].area <= w[1].area));
        assert_eq!(v.last().map(|a| (a.n, a.barra)), Some((12, "1\"")));
        assert!(arreglo_para(1000.0).is_none());
    }

    #[test]
    fn crit_02_s2_web_steel_reproduces_the_sheet() {
        // em 30, 3/8" (0.71), 2 curtains: As = 7.5 cm²/m; s = 18.93 -> 17.5; ρv = 0.00270.
        let a = alma_vertical(30.0, 0.71, 2);
        assert!(close(a.as_alma, 7.5, 1e-12));
        assert!(close(a.s_inicial, 18.9333, 1e-4));
        assert_eq!(a.s_final, Some(17.5));
        assert!(close(a.rho_v.unwrap(), 0.00270, 5e-6));
    }

    #[test]
    fn crit_02_s2_s_final_is_none_when_no_list_value_fits() {
        // 1/2" (1.27) in a 60 cm wall with one curtain: s = 1.27·100/15 = 8.47 -> 7.5, but a 3/8" in 100 cm
        // with one curtain gives 0.71·100/25 = 2.84 cm: below the list.
        assert_eq!(alma_vertical(100.0, 0.71, 1).s_final, None);
    }

    #[test]
    fn crit_02_s3_edge_ratio_reproduces_the_sheet() {
        // 0.15·180 = 27 cm and ρmin = 1.6·√350/4200 = 0.00713.
        assert!(close(zona_borde(180.0), 27.0, 1e-12));
        assert!(close(rho_min_borde(350.0, 4200.0), 0.00713, 5e-6));
    }

    #[test]
    fn crit_02_s4_restrained_bars_are_at_most_15_cm_clear() {
        // 5/8" (1.5875): 15 + 1.5875 = 16.5875 cm centre to centre, below the 35 cm tie limit...
        assert!(close(separacion_restringida_max(35.0, 1.5875), 16.5875, 1e-9));
        // ...and the tie rule wins when it is tighter.
        assert!(close(separacion_restringida_max(12.0, 1.5875), 12.0, 1e-12));
    }

    // ---- 03 transverse steel (P2C sheet)

    #[test]
    fn crit_03_s1_in_plane_shear_reproduces_the_p2c_sheet() {
        // P2C direction 2-2: Vu 22.84, Mn/Mua = 200/94, R 6, f'c 350, fy 4200, b 30, d = 0.8·150 = 120,
        // 2 legs of 3/8" (area π·0.9525²/4 ... the sheet uses 1.267 = 1/2") -> Vu_d 48.60, Vc 35.70,
        // Vs 21.48, Av 2.534, s 59.4 cm.
        let out = corte_alma(&CorteIn {
            vu: 22.84,
            mn: 200.0,
            mua: 94.0,
            r: 6.0,
            fc: 350.0,
            fy: 4200.0,
            b: 30.0,
            d: 120.0,
            ramales: 2,
            ab: bar_area("1/2\"", Etapa::Final).unwrap(),
        });
        assert!(close(out.factor, 2.1277, 1e-4));
        assert!(close(out.vu_d, 48.60, 0.01), "{}", out.vu_d);
        assert!(close(out.vc, 35.70, 0.01), "{}", out.vc);
        assert!(close(out.vs, 21.48, 0.02), "{}", out.vs);
        assert!(close(out.av, 2.534, 0.001));
        assert!(close(out.s.unwrap(), 59.4, 0.1), "{:?}", out.s);
    }

    #[test]
    fn crit_03_s1_amplification_is_capped_at_r() {
        // P2C direction 3-3 numbers through the same formula: Mn/Mua = 250/54 = 4.63 < 6 stays;
        // a ratio of 8 is capped at R = 6.
        let base = CorteIn {
            vu: 10.37,
            mn: 250.0,
            mua: 54.0,
            r: 6.0,
            fc: 350.0,
            fy: 4200.0,
            b: 150.0,
            d: 25.0,
            ramales: 2,
            ab: bar_area("1/2\"", Etapa::Final).unwrap(),
        };
        let a = corte_alma(&base);
        assert!(close(a.factor, 4.63, 0.005));
        assert!(close(a.vu_d, 48.0, 0.05), "{}", a.vu_d);
        assert!(close(a.vc, 37.18, 0.01), "{}", a.vc);
        assert!(close(a.vs, 19.28, 0.05), "{}", a.vs);
        assert!(close(a.s.unwrap(), 13.8, 0.1), "{:?}", a.s);
        let capped = corte_alma(&CorteIn { mn: 432.0, ..base });
        assert_eq!(capped.factor, 6.0);
    }

    #[test]
    fn crit_03_s1_vs_zero_or_negative_gives_no_spacing() {
        let out = corte_alma(&CorteIn {
            vu: 1.0,
            mn: 10.0,
            mua: 10.0,
            r: 6.0,
            fc: 350.0,
            fy: 4200.0,
            b: 30.0,
            d: 120.0,
            ramales: 2,
            ab: 0.71,
        });
        assert!(out.vs < 0.0 && out.s.is_none());
    }

    #[test]
    fn crit_03_s2_core_tie_rules_reproduce_the_sheet() {
        // hx_max = min(2·25/3, 35) = 16.67 for the 25 cm core; a 30 cm wall gives min(20, 35) = 20.
        assert!(close(hx_max(25.0), 16.6667, 1e-4));
        assert_eq!(hx_max(90.0), 35.0);
        // so = 10 + (35 − 11)/3 = 18; s_max = min(6·1.5875, 30/3, 18) = 9.525 (the sheet: 9.53).
        assert!(close(so(11.0), 18.0, 1e-12));
        assert!(close(s_max(1.5875, 30.0, 11.0), 9.525, 1e-9));
        // so is not clamped to 15 cm: hx = 5 gives 20.
        assert!(close(so(5.0), 20.0, 1e-12));
    }

    #[test]
    fn crit_03_s2_core_tie_area_reproduces_the_sheet() {
        // Core 25 x 75, bc = 21, hc = 71, s = 10 (the sheet's s_real), f'c 350, fy 4200:
        // Ag/Ach = 1875/1491; across hc: Av2 = 0.09·10·71·350/4200 = 5.325; across bc: 1.575.
        let ratio = (25.0 * 75.0) / (21.0 * 71.0);
        let (av1_h, av2_h) = av_min(ratio, 10.0, 71.0, 350.0, 4200.0);
        assert!(close(av2_h, 5.325, 1e-9));
        assert!(close(av1_h, 4.571, 0.005), "{av1_h}");
        let (_, av2_b) = av_min(ratio, 10.0, 21.0, 350.0, 4200.0);
        assert!(close(av2_b, 1.575, 1e-9));
        // 3 legs of 3/8" (0.71 each) = 2.13 >= 1.575 complies; 6 legs = 4.26 < 5.325 does not (the stored sheet).
        assert!(3.0 * 0.71 >= av2_b && 6.0 * 0.71 < av2_h.max(av1_h));
    }

    #[test]
    fn crit_03_s3_drawing_notation_follows_the_engineers_labels() {
        assert_eq!(spacing_label_m(17.5), "0.175");
        assert_eq!(spacing_label_m(20.0), "0.20");
        assert_eq!(tie_spacing_label(10.0), ".10");
        assert_eq!(tie_spacing_label(7.5), ".075");
        assert_eq!(tie_spacing_label(30.0), ".30");
    }
    #[test]
    fn every_implemented_engine_criterion_has_a_test_named_after_its_section() {
        // "CRIT-01-§3a" -> tests named crit_01_s3a_..., "CRIT-00-§4.areas" -> crit_00_s4_...
        let sources = [
            include_str!("criterio.rs"),
            include_str!("shear.rs"),
            include_str!("confinement.rs"),
            include_str!("web.rs"),
            include_str!("../tests/criterio_boundary.rs"),
        ];
        for c in registry().iter().filter(|c| c.implementado && c.modulo != "adapter") {
            let section = c.id.trim_start_matches("CRIT-").split('.').next().unwrap();
            let (file, sec) = section.split_once("-§").unwrap();
            let tag = format!("fn crit_{file}_s{}", sec.to_lowercase());
            assert!(
                sources.iter().any(|s| s.contains(&tag)),
                "{}: no test starts with `{tag}`",
                c.id
            );
        }
    }

    // ---- the predimensioning sheet end to end (P4A numbers of the repository)

    fn p4a_sheet() -> PredimNucleoIn {
        PredimNucleoIn {
            fc: 350.0,
            fy: 4200.0,
            lm: 180.0,
            em: 30.0,
            hm: 34.5,
            delta_u: 4.6,
            pu: 339.6,
            sigma_etabs_ton_m2: Some(852.0),
            rho_req: 0.0051,
            rho_min: 0.0025,
            as_tension: None,
            as_compresion: None,
            web_bar_area: 0.71,
            web_layers: 2,
            as_borde: Some(11.94 + 2.0 * 0.71),
        }
    }

    #[test]
    fn predim_nucleo_reproduces_the_p4a_sheet_end_to_end() {
        let o = predim_nucleo(&p4a_sheet());
        assert!(close(o.as_ext, 7.02, 1e-9));
        let a = o.arreglo.expect("arrangement");
        assert_eq!((a.n, a.barra), (6, "5/8\""));
        assert!(close(o.as_tension, 11.94, 1e-9) && close(o.as_compresion, 11.94, 1e-9));
        assert_eq!(o.alma.s_final, Some(17.5));
        assert!(close(o.c, 51.26, 0.01), "{}", o.c);
        assert!(close(o.c_lim, 60.0, 1e-9));
        assert!(!o.needs_by_displacement, "51.26 < 60");
        assert!(close(o.sigma.unwrap(), 85.2, 1e-9) && o.needs_by_stress, "85.2 >= 70");
        assert!(o.needs_boundary);
        assert!(close(o.leb_inicial, 33.26, 0.01) && o.leb_adoptada == 35.0);
        assert!(close(o.zona_borde, 27.0, 1e-12) && close(o.rho_min_borde, 0.00713, 5e-6));
        assert_eq!(o.borde_cumple, Some(true));
        // The sheet picks the critical combination by hand and the two needs disagree: both are said.
        let ids: Vec<&str> = o.advertencias.iter().map(|a| a.criterio).collect();
        assert!(ids.contains(&"CRIT-01-§1.combinacion-critica") && ids.contains(&"CRIT-01-§3.uno-basta"), "{ids:?}");
        assert!(ids.contains(&"CRIT-02-§1.arreglo"));
    }

    #[test]
    fn predim_nucleo_without_stress_only_uses_the_displacement_criterion() {
        let o = predim_nucleo(&PredimNucleoIn { sigma_etabs_ton_m2: None, ..p4a_sheet() });
        assert!(o.sigma.is_none() && !o.needs_by_stress && !o.needs_boundary);
    }
}
