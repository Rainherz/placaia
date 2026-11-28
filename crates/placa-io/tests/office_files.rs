//! Readers against the office's real P1A files. Expected values match the Python adapters.

use placa_io::{cdb, etabs};

const SOURCE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a/source");

#[test]
fn cdb_reads_outline_material_and_bars() {
    let w = cdb::read(format!("{SOURCE}/P1A.CDB")).unwrap();
    assert_eq!((w.material.fc, w.material.fy), (350.0, 4200.0));
    assert_eq!(w.section.bars.len(), 115);
    assert_eq!(w.polygon[0], (67.52, 0.0));
    let p = w.section.props();
    assert!((p.area - 20175.6).abs() < 0.1);
    assert!((p.steel_area - 351.9).abs() < 0.1);
    assert!((p.cy - 298.54).abs() < 0.01);
    let count = |d: &str| w.section.bars.iter().filter(|b| b.designation == d).count();
    assert_eq!((count("1\""), count("3/4\""), count("1/2\"")), (40, 33, 42));
}

#[test]
fn polygon_to_rects_splits_orthogonal_outlines_and_rejects_others() {
    let rects = cdb::polygon_to_rects(&[(0.0, 0.0), (30.0, 0.0), (30.0, 100.0), (0.0, 100.0)]).unwrap();
    assert_eq!(rects.len(), 1);
    assert_eq!((rects[0].w, rects[0].h), (30.0, 100.0));
    assert!(cdb::polygon_to_rects(&[(0.0, 0.0), (10.0, 0.0), (5.0, 8.0)]).is_err());
}

#[test]
fn cdb_without_section_is_an_error() {
    let dir = std::env::temp_dir().join("placa_io_empty.CDB");
    std::fs::write(&dir, "TYPE = Project\nEND TYPE = Project\n").unwrap();
    assert!(matches!(cdb::read(&dir), Err(placa_io::Error::Format(_))));
}

#[test]
fn etabs_xlsx_finds_pier_forces_table() {
    let rows = etabs::read(format!("{SOURCE}/diseno_P1A.xlsx"), Some("P1a")).unwrap();
    assert_eq!(rows.len(), 90);
    let f = &rows[0];
    assert_eq!((f.story.as_str(), f.pier.as_str(), f.combo.as_str(), f.location.as_str()), ("N5", "P1a", "Comb1", "Top"));
    assert!((f.p + 328.885).abs() < 1e-9 && (f.m3 - 14.65).abs() < 1e-9);
}

#[test]
fn etabs_csv_with_title_and_units_rows() {
    let path = std::env::temp_dir().join("placa_io_pier.csv");
    std::fs::write(
        &path,
        "TABLE: Pier Forces\nStory,Pier,Load Case/Combo,Location,P,V2,V3,T,M2,M3\n,,,,tonf,tonf,tonf,tonf-m,tonf-m,tonf-m\nN1,P1a,Comb1,Bottom,-500,10,2,1,3,40\nN1,P9,Comb1,Bottom,-1,1,1,1,1,1\n",
    )
    .unwrap();
    let rows = etabs::read(&path, Some("P1a")).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0].p, rows[0].m3), (-500.0, 40.0));
}

#[test]
fn etabs_csv_from_spanish_windows_excel() {
    // Excel on Spanish-locale Windows writes ';' separators, decimal commas and CRLF.
    let path = std::env::temp_dir().join("placa_io_pier_es.csv");
    std::fs::write(
        &path,
        "\u{feff}Story;Pier;Load Case/Combo;Location;P;V2;V3;T;M2;M3\r\n;;;;tonf;tonf;tonf;tonf-m;tonf-m;tonf-m\r\nN1;P1a;Comb2 Max;Bottom;-204,4;186,1;2,5;1,0;3,6;2882,9\r\n",
    )
    .unwrap();
    let rows = etabs::read(&path, None).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].story, "N1");
    assert_eq!((rows[0].p, rows[0].m3), (-204.4, 2882.9));
}

#[test]
fn etabs_lists_piers() {
    let piers = etabs::piers(format!("{SOURCE}/diseno_P1A.xlsx")).unwrap();
    assert_eq!(piers, vec!["P1a".to_string()]);
}
