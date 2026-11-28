//! Writes the P1A detail to the path given as the first argument.
fn main() {
    let out = std::env::args().nth(1).expect("output path");
    let src = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/p1a/source/P1A.CDB");
    let wall = placa_io::cdb::read(src).expect("P1A.CDB");
    std::fs::write(&out, placa_io::dxf::section_drawing(&wall, "P1A")).expect("write");
}
