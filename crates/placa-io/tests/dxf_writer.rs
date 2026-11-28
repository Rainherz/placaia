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

    assert_eq!(ents.iter().filter(|e| e.0 == "CIRCLE" && layer(e) == "ACERO").count(), 115);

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
    for (name, colour) in [("CONCRETO", "7"), ("ACERO", "1"), ("COTAS", "3"), ("TEXTO", "7")] {
        let at = text.find(&format!("\n{name}\n")).unwrap_or_else(|| panic!("layer {name}"));
        assert!(text[at..].lines().take(12).collect::<Vec<_>>().windows(2).any(|w| w[0].trim() == "62" && w[1].trim() == colour), "{name} colour");
    }
}
