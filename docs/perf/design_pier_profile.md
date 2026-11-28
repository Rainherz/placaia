# design_pier performance profile

Benchmark: `tests/bench_design_pier.py` (no ETABS: the fakes of `tests/test_design_pier.py` scaled up).
8 stories x 5 combinations (7 load rows per story and location: Comb1, Comb2, Comb3 Max/Min, Comb4,
Comb5 Max/Min, each Top and Bottom = 112 force rows), an H section with two 4 m webs and a 3 m flange,
3 story groups, both moment signs, biaxial check on. Machine: 8 logical cores, Windows 11, CPython 3.13.
Run it with `python tests/bench_design_pier.py [--time | --stages | --golden]` (default: cProfile).

## BEFORE (baseline, commit 4c3525f)

Wall time 52-66 s per pier (cProfile adds ~10 %). Result: 3 groups (N1-N2, N3-N4, N5-N8), 7
`optimize_layout` calls (the 3 groups plus 4 boundary/biaxial retries), 1 `group_pier_stories`.

Stage times (inclusive, seconds, one run, `--stages`):

| stage | calls | s |
|---|---:|---:|
| `opt.optimize` (JSON dump + Rust `optimize`) | 15 | 38.5 |
| `group_pier_stories` (8 exhaustive `optimize` calls inside) | 1 | 34.2 |
| `optimize_layout` (cost-ordered search + biaxial retries) | 7 | 14.6 |
| `core.check_biaxial` (Rust) | 20 | 6.9 |
| `etabs_section.build_wall` (Python, bar placement) | 3 847 | 4.7 |
| `check_wall_biaxial` (final per-sign check of each group) | 6 | 2.2 |
| `runs.record` (SQLite run registry) | 182 | 1.2 |
| `core_confinement`, `export_dxf`, `export_memoria`, `design_shear`, ... | | < 2 |
| TOTAL | | 52.6 |

cProfile, top by own time (profile run, 63.6 s):

| function | calls | tottime s | cumulative s |
|---|---:|---:|---:|
| `_core.optimize` (Rust) | 15 | 30.2 | 30.2 |
| `json.encoder.iterencode` (serialising ~47 000 candidate sections) | 1 571 | 9.2 | 9.2 |
| `_core.check_biaxial` (Rust) | 20 | 7.5 | 7.5 |
| `place_bars` / `_dedupe` | 3 847 | 3.0 | 10.0 |
| `build_wall` | 3 847 | 0.2 | 12.5 |
| `runs.record` | 182 | 0.1 | 1.4 |

Findings:

1. **Rust `optimize` (47 % of the time).** `verify` rebuilds both interaction diagrams (strong and weak,
   2 x 2 x 161 strain-compatibility points over every bar) *for every sign*, although a sign only flips the
   moment. `group_pier_stories` then repeats the whole thing for every story although the diagrams depend
   only on (section, material), never on the forces: 8 stories x 3 120 layouts x 2 signs x 2 axes.
2. **JSON serialisation (15 %).** The same layout sections are `json.dumps`-ed again for every story and every
   retry (15 `optimize` calls x up to 3 120 sections of 100-250 bars).
3. **`check_biaxial` (13 %).** `balanced_p` (161 nominal-resultant evaluations) is recomputed for every row
   x angle although it only depends on the angle; the contour at a given Pu is recomputed for the
   "inverted" sign although only the demand flips; every `optimize_layout` retry recomputes it for rows
   already seen.
4. **`build_wall` (8 %).** 3 847 bar placements; the dedupe of joint bars is a quadratic-looking Python
   generator pile.
5. Not hot: DXF (0.7 s), memoria xlsx (0.2 s), shear (0.1 s), run registry (1.2 s, 182 rows).

## AFTER

Same benchmark, same machine (a shared one: other jobs were running, so absolute times drift by 20-40 %;
the ratios were taken back to back).

| scenario | before | after | speed-up |
|---|---:|---:|---:|
| `design_pier`, quiet machine (stage run) | 52.6 s | 8.8 s | 6.0x |
| `design_pier`, loaded machine, back to back | 62.8 s | 12.9 s | 4.8x |
| `optimize_layout`, 19 biaxial tries | 25.3 s | 4.4 s | 5.7x |
| `optimize_layout`, 318 biaxial tries (4-story group) | 370 s | 3.5 s | 106x |
| `optimize_layout`, 637 biaxial tries (4-story group) | 1 060 s (17.7 min) | 8.1 s | 130x |

The last rows are the same benchmark with the weak-axis moments scaled up (`bench_design_pier.forces_rows(m2_scale)`):
the cheapest P-M layout fails the biaxial check and the search walks hundreds of candidates, which is what a
multi-web pier does and is where the 14 minutes went (about 1.6 s per candidate before).

Stage times after (inclusive seconds, loaded machine, `--stages`; total 11.0 s):

| stage | calls | s | before |
|---|---:|---:|---:|
| `group_pier_stories` | 1 | 4.9 | 34.2 |
| `optimize_layout` | 7 | 4.3 | 14.6 |
| `etabs_section.build_wall` (inside the two above) | 3 827 | 3.8 | 4.7 |
| `runs.record` | 182 | 1.3 | 1.2 |
| `core_confinement` | 9 | 0.8 | 0.7 |
| `export_dxf` | 3 | 0.8 | 0.7 |
| `check_boundary_elements` | 39 | 0.3 | 0.3 |
| `check_wall_biaxial` | 6 | 0.06 | 2.2 |
| ETABS reads (`read_segments`, displacement, `connect`) | 8 / 2 / 1 | - | 41 / 3 / 16 |

What changed, by finding:

1. **Interaction diagrams built once.** `placa-core::check::verify_with` / `summarize` reuse the strong and weak
   diagrams of a section for every sign and every force set (`placa-opt::evaluate` was rebuilding them per sign;
   the grouping per story). `placa-opt::evaluate_many` checks every layout against every story and sign with the
   diagrams built once per layout.
2. **Deterministic parallelism (rayon).** Candidates are independent pure functions and results are gathered in input
   order, so `optimize`, `evaluate_many` and `check_biaxial_signs` give the same bits with 1, 2 or N threads
   (tests in each crate). Cost-ordered search verifies fixed batches of 64 and consumes them in cost order, so
   `evaluated` and `table` are those of a sequential search. Set `RAYON_NUM_THREADS` to limit the cores used.
3. **Biaxial.** The balanced axial load is computed once per angle instead of once per row and angle, the contour at
   a Pu is shared by both signs and by equal-Pu rows, and `first_failing_rows` screens many candidate sections at
   once, stopping at the first failing row (rows that failed for the previous candidate go first). The screen only
   rejects: the winner still gets the full `check_biaxial`.
4. **Design memory.** `core.verify` / `check_biaxial_signs` / `check_boundaries` results are memoised under the SHA-256
   of their JSON arguments (bounded, in memory, never persisted: nothing to invalidate). The P-M outcome of a layout
   is kept per (section + material, story rows, signs): the story grouping fills it for every layout and story in
   one call per geometry, and each group's search, each boundary / middle-layer / closer-bars retry and the extended
   grid reuse it. A group's check is the exact combination of its stories' checks (AND of passes, max of ratios).
5. **Less Python.** Sections are serialised once per wall, layouts that fail the web-steel minimum are dropped before
   their bars are placed, the bar de-duplication skips bars that cannot meet another wall, and one ETABS read per run
   replaces 41 `read_segments`, 3 displacement scans and 16 `connect` calls per pier (a shared scope also reads the
   pier-forces table once per `design_building` / `improve_pier` instead of once per pier). The ETABS saving is
   counted with fakes here; it was not timed against ETABS.

Not done on purpose: persistent cache files (the in-process memory already covers every repetition inside a
run), Monte Carlo ordering (the profile shows cost order, not candidate ordering, is not the problem), and the
run registry (1.2 s, 182 rows: traceability, not touched).

Remaining time is mostly `build_wall` (about 1 ms per layout, 3 800 layouts) and the SQLite run registry.

Proof of identical results: `tests/test_design_pier_golden.py` compares `design_pier` (layouts, D/C per sign,
biaxial D/C, shear per story, kg of steel, boundary lengths, core details, SHA-256 of every section JSON and of the
forces CSV) with a capture taken at commit 4c3525f, and four `optimize_layout` biaxial-retry scenarios (up to
637 tries, including one with no solution) with a capture of the old code. `crates/placa-core` pins the biaxial
ratios of the pre-change engine bit for bit.
