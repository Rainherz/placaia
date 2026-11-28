//! Input-validation errors. Messages are user-facing and therefore in Spanish.

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum OptError {
    #[error("se requiere al menos una convención de signos")]
    NoSigns,
    #[error("se requiere al menos una fila de fuerzas del pier")]
    NoForces,
    #[error("identificador de candidato repetido: {0}")]
    DuplicateId(String),
    #[error("costo inválido para el candidato {0}: debe ser finito y no negativo")]
    InvalidCost(String),
    #[error("se requiere al menos un piso")]
    NoStories,
    #[error("se requiere al menos un candidato")]
    NoCandidates,
    #[error("el número máximo de grupos debe ser al menos 1")]
    InvalidMaxGroups,
    #[error("la matriz de factibilidad debe tener una fila por piso y una columna por candidato")]
    FeasibilityShape,
    #[error("altura inválida en el piso con índice {0}: debe ser finita y positiva")]
    InvalidHeight(usize),
}
