//! placaia-section/1 files (built from the ETABS model by the Python adapter) and the pier-force
//! CSV snapshots written next to them.

use placa_io::{cdb, etabs, etabs_section, Error};

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/etabs_section");

fn tmp(name: &str, text: &str) -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!("placa_io_{}_{name}", std::process::id()));
    std::fs::write(&path, text).unwrap();
    path
}

#[test]
fn reads_section_material_polygon_and_bars() {
    let s = etabs_section::read(format!("{DIR}/rect.json")).unwrap();
    let w = &s.wall;
    assert_eq!((w.material.fc, w.material.fy), (350.0, 4200.0));
    assert_eq!(w.section.rects.len(), 1);
    assert_eq!((w.section.rects[0].w, w.section.rects[0].h), (30.0, 300.0));
    assert_eq!(w.polygon, vec![(0.0, 0.0), (30.0, 0.0), (30.0, 300.0), (0.0, 300.0)]);
    assert_eq!(w.section.bars.len(), 6);
    let p = w.section.props();
    assert!((p.steel_area - (4.0 * 1.99 + 2.0 * 0.71)).abs() < 1e-9);
    let count = |d: &str| w.section.bars.iter().filter(|b| b.designation == d).count();
    assert_eq!((count("5/8\""), count("3/8\"")), (4, 2));
}

#[test]
fn keeps_the_shear_web_and_the_origin_of_the_section() {
    let s = etabs_section::read(format!("{DIR}/rect.json")).unwrap();
    assert_eq!(s.wall.section.web, Some(30.0));
    assert_eq!(s.source.etabs_model, "Edificio.EDB");
    assert_eq!((s.source.pier.as_str(), s.source.story.as_str()), ("P1", "N1"));
    assert_eq!(s.source.stories, vec!["N1", "N2"]);
    assert_eq!((s.source.axis_angle, s.source.panels), (90.0, 2));
    assert_eq!(s.source.layout["core_bar"], "5/8\"");
}

#[test]
fn a_stated_web_overrides_the_one_derived_from_the_rectangles() {
    let text = std::fs::read_to_string(format!("{DIR}/rect.json")).unwrap().replace("\"web\": 30.0", "\"web\": 25.0");
    let s = etabs_section::parse(&text).unwrap();
    assert_eq!(s.wall.section.web_thickness(), 25.0);
}

#[test]
fn without_web_or_stories_the_section_falls_back_to_derived_values() {
    let text = r#"{"format":"placaia-section/1","source":{"pier":"PX","story":"N1"},
        "material":{"fc":280,"fy":4200},"polygon":[[0,0],[25,0],[25,300],[0,300]],
        "rects":[{"x":0,"y":0,"w":25,"h":300}],
        "bars":[{"x":5,"y":5,"area":1.29,"designation":"1/2\""}],"web":null,"cores":[]}"#;
    let s = etabs_section::parse(text).unwrap();
    assert_eq!(s.wall.section.web, None);
    assert_eq!(s.wall.section.web_thickness(), 25.0);
    assert_eq!(s.source.stories, vec!["N1"]); // a single-story group
    assert_eq!(s.source.etabs_model, "");
}

#[test]
fn csicol_sections_do_not_carry_a_web() {
    let w = cdb::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a/source/P1A.CDB")).unwrap();
    assert_eq!(w.section.web, None);
    assert_eq!(w.section.web_thickness(), 30.0);
}

#[test]
fn rejects_other_formats_in_spanish() {
    for text in [r#"{"format":"otra/2"}"#, r#"{"material":{"fc":350,"fy":4200}}"#, "[]"] {
        let e = etabs_section::parse(text).unwrap_err();
        assert!(matches!(e, Error::Section(_)));
        assert!(e.to_string().contains("no es una sección de PlacaIA"), "{e}");
    }
}

#[test]
fn rejects_text_that_is_not_json_in_spanish() {
    let e = etabs_section::read(tmp("notjson.json", "TYPE = XSectionComposite")).unwrap_err();
    assert!(e.to_string().contains("no es una sección de PlacaIA"), "{e}");
}

#[test]
fn rejects_incomplete_sections() {
    let base = std::fs::read_to_string(format!("{DIR}/rect.json")).unwrap();
    let broken = [
        base.replace("\"rects\": [{\"x\": 0.0, \"y\": 0.0, \"w\": 30.0, \"h\": 300.0}]", "\"rects\": []"),
        base.replace("\"fc\": 350.0", "\"fc\": 0.0"),
        base.replace("\"web\": 30.0", "\"web\": -5.0"),
        base.replace("\"material\": {\"fc\": 350.0, \"fy\": 4200.0},", ""),
    ];
    for text in broken {
        let e = etabs_section::parse(&text).unwrap_err();
        assert!(matches!(e, Error::Section(_)), "{e}");
    }
    let no_bars = {
        let mut v: serde_json::Value = serde_json::from_str(&base).unwrap();
        v["bars"] = serde_json::json!([]);
        v.to_string()
    };
    assert!(etabs_section::parse(&no_bars).unwrap_err().to_string().contains("barras"));
}

#[test]
fn missing_file_is_an_io_error() {
    assert!(matches!(etabs_section::read(format!("{DIR}/nope.json")), Err(Error::Io { .. })));
}

#[test]
fn pier_force_csv_written_by_the_adapter_is_read_back() {
    let path = format!("{DIR}/forces.csv");
    assert_eq!(etabs::piers(&path).unwrap(), vec!["P1", "P2"]);
    let rows = etabs::read(&path, Some("P1")).unwrap();
    assert_eq!(rows.len(), 4);
    let f = &rows[0];
    assert_eq!((f.story.as_str(), f.combo.as_str(), f.location.as_str()), ("N1", "Comb1", "Bottom"));
    assert_eq!((f.p, f.v2, f.m3), (-50.0, 5.0, 20.0));
    assert_eq!(rows[1].m3, -12.5);
}

#[test]
fn a_section_file_carries_its_own_pier_forces() {
    let s = etabs_section::read(format!("{DIR}/rect_with_forces.json")).unwrap();
    assert_eq!(s.forces.len(), 3);
    let f = &s.forces[1];
    assert_eq!((f.story.as_str(), f.pier.as_str(), f.combo.as_str(), f.location.as_str()), ("N1", "P1", "Comb1", "Top"));
    assert_eq!((f.p, f.v2, f.m3), (-45.0, 5.0, -12.5)); // ETABS signs kept as stored
    assert_eq!(s.forces_source.as_ref().unwrap()["file"], "forces.csv");
    // the geometry is read exactly as without forces
    let bare = etabs_section::read(format!("{DIR}/rect.json")).unwrap();
    assert_eq!((s.wall, s.source), (bare.wall, bare.source));
}

#[test]
fn a_section_file_without_forces_exposes_none() {
    let s = etabs_section::read(format!("{DIR}/rect.json")).unwrap();
    assert!(s.forces.is_empty());
    assert!(s.forces_source.is_none());
}

#[test]
fn malformed_stored_forces_are_refused_in_spanish() {
    let base = std::fs::read_to_string(format!("{DIR}/rect_with_forces.json")).unwrap();
    for text in [base.replace("\"m3\": 20.0", "\"m3\": \"x\""), base.replace("\"pier\": \"P1\", \"combo\": \"Comb1\", \"location\": \"Bottom\", \"p\": -50.0", "\"pier\": \"P1\", \"combo\": \"Comb1\", \"location\": \"Bottom\"")] {
        let e = etabs_section::parse(&text).unwrap_err();
        assert!(matches!(e, Error::Section(_)), "{e}");
        assert!(e.to_string().contains("no es una sección de PlacaIA"), "{e}");
    }
}
