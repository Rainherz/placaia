//! PlacaIA section files (`placaia-section/1`): a wall section built straight from the ETABS model
//! by the Python adapter, so no CSiCOL file is needed. They read into the same `Wall` the CSiCOL
//! reader produces, plus where the section came from.

use std::path::Path;

use placa_core::check::PierForce;
use placa_core::section::{Bar, Material, Rect, Section};
use serde::{Deserialize, Serialize};

use crate::cdb::Wall;
use crate::{Error, Result};

pub const FORMAT: &str = "placaia-section/1";

/// Where the section was built: ETABS model, pier and the group of stories it is valid for.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SectionSource {
    pub etabs_model: String,
    pub pier: String,
    pub story: String,
    /// Stories the section represents. Never empty when `story` is set.
    pub stories: Vec<String>,
    /// Angle (degrees) from global X to the pier's local axis 2.
    pub axis_angle: f64,
    pub panels: u32,
    /// Reinforcement layout the engineer gave the adapter, kept as written.
    pub layout: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EtabsSection {
    pub wall: Wall,
    pub source: SectionSource,
    /// Pier forces stored in the file (ETABS signs, tonf, tonf·m); empty when the file has none.
    pub forces: Vec<PierForce>,
    /// Where those forces came from (table file, combinations), kept as written.
    pub forces_source: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct File {
    #[serde(default)]
    source: SectionSource,
    material: Material,
    polygon: Vec<(f64, f64)>,
    rects: Vec<Rect>,
    bars: Vec<Bar>,
    #[serde(default)]
    web: Option<f64>,
    #[serde(default)]
    forces: Vec<PierForce>,
    #[serde(default)]
    forces_source: Option<serde_json::Value>,
}

fn invalid(detail: impl std::fmt::Display) -> Error {
    Error::Section(format!("El archivo no es una sección de PlacaIA válida: {detail}."))
}

/// Read a `placaia-section/1` JSON file.
pub fn read(path: impl AsRef<Path>) -> Result<EtabsSection> {
    let path = path.as_ref();
    let text = std::fs::read_to_string(path).map_err(|source| Error::Io { path: path.display().to_string(), source })?;
    parse(&text)
}

pub fn parse(text: &str) -> Result<EtabsSection> {
    let value: serde_json::Value = serde_json::from_str(text).map_err(|_| invalid("no es un JSON"))?;
    if value.get("format").and_then(|f| f.as_str()) != Some(FORMAT) {
        return Err(Error::Section(format!(
            "El archivo no es una sección de PlacaIA (formato esperado: {FORMAT})."
        )));
    }
    let f: File = serde_json::from_value(value).map_err(invalid)?;
    if !(f.material.fc > 0.0 && f.material.fy > 0.0) {
        return Err(invalid("f'c y fy deben ser positivos"));
    }
    if f.rects.is_empty() || f.polygon.len() < 3 {
        return Err(invalid("faltan el contorno o los rectángulos de concreto"));
    }
    if f.bars.is_empty() {
        return Err(invalid("no tiene barras de acero"));
    }
    if f.web.is_some_and(|w| w.is_nan() || w <= 0.0) {
        return Err(invalid("el espesor del alma debe ser positivo"));
    }
    let mut source = f.source;
    if source.stories.is_empty() && !source.story.is_empty() {
        source.stories = vec![source.story.clone()];
    }
    Ok(EtabsSection {
        wall: Wall { section: Section { rects: f.rects, bars: f.bars, web: f.web }, material: f.material, polygon: f.polygon },
        source,
        forces: f.forces,
        forces_source: f.forces_source.filter(|v| !v.is_null()),
    })
}
