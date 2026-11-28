//! Layout search: both strategies must agree with an independent oracle built from placa-core.

use placa_core::check::{PierForce, SignConvention, verify};
use placa_core::section::{Bar, Material, Rect, Section};
use placa_opt::{Candidate, OptError, Optimization, Strategy, evaluate_many, optimize};

const BOTH: [SignConvention; 2] = [SignConvention::AsExported, SignConvention::Inverted];

fn mat() -> Material {
    Material {
        fc: 210.0,
        fy: 4200.0,
    }
}

/// L-shaped wall (asymmetric along y so the sign convention matters) with `n` bars of `area` at
/// the web end and at the flange tip.
fn section(n: usize, area: f64) -> Section {
    let rects = vec![
        Rect {
            x: 0.0,
            y: 0.0,
            w: 20.0,
            h: 250.0,
        },
        Rect {
            x: 20.0,
            y: 0.0,
            w: 80.0,
            h: 20.0,
        },
    ];
    let mut bars = Vec::new();
    for i in 0..n {
        let dy = 5.0 + 6.0 * i as f64;
        bars.push(Bar {
            x: 10.0,
            y: 250.0 - dy,
            area,
            designation: String::new(),
        });
        bars.push(Bar {
            x: 10.0 + 6.0 * i as f64,
            y: 10.0,
            area,
            designation: String::new(),
        });
    }
    Section {
        rects,
        bars,
        web: None,
    }
}

fn candidate(id: &str, n: usize, area: f64) -> Candidate {
    let sec = section(n, area);
    let cost = sec.bars.iter().map(|b| b.area).sum::<f64>();
    Candidate {
        id: id.to_string(),
        cost,
        section: sec,
    }
}

fn ladder() -> Vec<Candidate> {
    // Deliberately unsorted by cost.
    vec![
        candidate("c6", 6, 5.0),
        candidate("c2", 2, 2.0),
        candidate("c8", 8, 5.0),
        candidate("c4", 4, 2.85),
        candidate("c3", 3, 2.0),
        candidate("c5", 5, 5.0),
    ]
}

fn force(p: f64, m3: f64, m2: f64) -> PierForce {
    PierForce {
        story: "N1".into(),
        pier: "P1".into(),
        combo: "C".into(),
        location: "Bottom".into(),
        p,
        v2: 0.0,
        v3: 0.0,
        t: 0.0,
        m2,
        m3,
    }
}

/// Independent oracle: brute-force over placa-core, no shared code with the crate under test.
fn oracle(cands: &[Candidate], forces: &[PierForce], signs: &[SignConvention]) -> Option<String> {
    let mut passing: Vec<&Candidate> = cands
        .iter()
        .filter(|c| {
            signs
                .iter()
                .all(|s| verify(&c.section, &mat(), forces, *s).passes())
        })
        .collect();
    passing.sort_by(|a, b| a.cost.total_cmp(&b.cost).then_with(|| a.id.cmp(&b.id)));
    passing.first().map(|c| c.id.clone())
}

fn best_id(r: &Optimization) -> Option<String> {
    r.best.as_ref().map(|e| e.id.clone())
}

#[test]
fn both_strategies_match_the_oracle_across_demand_levels() {
    let cands = ladder();
    let mut winners = std::collections::BTreeSet::new();
    let mut infeasible = 0;
    for scale in [0.1, 0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 6.0, 9.0, 40.0] {
        let forces = vec![
            force(-120.0, 90.0 * scale, 4.0 * scale),
            force(-60.0, -70.0 * scale, 2.0),
        ];
        let expected = oracle(&cands, &forces, &BOTH);
        let a = optimize(&cands, &forces, &mat(), &BOTH, Strategy::CostOrdered).unwrap();
        let b = optimize(&cands, &forces, &mat(), &BOTH, Strategy::Exhaustive).unwrap();
        assert_eq!(best_id(&a), expected, "cost-ordered, scale {scale}");
        assert_eq!(best_id(&b), expected, "exhaustive, scale {scale}");
        match expected {
            Some(id) => {
                winners.insert(id);
            }
            None => infeasible += 1,
        }
    }
    assert!(
        winners.len() >= 3,
        "test must exercise several optima, got {winners:?}"
    );
    assert!(infeasible >= 1, "test must include an infeasible case");
}

#[test]
fn cost_ordered_stops_at_the_first_pass_and_counts_evaluations() {
    let cands = ladder();
    let forces = vec![force(-120.0, 90.0 * 2.0, 8.0)];
    let r = optimize(&cands, &forces, &mat(), &BOTH, Strategy::CostOrdered).unwrap();
    let best = r.best.as_ref().expect("feasible");
    assert_eq!(r.total, cands.len());
    let mut sorted: Vec<&Candidate> = cands.iter().collect();
    sorted.sort_by(|a, b| a.cost.total_cmp(&b.cost).then_with(|| a.id.cmp(&b.id)));
    let pos = sorted.iter().position(|c| c.id == best.id).unwrap();
    assert!(
        pos > 0,
        "the cheapest candidate must fail for this to be meaningful"
    );
    assert_eq!(r.evaluated, pos + 1);
    assert_eq!(r.table.len(), r.evaluated);
    assert!(r.table[..pos].iter().all(|e| !e.passes));
    assert!(best.passes);
    assert_eq!(best.per_sign.len(), BOTH.len());
}

#[test]
fn exhaustive_returns_the_full_table_in_cost_order() {
    let cands = ladder();
    let forces = vec![force(-120.0, 180.0, 8.0)];
    let r = optimize(&cands, &forces, &mat(), &BOTH, Strategy::Exhaustive).unwrap();
    assert_eq!(r.evaluated, cands.len());
    assert_eq!(r.table.len(), cands.len());
    let costs: Vec<f64> = r.table.iter().map(|e| e.cost).collect();
    assert!(costs.windows(2).all(|w| w[0] <= w[1]));
    for e in &r.table {
        assert_eq!(e.per_sign.len(), 2);
        let worst = e
            .per_sign
            .iter()
            .map(|s| s.max_demand_capacity)
            .fold(0.0, f64::max);
        assert_eq!(e.max_demand_capacity, worst);
        assert_eq!(e.passes, e.per_sign.iter().all(|s| s.passes));
    }
}

#[test]
fn ties_break_by_id_regardless_of_input_order() {
    let base = section(4, 2.85);
    let make = |id: &str| Candidate {
        id: id.into(),
        cost: 10.0,
        section: base.clone(),
    };
    let forces = vec![force(-100.0, 10.0, 1.0)];
    for order in [["b", "a", "c"], ["c", "b", "a"], ["a", "c", "b"]] {
        let cands: Vec<Candidate> = order.iter().map(|i| make(i)).collect();
        for strategy in [Strategy::CostOrdered, Strategy::Exhaustive] {
            let r = optimize(&cands, &forces, &mat(), &BOTH, strategy).unwrap();
            assert_eq!(best_id(&r).as_deref(), Some("a"), "{strategy:?} {order:?}");
        }
    }
}

#[test]
fn a_cheaper_failing_candidate_never_wins() {
    let strong = candidate("strong", 8, 5.0);
    let weak = Candidate {
        id: "weak".into(),
        cost: 1.0,
        section: section(2, 2.0),
    };
    let forces = vec![force(-120.0, 150.0, 0.0)];
    let r = optimize(
        &[weak, strong],
        &forces,
        &mat(),
        &BOTH,
        Strategy::Exhaustive,
    )
    .unwrap();
    assert_eq!(best_id(&r).as_deref(), Some("strong"));
    assert!(!r.table[0].passes);
}

#[test]
fn every_sign_must_pass() {
    // Find a force where the two conventions disagree for some candidate, then require both.
    let cands = ladder();
    let mut found = false;
    for k in 1..60 {
        let forces = vec![force(-80.0, 20.0 * k as f64, 0.0)];
        let one = optimize(
            &cands,
            &forces,
            &mat(),
            &[SignConvention::AsExported],
            Strategy::Exhaustive,
        )
        .unwrap();
        let both = optimize(&cands, &forces, &mat(), &BOTH, Strategy::Exhaustive).unwrap();
        let cost = |r: &Optimization| r.best.as_ref().map(|e| e.cost);
        if cost(&one) != cost(&both) {
            found = true;
            // Requiring both signs can only make the optimum more expensive or infeasible.
            assert!(cost(&both).is_none_or(|c| c >= cost(&one).unwrap()));
            assert_eq!(best_id(&both), oracle(&cands, &forces, &BOTH));
            break;
        }
    }
    assert!(
        found,
        "sign convention must change the optimum for some demand"
    );
}

#[test]
fn results_are_bit_identical_across_runs() {
    let cands = ladder();
    let forces = vec![force(-120.0, 180.0, 8.0)];
    let a = optimize(&cands, &forces, &mat(), &BOTH, Strategy::Exhaustive).unwrap();
    let b = optimize(&cands, &forces, &mat(), &BOTH, Strategy::Exhaustive).unwrap();
    assert_eq!(a, b);
}

#[test]
fn invalid_input_is_rejected_with_spanish_messages() {
    let cands = ladder();
    let forces = vec![force(-120.0, 180.0, 8.0)];
    let m = mat();
    let go = |c: &[Candidate], f: &[PierForce], s: &[SignConvention]| {
        optimize(c, f, &m, s, Strategy::CostOrdered)
    };

    assert_eq!(go(&cands, &forces, &[]).unwrap_err(), OptError::NoSigns);
    assert_eq!(go(&cands, &[], &BOTH).unwrap_err(), OptError::NoForces);

    let mut dup = cands.clone();
    dup.push(candidate("c2", 2, 2.0));
    assert_eq!(
        go(&dup, &forces, &BOTH).unwrap_err(),
        OptError::DuplicateId("c2".into())
    );

    let mut bad = cands.clone();
    bad[0].cost = f64::NAN;
    assert_eq!(
        go(&bad, &forces, &BOTH).unwrap_err(),
        OptError::InvalidCost("c6".into())
    );
    bad[0].cost = -1.0;
    assert_eq!(
        go(&bad, &forces, &BOTH).unwrap_err(),
        OptError::InvalidCost("c6".into())
    );

    assert!(OptError::NoSigns.to_string().contains("convención"));
}

#[test]
fn empty_candidate_list_yields_no_optimum() {
    let forces = vec![force(-120.0, 180.0, 8.0)];
    let r = optimize(&[], &forces, &mat(), &BOTH, Strategy::CostOrdered).unwrap();
    assert!(r.best.is_none());
    assert_eq!((r.evaluated, r.total), (0, 0));
}

#[test]
fn duplicate_signs_are_evaluated_once() {
    let cands = ladder();
    let forces = vec![force(-120.0, 180.0, 8.0)];
    let signs = [
        SignConvention::AsExported,
        SignConvention::AsExported,
        SignConvention::Inverted,
    ];
    let r = optimize(&cands, &forces, &mat(), &signs, Strategy::Exhaustive).unwrap();
    assert!(r.table.iter().all(|e| e.per_sign.len() == 2));
}

/// 150 candidates of rising steel (cost order == index order), so a CostOrdered search crosses several
/// parallel batches before the first one passes.
fn long_ladder() -> Vec<Candidate> {
    (0..150)
        .map(|i| candidate(&format!("k{i:03}"), 2 + i / 6, 1.0 + 0.2 * (i % 6) as f64 + 0.05 * (i / 6) as f64))
        .collect()
}

fn in_pool<T: Send>(threads: usize, f: impl FnOnce() -> T + Send) -> T {
    rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap().install(f)
}

#[test]
fn results_do_not_depend_on_the_number_of_threads() {
    let cands = long_ladder();
    let forces = vec![force(-150.0, 330.0, 6.0), force(-60.0, 300.0, 3.0)];
    for strategy in [Strategy::CostOrdered, Strategy::Exhaustive] {
        let one = in_pool(1, || optimize(&cands, &forces, &mat(), &BOTH, strategy).unwrap());
        for threads in [2, 3, 8] {
            let many = in_pool(threads, || optimize(&cands, &forces, &mat(), &BOTH, strategy).unwrap());
            assert_eq!(one, many, "{strategy:?} with {threads} threads");
        }
    }
}

#[test]
fn cost_ordered_counts_exactly_the_candidates_up_to_the_first_pass() {
    let cands = long_ladder();
    let forces = vec![force(-150.0, 330.0, 6.0)];
    let mut ordered: Vec<&Candidate> = cands.iter().collect();
    ordered.sort_by(|a, b| a.cost.total_cmp(&b.cost).then_with(|| a.id.cmp(&b.id)));
    let first = ordered
        .iter()
        .position(|c| BOTH.iter().all(|s| verify(&c.section, &mat(), &forces, *s).passes()))
        .expect("some candidate passes");
    assert!(first > 64, "the pass must lie beyond one parallel batch ({first})");
    let r = optimize(&cands, &forces, &mat(), &BOTH, Strategy::CostOrdered).unwrap();
    assert_eq!(r.evaluated, first + 1);
    assert_eq!(r.table.len(), first + 1);
    assert_eq!(best_id(&r).as_deref(), Some(ordered[first].id.as_str()));
}

#[test]
fn evaluate_many_gives_the_numbers_of_verify_for_every_set_and_sign() {
    let cands = ladder();
    let sets = vec![
        vec![force(-120.0, 180.0, 8.0), force(-300.0, 90.0, 2.0)],
        vec![force(-40.0, 400.0, 1.0)],
    ];
    let out = evaluate_many(&cands, &sets, &mat(), &BOTH).unwrap();
    assert_eq!(out.len(), cands.len());
    for (c, per_set) in cands.iter().zip(&out) {
        assert_eq!(per_set.len(), sets.len());
        for (forces, per_sign) in sets.iter().zip(per_set) {
            assert_eq!(per_sign.len(), BOTH.len());
            for (sign, got) in BOTH.iter().zip(per_sign) {
                let v = verify(&c.section, &mat(), forces, *sign);
                assert_eq!(got.passes, v.passes());
                assert_eq!(got.max_demand_capacity.to_bits(), v.max_demand_capacity().to_bits());
            }
        }
    }
    let one = in_pool(1, || evaluate_many(&cands, &sets, &mat(), &BOTH).unwrap());
    let many = in_pool(5, || evaluate_many(&cands, &sets, &mat(), &BOTH).unwrap());
    assert_eq!(one, many);
}

#[test]
fn evaluate_many_rejects_empty_input() {
    let cands = ladder();
    assert_eq!(evaluate_many(&cands, &[vec![force(-1.0, 1.0, 1.0)]], &mat(), &[]).unwrap_err(), OptError::NoSigns);
    assert_eq!(evaluate_many(&cands, &[vec![]], &mat(), &BOTH).unwrap_err(), OptError::NoForces);
    assert_eq!(evaluate_many(&cands, &[], &mat(), &BOTH).unwrap_err(), OptError::NoForces);
}
