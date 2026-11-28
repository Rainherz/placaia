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
