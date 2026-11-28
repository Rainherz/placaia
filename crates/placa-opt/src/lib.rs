//! placa-opt: deterministic search over candidate reinforcement layouts and exact story grouping.
//!
//! This crate never computes structural capacities itself: every pass/fail decision comes from
//! `placa_core::check::verify`. It only orders, filters and groups what the engine reports.
//! Candidates are verified in parallel (rayon) but each one is an independent pure function and results are
//! gathered in input order under total orders (`f64::total_cmp`, then id), so results are bit-identical
//! across runs and independent of input order and thread count.

mod error;
mod grouping;
mod layout;

pub use error::OptError;
pub use grouping::{GroupCandidate, Grouping, StoryGroup, group_stories};
pub use layout::{Candidate, Evaluation, Optimization, SignOutcome, SignResult, Strategy, evaluate_many, optimize};
