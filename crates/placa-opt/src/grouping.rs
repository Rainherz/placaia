//! Exact dynamic-programming grouping of consecutive stories under one shared candidate.

use std::cmp::Ordering;
use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::error::OptError;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GroupCandidate {
    pub id: String,
    pub cost_per_m: f64,
}

/// Stories `first..=last` (bottom-up indices) share `candidate` (index into the input list).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct StoryGroup {
    pub first: usize,
    pub last: usize,
    pub candidate: usize,
    pub candidate_id: String,
    pub height: f64,
    pub cost: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Grouping {
    pub groups: Vec<StoryGroup>,
    pub total_cost: f64,
}

/// One DP state: best solution for a story prefix split into a fixed number of groups.
#[derive(Clone)]
struct State {
    cost: f64,
    /// (candidate rank by id, last story of the group) per group, bottom-up.
    parts: Vec<(usize, usize)>,
}

/// Total order on solutions with the same number of groups: cost, then candidate ids
/// lexicographically, then group end indices lexicographically.
fn cmp_state(a: &State, b: &State) -> Ordering {
    a.cost
        .total_cmp(&b.cost)
        .then_with(|| a.parts.iter().map(|p| p.0).cmp(b.parts.iter().map(|p| p.0)))
        .then_with(|| a.parts.iter().map(|p| p.1).cmp(b.parts.iter().map(|p| p.1)))
}

/// Groups consecutive stories (ordered bottom-up, `heights` in metres) so that each group shares
/// ONE candidate feasible for every story in it, minimising the sum of `cost_per_m * height`.
///
/// `feasible[story][candidate]` says whether a candidate can serve a story. At most `max_groups`
/// groups are used. Ties are broken by: fewer groups, then lexicographically lower candidate ids
/// (bottom-up), then lexicographically lower group end indices. Costs are compared as exact
/// `f64` values, so ties are exact ties. Returns `Ok(None)` when no grouping is feasible.
pub fn group_stories(
    heights: &[f64],
    candidates: &[GroupCandidate],
    feasible: &[Vec<bool>],
    max_groups: usize,
) -> Result<Option<Grouping>, OptError> {
    let n = heights.len();
    let m = candidates.len();
    if n == 0 {
        return Err(OptError::NoStories);
    }
    if m == 0 {
        return Err(OptError::NoCandidates);
    }
    if max_groups == 0 {
        return Err(OptError::InvalidMaxGroups);
    }
    if feasible.len() != n || feasible.iter().any(|row| row.len() != m) {
        return Err(OptError::FeasibilityShape);
    }
    if let Some(i) = heights.iter().position(|h| !h.is_finite() || *h <= 0.0) {
        return Err(OptError::InvalidHeight(i));
    }
    let mut seen = BTreeSet::new();
    for c in candidates {
        if !c.cost_per_m.is_finite() || c.cost_per_m < 0.0 {
            return Err(OptError::InvalidCost(c.id.clone()));
        }
        if !seen.insert(c.id.as_str()) {
            return Err(OptError::DuplicateId(c.id.clone()));
        }
    }

    // rank[c] = position of candidate c when sorted by id; by_rank[r] = input index.
    let mut by_rank: Vec<usize> = (0..m).collect();
    by_rank.sort_by(|&a, &b| candidates[a].id.cmp(&candidates[b].id));
    let mut rank = vec![0; m];
    for (r, &c) in by_rank.iter().enumerate() {
        rank[c] = r;
    }

    // blocked[c][i] = number of stories among the first i that candidate c cannot serve.
    let blocked: Vec<Vec<usize>> = (0..m)
        .map(|c| {
            let mut acc = vec![0usize; n + 1];
            for s in 0..n {
                acc[s + 1] = acc[s] + usize::from(!feasible[s][c]);
            }
            acc
        })
        .collect();

    // Cheapest feasible candidate for stories j..i (exclusive end), lowest id on ties.
    let group_best = |j: usize, i: usize| -> Option<(f64, usize)> {
        let h: f64 = heights[j..i].iter().sum();
        let mut best: Option<(f64, usize)> = None; // (cost, rank)
        for c in 0..m {
            if blocked[c][i] != blocked[c][j] {
                continue;
            }
            let cost = candidates[c].cost_per_m * h;
            let better =
                best.is_none_or(|(bc, br)| cost.total_cmp(&bc).then(rank[c].cmp(&br)).is_lt());
            if better {
                best = Some((cost, rank[c]));
            }
        }
        best
    };

    let gmax = max_groups.min(n);
    // dp[g][i]: best solution for the first i stories using exactly g groups.
    let mut dp: Vec<Vec<Option<State>>> = Vec::with_capacity(gmax + 1);
    let mut base = vec![None; n + 1];
    base[0] = Some(State {
        cost: 0.0,
        parts: Vec::new(),
    });
    dp.push(base);
    for g in 1..=gmax {
        let mut row: Vec<Option<State>> = vec![None; n + 1];
        for (i, slot) in row.iter_mut().enumerate().skip(g) {
            let mut best: Option<State> = None;
            for (j, prev) in dp[g - 1].iter().enumerate().take(i).skip(g - 1) {
                let Some(prev) = prev else { continue };
                let Some((cost, r)) = group_best(j, i) else {
                    continue;
                };
                let mut parts = prev.parts.clone();
                parts.push((r, i - 1));
                let cand = State {
                    cost: prev.cost + cost,
                    parts,
                };
                if best.as_ref().is_none_or(|b| cmp_state(&cand, b).is_lt()) {
                    best = Some(cand);
                }
            }
            *slot = best;
        }
        dp.push(row);
    }

    // Fewer groups win ties on cost, so scan g ascending and keep strictly better costs only.
    let mut winner: Option<&State> = None;
    for row in dp.iter().skip(1) {
        if let Some(s) = &row[n]
            && winner.is_none_or(|w| s.cost.total_cmp(&w.cost).is_lt())
        {
            winner = Some(s);
        }
    }
    let Some(state) = winner else { return Ok(None) };

    let mut groups = Vec::with_capacity(state.parts.len());
    let mut first = 0;
    for &(r, last) in &state.parts {
        let c = by_rank[r];
        let height: f64 = heights[first..=last].iter().sum();
        groups.push(StoryGroup {
            first,
            last,
            candidate: c,
            candidate_id: candidates[c].id.clone(),
            height,
            cost: candidates[c].cost_per_m * height,
        });
        first = last + 1;
    }
    Ok(Some(Grouping {
        groups,
        total_cost: state.cost,
    }))
}
