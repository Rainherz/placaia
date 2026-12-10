//! DXF output for the P1A wall: parsed back as group-code pairs to check entities and layers.

use placa_io::{cdb, dxf};

const SOURCE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a/source");

/// Entities as (type, [(code, value)]) from an ASCII DXF.
fn entities(text: &str) -> Vec<(String, Vec<(i32, String)>)> {
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    let pairs: Vec<(i32, String)> = lines.chunks(2).filter_map(|c| Some((c[0].parse().ok()?, c.get(1)?.to_string()))).collect();
    let start = pairs.iter().position(|p| p.0 == 2 && p.1 == "ENTITIES").expect("ENTITIES section");
    let mut out: Vec<(String, Vec<(i32, String)>)> = Vec::new();
    for (code, value) in &pairs[start + 1..] {
        if *code == 0 {
            if value == "ENDSEC" { break; }
            out.push((value.clone(), Vec::new()));
        } else if let Some(last) = out.last_mut() {
            last.1.push((*code, value.clone()));
        }
    }
    out
}

fn layer(e: &(String, Vec<(i32, String)>)) -> &str {
    e.1.iter().find(|p| p.0 == 8).map_or("", |p| p.1.as_str())
}

#[test]
fn p1a_drawing_has_outline_bars_dimensions_and_schedule() {
    let wall = cdb::read(format!("{SOURCE}/P1A.CDB")).unwrap();
    let text = dxf::section_drawing(&wall, "P1A");
    assert!(text.starts_with("  0\nSECTION") || text.starts_with("0\nSECTION"));
    assert!(text.trim_end().ends_with("EOF"));
    let ents = entities(&text);

    // R12: closed POLYLINE followed by its VERTEX entities
    let at = ents.iter().position(|e| e.0 == "POLYLINE" && layer(e) == "CONCRETO").expect("outline");
    assert!(ents[at].1.iter().any(|p| p.0 == 70 && p.1 == "1"), "closed polyline");
    let vertices = ents[at + 1..].iter().take_while(|e| e.0 == "VERTEX").count();
    assert_eq!(vertices, 8);
    assert_eq!(ents[at + 1 + vertices].0, "SEQEND");

    // one layer per bar diameter: 40 x 1", 33 x 3/4", 42 x 1/2"
    let on = |name: &str| ents.iter().filter(|e| e.0 == "CIRCLE" && layer(e) == name).count();
    assert_eq!((on("ACERO_1"), on("ACERO_3-4"), on("ACERO_1-2")), (40, 33, 42));
    assert_eq!(ents.iter().filter(|e| e.0 == "CIRCLE").count(), 115);
    assert_eq!(ents.iter().filter(|e| e.0 == "POLYLINE" && layer(e).starts_with("ACERO_")).count(), 115, "donuts follow their bar's layer");

    let texts: Vec<&str> = ents.iter().filter(|e| e.0 == "TEXT").flat_map(|e| e.1.iter().filter(|p| p.0 == 1).map(|p| p.1.as_str())).collect();
    for want in ["PLACA P1A", "40 %%c1\"", "33 %%c3/4\"", "42 %%c1/2\"", "595", "67.52", "70", "30"] {
        assert!(texts.contains(&want), "missing text {want:?} in {texts:?}");
    }
    assert!(ents.iter().any(|e| e.0 == "LINE" && layer(e) == "COTAS"));
}

#[test]
fn layers_are_declared_with_office_colours() {
    let wall = cdb::read(format!("{SOURCE}/P1A.CDB")).unwrap();
    let text = dxf::section_drawing(&wall, "P1A");
    for (name, colour) in [("CONCRETO", "7"), ("COTAS", "3"), ("TEXTO", "7")] {
        assert_eq!(layer_colour(&text, name), colour, "{name} colour");
    }
}

/// Colour (group 62) declared for a layer in the LAYER table.
fn layer_colour(text: &str, name: &str) -> String {
    let at = text.find(&format!("\n{name}\n")).unwrap_or_else(|| panic!("layer {name}"));
    let lines: Vec<&str> = text[at..].lines().take(12).collect();
    lines.windows(2).find(|w| w[0].trim() == "62").map(|w| w[1].trim().to_string()).unwrap_or_else(|| panic!("{name} has no colour"))
}

#[test]
fn every_bar_diameter_has_its_own_layer_with_its_own_colour() {
    let wall = cdb::read(format!("{SOURCE}/P1A.CDB")).unwrap();
    let text = dxf::section_drawing(&wall, "P1A");
    let colours: Vec<String> = ["ACERO_1", "ACERO_3-4", "ACERO_1-2"].iter().map(|l| layer_colour(&text, l)).collect();
    let mut unique = colours.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), 3, "distinct colours: {colours:?}");
    assert!(colours.iter().all(|c| !["3", "7"].contains(&c.as_str())), "not the dimension or concrete colour: {colours:?}");
    // only the diameters the wall has are declared
    assert!(!text.contains("\nACERO_5-8\n"));
    assert_eq!(dxf::bar_layer("1 3/8\""), "ACERO_1-3-8");
    assert_eq!(dxf::bar_layer("5/8\""), "ACERO_5-8");
}

fn dim_texts(text: &str) -> Vec<String> {
    entities(text)
        .iter()
        .filter(|e| e.0 == "TEXT" && layer(e) == "COTAS")
        .flat_map(|e| e.1.iter().filter(|p| p.0 == 1).map(|p| p.1.clone()))
        .collect()
}

#[test]
fn each_confinement_core_is_dimensioned_with_its_length_in_cm() {
    let wall = cdb::read(format!("{SOURCE}/P1A.CDB")).unwrap();
    let zones = placa_core::redesign::zones(&wall.section);
    let ties = placa_core::ties::core_ties(&wall.section, &wall.material, &zones);
    assert_eq!(ties.len(), 2);
    let texts = dim_texts(&dxf::section_drawing(&wall, "P1A"));
    for t in &ties {
        let lo = t.pieces.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
        let hi = t.pieces.iter().map(|p| p.y + p.h).fold(f64::NEG_INFINITY, f64::max);
        let want = format!("{} cm", dxf::dim_text(hi - lo));
        assert!(texts.contains(&want), "missing core length {want:?} in {texts:?}");
    }
    assert!(texts.iter().all(|t| !t.contains("Lb req")), "no requirement without a boundary check");
}

#[test]
fn the_required_boundary_length_is_dimensioned_next_to_the_core_when_known() {
    let wall = cdb::read(format!("{SOURCE}/P1A.CDB")).unwrap();
    let text = dxf::section_drawing_with(&wall, "P1A", &dxf::Required { low: Some(45.0), high: None });
    let texts = dim_texts(&text);
    assert_eq!(texts.iter().filter(|t| t.contains("Lb req = 45 cm")).count(), 1, "{texts:?}");
}
