//! Application service: loads the office files and runs the engine. Free of Tauri types so it is
//! testable on its own; `commands.rs` only adapts it to IPC.

use placa_core::{
    check::{verify, PierForce, SignConvention, Verification},
    interaction::Diagram,
};
use placa_io::cdb::Wall;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct Project {
    pub name: String,
    pub wall: Wall,
    pub piers: Vec<String>,
    pub pier: Option<String>,
    pub forces: Vec<PierForce>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Summary {
    pub passes: bool,
    pub combinations: usize,
    pub failures: usize,
    pub max_demand_capacity: f64,
    pub steel_area: f64,
    pub rho: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CheckRow {
    pub story: String,
    pub combo: String,
    pub location: String,
    pub pu: f64,
    pub m3: f64,
    pub m2: f64,
    pub dc_strong: f64,
    pub dc_weak: f64,
    pub passes: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Analysis {
    pub sign: SignConvention,
    pub summary: Summary,
    pub strong: Diagram,
    pub weak: Diagram,
    pub checks: Vec<CheckRow>,
}

/// Open a CSiCOL section and an ETABS Pier Forces table. With no `pier`, the first one is used.
pub fn load_project(cdb: &str, etabs: &str, pier: Option<&str>) -> Result<Project, String> {
    let wall = placa_io::cdb::read(cdb).map_err(|e| e.to_string())?;
    let piers = placa_io::etabs::piers(etabs).map_err(|e| e.to_string())?;
    let pier = pier.map(str::to_string).or_else(|| piers.first().cloned());
    if let Some(p) = &pier
        && !piers.contains(p)
    {
        return Err(format!("pier {p} is not in the ETABS table (found: {})", piers.join(", ")));
    }
    let forces = placa_io::etabs::read(etabs, pier.as_deref()).map_err(|e| e.to_string())?;
    let name = pier.clone().unwrap_or_else(|| file_stem(cdb));
    Ok(Project { name, wall, piers, pier, forces })
}

pub fn analyze(project: &Project, sign: SignConvention) -> Analysis {
    let w = &project.wall;
    let r: Verification = verify(&w.section, &w.material, &project.forces, sign);
    let props = w.section.props();
    let checks: Vec<CheckRow> = r
        .checks
        .iter()
        .map(|c| CheckRow {
            story: c.force.story.clone(),
            combo: c.force.combo.clone(),
            location: c.force.location.clone(),
            pu: c.pu,
            m3: c.strong.mu,
            m2: c.weak.mu,
            dc_strong: c.strong.demand_capacity,
            dc_weak: c.weak.demand_capacity,
            passes: c.passes(),
        })
        .collect();
    Analysis {
        sign,
        summary: Summary {
            passes: r.passes(),
            combinations: checks.len(),
            failures: r.failures().count(),
            max_demand_capacity: r.max_demand_capacity(),
            steel_area: props.steel_area,
            rho: props.steel_area / props.area,
        },
        strong: r.strong,
        weak: r.weak,
        checks,
    }
}

fn file_stem(path: &str) -> String {
    std::path::Path::new(path).file_stem().map_or_else(|| "placa".into(), |s| s.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a/source");

    fn p1a() -> Project {
        load_project(&format!("{SOURCE}/P1A.CDB"), &format!("{SOURCE}/diseno_P1A.xlsx"), None).unwrap()
    }

    #[test]
    fn loads_office_files_and_defaults_to_first_pier() {
        let p = p1a();
        assert_eq!(p.pier.as_deref(), Some("P1a"));
        assert_eq!(p.name, "P1a");
        assert_eq!(p.forces.len(), 90);
        assert_eq!(p.wall.section.bars.len(), 115);
    }

    #[test]
    fn unknown_pier_is_reported_with_the_available_ones() {
        let e = load_project(&format!("{SOURCE}/P1A.CDB"), &format!("{SOURCE}/diseno_P1A.xlsx"), Some("P9")).unwrap_err();
        assert!(e.contains("P9") && e.contains("P1a"), "{e}");
    }

    #[test]
    fn analysis_reproduces_the_sign_finding() {
        let p = p1a();
        let a = analyze(&p, SignConvention::AsExported);
        assert_eq!((a.summary.combinations, a.summary.failures, a.summary.passes), (90, 2, false));
        assert!(a.checks.iter().filter(|c| !c.passes).all(|c| c.story == "N1" && c.location == "Bottom"));
        let b = analyze(&p, SignConvention::Inverted);
        assert!(b.summary.passes && b.summary.max_demand_capacity < 0.85);
        assert!(!a.strong.design.is_empty() && !a.weak.design.is_empty());
    }
}
