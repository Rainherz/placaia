//! Story grouping: the exact DP must equal brute force and break ties deterministically.

use placa_opt::{GroupCandidate, Grouping, OptError, group_stories};

fn cand(id: &str, cost: f64) -> GroupCandidate {
    GroupCandidate {
        id: id.into(),
        cost_per_m: cost,
    }
}

/// Seeded xorshift64*: no unseeded randomness anywhere.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

/// (cost, number of groups, candidate ids bottom-up, group end indices)
type Key = (u64, usize, Vec<String>, Vec<usize>);

/// Enumerate every set of cut points; return the best key by the documented tie-break
/// (cost, fewer groups, lexicographic ids, then lexicographic end indices). Costs and heights are
/// integers so f64 sums are exact.
fn brute(
    heights: &[f64],
    cands: &[GroupCandidate],
    feasible: &[Vec<bool>],
    max_groups: usize,
) -> Option<Key> {
    let n = heights.len();
    let mut best: Option<Key> = None;
    for mask in 0u32..(1 << (n - 1)) {
        // bit k set => cut after story k
        let mut starts = vec![0usize];
        for k in 0..n - 1 {
            if mask >> k & 1 == 1 {
                starts.push(k + 1);
            }
        }
        if starts.len() > max_groups {
            continue;
        }
        let ends: Vec<usize> = starts
            .iter()
            .skip(1)
            .map(|s| s - 1)
            .chain([n - 1])
            .collect();
        // Each group takes the cheapest feasible candidate, lowest id on ties.
        let mut cost = 0.0;
        let mut ids = Vec::new();
        let mut ok = true;
        for (s, e) in starts.iter().zip(&ends) {
            let h: f64 = heights[*s..=*e].iter().sum();
            let pick = cands
                .iter()
                .enumerate()
                .filter(|(c, _)| (*s..=*e).all(|st| feasible[st][*c]))
                .min_by(|a, b| {
                    a.1.cost_per_m
                        .total_cmp(&b.1.cost_per_m)
                        .then_with(|| a.1.id.cmp(&b.1.id))
                });
            match pick {
                Some((_, c)) => {
                    cost += c.cost_per_m * h;
                    ids.push(c.id.clone());
                }
                None => {
                    ok = false;
                    break;
                }
            }
        }
        if !ok {
            continue;
        }
        let key: Key = (cost as u64, starts.len(), ids, ends);
        if best.as_ref().is_none_or(|b| key < *b) {
            best = Some(key);
        }
    }
    best
}

fn key_of(g: &Grouping, cands: &[GroupCandidate]) -> Key {
    (
        g.total_cost as u64,
        g.groups.len(),
        g.groups
            .iter()
            .map(|x| cands[x.candidate].id.clone())
            .collect(),
        g.groups.iter().map(|x| x.last).collect(),
    )
}

#[test]
fn matches_brute_force_on_seeded_random_cases() {
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    let (mut solved, mut infeasible, mut multi) = (0, 0, 0);
    for case in 0..300 {
        let n = 1 + rng.below(9) as usize;
        let m = 1 + rng.below(4) as usize;
        let heights: Vec<f64> = (0..n).map(|_| (2 + rng.below(3)) as f64).collect();
        let cands: Vec<GroupCandidate> = (0..m)
            .map(|c| cand(&format!("k{}", (c * 7) % 10), (1 + rng.below(8)) as f64))
            .collect();
        let feasible: Vec<Vec<bool>> = (0..n)
            .map(|_| (0..m).map(|_| rng.below(10) < 7).collect())
            .collect();
        let max_groups = 1 + rng.below(n as u64 + 1) as usize;

        let want = brute(&heights, &cands, &feasible, max_groups);
        let got = group_stories(&heights, &cands, &feasible, max_groups).unwrap();
        match (want, got) {
            (None, None) => infeasible += 1,
            (Some(w), Some(g)) => {
                assert_eq!(key_of(&g, &cands), w, "case {case}");
                // Groups are consecutive, cover every story, and each candidate is feasible.
                assert_eq!(g.groups[0].first, 0);
                assert_eq!(g.groups.last().unwrap().last, n - 1);
                for pair in g.groups.windows(2) {
                    assert_eq!(pair[0].last + 1, pair[1].first);
                }
                for grp in &g.groups {
                    assert!((grp.first..=grp.last).all(|s| feasible[s][grp.candidate]));
                }
                assert!(g.groups.len() <= max_groups);
                solved += 1;
                if g.groups.len() > 1 {
                    multi += 1;
                }
            }
            (w, g) => panic!("case {case}: brute {w:?} vs dp {g:?}"),
        }
    }
    assert!(
        solved > 100 && infeasible > 5 && multi > 20,
        "{solved} {infeasible} {multi}"
    );
}

#[test]
fn six_heavy_and_six_light_stories_give_two_groups() {
    let heights = vec![3.0; 12];
    let cands = vec![cand("light", 10.0), cand("heavy", 25.0)];
    // Heavy stories (bottom six) need "heavy"; light stories accept both.
    let feasible: Vec<Vec<bool>> = (0..12).map(|s| vec![s >= 6, true]).collect();
    let g = group_stories(&heights, &cands, &feasible, 4)
        .unwrap()
        .unwrap();
    assert_eq!(g.groups.len(), 2);
    assert_eq!(
        (g.groups[0].first, g.groups[0].last, g.groups[0].candidate),
        (0, 5, 1)
    );
    assert_eq!(
        (g.groups[1].first, g.groups[1].last, g.groups[1].candidate),
        (6, 11, 0)
    );
    assert_eq!(g.total_cost, 25.0 * 18.0 + 10.0 * 18.0);

    // With a single group allowed, everything must use "heavy".
    let one = group_stories(&heights, &cands, &feasible, 1)
        .unwrap()
        .unwrap();
    assert_eq!(one.groups.len(), 1);
    assert_eq!(one.groups[0].candidate, 1);
    assert_eq!(one.total_cost, 25.0 * 36.0);
}

#[test]
fn ties_prefer_fewer_groups_then_lower_ids() {
    let heights = vec![3.0; 4];
    let all = vec![vec![true, true]; 4];
    // Equal cost per metre: splitting never helps, so one group; the lower id wins.
    let cands = vec![cand("b", 5.0), cand("a", 5.0)];
    let g = group_stories(&heights, &cands, &all, 4).unwrap().unwrap();
    assert_eq!(g.groups.len(), 1);
    assert_eq!(cands[g.groups[0].candidate].id, "a");

    // Same result regardless of the order candidates are listed in.
    let swapped = vec![cand("a", 5.0), cand("b", 5.0)];
    let g2 = group_stories(&heights, &swapped, &all, 4).unwrap().unwrap();
    assert_eq!(swapped[g2.groups[0].candidate].id, "a");
}

#[test]
fn infeasible_cases_return_none() {
    let heights = vec![3.0; 3];
    let cands = vec![cand("a", 1.0)];
    // A story nobody can serve.
    let f = vec![vec![true], vec![false], vec![true]];
    assert_eq!(group_stories(&heights, &cands, &f, 3).unwrap(), None);
    // Feasible only with 3 groups when two candidates alternate, but max_groups = 2.
    let cands2 = vec![cand("a", 1.0), cand("b", 1.0)];
    let f2 = vec![vec![true, false], vec![false, true], vec![true, false]];
    assert_eq!(group_stories(&heights, &cands2, &f2, 2).unwrap(), None);
    assert!(group_stories(&heights, &cands2, &f2, 3).unwrap().is_some());
}

#[test]
fn invalid_input_is_rejected() {
    let h = vec![3.0, 3.0];
    let c = vec![cand("a", 1.0), cand("b", 2.0)];
    let f = vec![vec![true, true]; 2];
    assert_eq!(
        group_stories(&[], &c, &[], 1).unwrap_err(),
        OptError::NoStories
    );
    assert_eq!(
        group_stories(&h, &[], &f, 1).unwrap_err(),
        OptError::NoCandidates
    );
    assert_eq!(
        group_stories(&h, &c, &f, 0).unwrap_err(),
        OptError::InvalidMaxGroups
    );
    assert_eq!(
        group_stories(&h, &c, &f[..1], 1).unwrap_err(),
        OptError::FeasibilityShape
    );
    assert_eq!(
        group_stories(&h, &c, &[vec![true], vec![true, true]], 1).unwrap_err(),
        OptError::FeasibilityShape
    );
    assert_eq!(
        group_stories(&[3.0, 0.0], &c, &f, 1).unwrap_err(),
        OptError::InvalidHeight(1)
    );
    assert_eq!(
        group_stories(&[3.0, f64::NAN], &c, &f, 1).unwrap_err(),
        OptError::InvalidHeight(1)
    );
    let dup = vec![cand("a", 1.0), cand("a", 2.0)];
    assert_eq!(
        group_stories(&h, &dup, &f, 1).unwrap_err(),
        OptError::DuplicateId("a".into())
    );
    let neg = vec![cand("a", -1.0), cand("b", 2.0)];
    assert_eq!(
        group_stories(&h, &neg, &f, 1).unwrap_err(),
        OptError::InvalidCost("a".into())
    );
}

#[test]
fn max_groups_larger_than_story_count_is_allowed() {
    let h = vec![3.0, 3.0];
    let c = vec![cand("a", 1.0)];
    let f = vec![vec![true]; 2];
    let g = group_stories(&h, &c, &f, 99).unwrap().unwrap();
    assert_eq!(g.groups.len(), 1);
    assert_eq!(g.total_cost, 6.0);
}
