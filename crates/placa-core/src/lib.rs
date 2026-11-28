//! placa-core: deterministic design engine for reinforced-concrete shear walls under E.060.
//! This crate is the only place where numbers are computed; UIs and LLM tools call into it.
//! Units in: cm, kg/cm². Units out: tonf and tonf·m.

pub mod articles;
pub mod beam;
pub mod biaxial;
pub mod boundary;
pub mod check;
pub mod confinement;
pub mod criterio;
pub mod drift;
pub mod interaction;
pub mod predim;
pub mod rebar;
pub mod redesign;
pub mod section;
pub mod seismic;
pub mod shear;
pub mod spectrum;
pub mod takeoff;
pub mod ties;
pub mod web;
