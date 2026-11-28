//! placa-io: readers for the files an office already has. No ETABS or CSiCOL install needed.

pub mod cdb;
pub mod dxf;
pub mod etabs;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("cannot read {path}: {source}")]
    Io { path: String, source: std::io::Error },
    #[error("invalid file: {0}")]
    Format(String),
    #[error("spreadsheet: {0}")]
    Sheet(String),
}

pub type Result<T> = std::result::Result<T, Error>;
