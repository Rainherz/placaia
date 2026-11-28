# Engineer's design criterion (Proyecto_BIM) in PlacaIA

Mapping between the wall-design criteria of the engineer's repository `Q3son/Proyecto_BIM`
(`HACKATHON/criterios/00` to `04`, plus `HACKATHON/CLAUDE.md` and `referencias/hallazgos_excel.md`) and what
PlacaIA does. The repository has no licence: the formulas and parameters (facts about how the engineer designs)
are restated here and in `crates/placa-core/src/criterio.rs` in our own words and code, nothing is copied.

User decision: "solo utiliza los criterios en el repositorio". The wall-design criteria of that repository are
the default profile of every design (`criterio: "ingeniero"`). The previous behaviour stays selectable as
`criterio: "e060"` so nothing is lost, and its results are bit-identical to the engine before this change
(golden tests, `tests/golden/`).

## How it is built

* `crates/placa-core/src/criterio.rs` owns every rule, parameter and formula of the criterion, a registry of all
  criteria (id, formula, source file and section, status in the source, `implementado`, `verificado: false`,
  reference `Proyecto_BIM HACKATHON/criterios/<file> §<section> — pendiente de confirmar por el ingeniero`), and the
  warnings (`Advertencia`).
* The existing engine functions get a profile-aware twin (`design_shear_with`, `check_boundaries_with`,
  `design_confinement_with`, `check_web_with`); the old entry points are the E.060 profile and did not change.
* Python (`python/placaia/criterio.py`) only reads the engine's parameters (cover, spacing list, bar tables), scales the
  forces of a redundant wall through the engine, and shapes the `criterio` block every result carries.
* Every result has `criterio: {perfil, etiqueta, redundante, criterios[], pendientes[], advertencias[]}`:
  the criteria ids applied, the points the source leaves open (not applied) and the engine's warnings. The run
  registry stores the criteria ids beside the E.060 articles (same traceability shape, `verified: false`).
* Warnings have three kinds. `pendiente`: the source leaves the point open, the default used is said. `e060`: the
  engineer's rule is less strict than a code-mandated limit; it was applied (user decision) and the E.060 article is named.
  `info`: a difference that needs no decision.
* Selection: MCP tools `design_pier`, `design_building`, `improve_pier`, `design_shear`, `check_boundary_elements`,
  `design_confinement`, `check_wall`, `check_wall_biaxial`, `optimize_layout`, `group_pier_stories`,
  `etabs_build_section`, `export_memoria` take `criterio` (`"ingeniero"` default or `"e060"`) and `redundante`;
  the CLI takes `--criterio ingeniero|e060` and `--redundante` (`check`, `design`, `building`, `improve`); the
  desktop app's "Desde ETABS" form has the selector and the redundant-wall checkbox and shows the criterion and its
  warnings with the result. Takeoff and drawing notation follow the profile the section was built under.
* Engine tool `predim_nucleo` (Python `core.predim_nucleo`) reproduces the engineer's predimensioning sheet
  ("M. Rectangulares") end to end with the P4A numbers of the repository.

Source status legend: **T** = transcribed from the Excel formulas, whole file pending the engineer's confirmation
("pendiente de confirmar"); **V** = marked `⚠ VERIFICAR` in the source; **P** = `PENDIENTE` / not covered.
Implemented: **yes** = applied by the engine under `ingeniero`; **pending** = listed and reported, not applied.

## Mapping table

Today = the E.060 profile (the behaviour before this change). All numbers in cm, kg/cm², tonf unless stated.

### 00 generales

| Id | Criterion (formula / parameter) | Source | Status | PlacaIA today | Under `ingeniero` | Difference |
|---|---|---|---|---|---|---|
| CRIT-00-§3.beta1 | β1 = 0.85 (f'c ≤ 280), 0.65 (≥ 560), linear between | 00 §3 | T | `section::beta1`, same expression | same | none (f'c 350 gives 0.80 in both) |
| CRIT-00-§3.phi | Øf = 0.9, Øc = 0.85 listed but no formula uses them | 00 §3 | V | not used | not used | none; kept as pending |
| CRIT-00-§4.areas | Two bar tables: rounded (PRE sheet) for predimensioning, confined-core ties and arrangements; π·d²/4 (DIS sheet) for the final check and shear | 00 §4 | T | one catalogue `REBAR`: 3/8" 0.71, 1/2" **1.29**, 5/8" 1.99, 3/4" **2.84**, 1" 5.10, 1 3/8" 10.06 | predim table for ties/arrangements/predim sheet; π·d²/4 for section bars (P-M), shear Av, web check, take-off. Diameters 1/4" 0.635, 3/8" 0.9525, 1/2" 1.27, 5/8" 1.5875, 3/4" 1.905, 1" 2.54 | 1/2" 1.29 vs 1.27 / 1.2668; 3/4" 2.84 vs 2.85 / 2.8502; 3/8" 0.71 vs 0.71 / 0.7126. **1 3/8" is not in the engineer's list**: catalogue area kept and reported as a `pendiente` warning. 1/4", 8 mm, 12 mm are in the engine table but not selectable (not in the Python catalogue) |
| CRIT-00-§4.espaciamientos | Standard spacings 7.5, 10, …, 25 cm (step 2.5) | 00 §4 | T | web grid [10, 12.5, 15, 17.5, 20, 25] (no 7.5, 22.5) | web grid = the 8 values; core grid unchanged (subset) | 7.5 and 22.5 added to web candidates |
| CRIT-00-§5.recubrimiento | rec = 5 cm | 00 §5 | T | `Layout.cover` 6 cm (face to bar centre) | default 5 cm (explicit `cover` still wins) | 6 → 5. The source does not say face-to-bar-centre or to stirrup: the engine reads it as `Layout.cover` |
| CRIT-00-§5.offsets | AutoCAD offsets 0.05 / 0.03 m, meaning unknown | 00 §5 | V | none | none | pending |
| CRIT-00-§6.combinaciones | COMB 1 = 1.4CM+1.7CV; 2-5 = 1.25(CM+CV) ± SDX/SDY; 6-9 = 0.9CM ± SDX/SDY | 00 §6.1-6.2 | T | combinations come from the ETABS model, chosen by the engineer (suggested by factor) | same; the table is exposed as data (`criterio_params().combinaciones`) | none: not imposed, the engineer picks the ETABS combinations |
| CRIT-00-§6.signos | P of ETABS negative in compression (flipped); M2/M3 sign chosen by the engineer | 00 §6.3 | V | same; both signs are designed until confirmed | same | none |
| CRIT-00-§6.redundante | Redundant wall: all forces × 1.25 | 00 §6.4 | T | absent | `redundante` flag scales P, V2, V3, T, M2, M3 in the engine before every check | new |
| CRIT-00-§7.redondeo | Spacing rounded **down** to the list (18.93 → 17.5) | 00 §7 | T | shear and tie spacing floored to 2.5 multiples (any value ≥ 2.5) | floor to the list; above 25 → 25; below 7.5 → none fits (warning, never invented) | list instead of 2.5 grid; minimum 7.5 |

### 01 predimensionamiento de núcleos

| Id | Criterion | Source | Status | Today | Under `ingeniero` | Difference |
|---|---|---|---|---|---|---|
| CRIT-01-§1.combinacion-critica | Critical combination chosen by hand (the one with most compression in the example) | 01 §1 | V | all combinations are evaluated, the largest c governs | same, with a standing `pendiente` warning | the sheet is manual; the engine takes the worst |
| CRIT-01-§2 | c = [Pu·1000 + As·fy + ρv·em·Lm·fy − A's·fy] / [0.85·f'c·em·β1 + 2·ρv·em·fy]; the ETABS c is not used | 01 §2 | T | c by strain compatibility on the real section (`neutral_axis_depth`) | closed form per combination: A's/As = steel within 0.15·Lm of the compressed/tension end, ρv = web steel between those zones (`pendiente` warning); strain-compatibility c kept as `c_max_strain` | different c; if E.060 c would need a boundary element where the formula does not, an `e060` warning names `E060_2009.21.9.7` |
| CRIT-01-§3a | c_lim = Lm / (600·max(0.005, δu/(Hm·100))); needs EB if c ≥ c_lim | 01 §3a | T | `c_limit`, same | same | none (worked example: 60 cm) |
| CRIT-01-§3b | σ = σETABS/10 ≥ 0.2·f'c needs EB | 01 §3b | T | engine σ (elastic, gross section), 0.2·f'c | same | the engine computes σ, the sheet reads it from the ETABS report |
| CRIT-01-§3.uno-basta | Whether one of the two criteria is enough | 01 §3 | V | either (`needs_special = c ≥ c_lim ∨ σ ≥ 0.2f'c`) | same; `pendiente` warning when they disagree | none |
| CRIT-01-§4.leb-inicial | Leb_i = max(c/2, c − 0.1·Lm) | 01 §4 | T | `boundary_length`, same | same | none |
| CRIT-01-§4.leb-adoptada | Adopted by hand (below Leb_i allowed? ⚠); Claude's rule: Leb ≥ Leb_i rounded up to 5 cm | 01 §4 | V | unrounded length | `ceil5(Leb_i)`, `pendiente` warning | rounded up to 5 cm |

### 02 acero longitudinal

| Id | Criterion | Source | Status | Today | Under `ingeniero` | Difference |
|---|---|---|---|---|---|---|
| CRIT-02-§1.as-ext | As_ext = (ρreq − ρmin)·em·Lm/2 | 02 §1 | T | not computed (ρreq comes from the ETABS shear-wall design, not read) | `core.predim_nucleo` / `criterio::as_ext` | new (engine function; needs ρreq from the engineer) |
| CRIT-02-§1.arreglo | 13 arrangements (6/8/10/12 of 5/8", 3/4", 1"; 20Ø3/4"); how to choose ⚠ | 02 §1 | V | layout search by P-M cost over a bar grid | smallest arrangement covering As_ext (proposal, `pendiente` warning) | new in `predim_nucleo` only |
| CRIT-02-§2 | As_alma = 0.0025·100·em; s = Ab·capas·100/As_alma; ρv = capas·Ab/(s·em) | 02 §2 | T | web vertical minimum by shear threshold: ρv ≥ 0.0025 if Vu > 0.27√f'c·Acw else 0.0015 (E.060) | ρv ≥ 0.0025 always in `check_web` and in layout filtering; `predim_nucleo` reproduces the s/ρv chain | stricter than E.060 at low shear (no warning needed) |
| CRIT-02-§2.s-final | s_final ⚠: assumed the list value ≤ s_inicial | 02 §2 | V | — | floor to the list | as CRIT-00-§7 |
| CRIT-02-§3 | Edge zone 0.15·Lm, ρ_borde = As_borde/(em·0.15Lm) ≥ 1.6√f'c/fy | 02 §3 | T | `rho_min_end`, bars within 0.15·Lm over web·0.15·Lm | same | none |
| CRIT-02-§4.orden | Corners, then cores, then centred web | 02 §4 | T | `etabs_section.place_bars` places cores at free ends and joints, web between | same | adapter, not engine: not claimed as applied by the engine |
| CRIT-02-§4.15cm | Max 15 cm clear between restrained bars | 02 §4 | T | only hx ≤ min(2b/3, 35) | restrained bars along the wall at most 15 + db apart (crossties placed accordingly; cores whose neighbouring bars are farther are reported as needing closer bars) | stricter: more crossties / closer core bars. Read as the clear distance between restrained bars along the wall (the source wording is loose) |
| CRIT-02-§5.phi | φ 0.75 compression / 0.9 tension (step) of the sheet | 02 §5.1 | V | φ per E.060 9.3.2 (0.70 to 0.90) | unchanged | pending: the source asks to confirm before changing |
| CRIT-02-§5.demandas | Which moment goes with which curve | 02 §5.2 | V | strong axis M3 with the 90° curve, weak M2, both checked | unchanged | pending |
| CRIT-02-§5.aceptacion | All points inside the design curve | 02 §5.3 | T | `verify`, D/C ≤ 1 on both axes (+ biaxial) | same | none |
| CRIT-02-§5.nivel | Which story is verified | 02 §5.4 | V | every story of the group | same | pending (engine verifies all) |
| CRIT-02-§6.iteracion | How to iterate (bigger bars, smaller s) | 02 §6 | T | grid search + `redesign` + `improve` | same | not a rule; proposals only |
| CRIT-02-§7 | Variation along height, laps, anchorage | 02 §7 | P | not covered | not covered | pending (no criterion in the repository) |

### 03 acero transversal

| Id | Criterion | Source | Status | Today | Under `ingeniero` | Difference |
|---|---|---|---|---|---|---|
| CRIT-03-§1.2-2 | Vu_d = Vu·min(Mn/Mua, R); Vc = 0.53√f'c·b·d/1000; Vs = Vu_d/0.85 − Vc; s = Av·fy·d/(Vs·1000); b = em, d = 0.8·Lm; Av = ramales·Ab (π·d²/4) | 03 §1 | T | factor clamped to [1, R], only inside the critical height (E.060 21.9.5.3) with the base factor; Vc = α_c·√f'c·Acw (0.8 squat … 0.53 slender); ρh = max(Vs/(Acw·fy), E.060 minimum); s floored to 2.5 | factor min(Mn/Mua, R) at every level (R = the input, default 6), Vc/Vs/s as written (d = 0.8·Acw/t for several webs), s from the list | different Vc and s; amplification at every level (more conservative above the critical height: `info` note); no lower clamp (factor < 1 applied, `e060` warning `E060_2009.21.9.5.3`) |
| CRIT-03-§1.3-3 | Direction 3-3 (b = Lm, d = em − rec) | 03 §1 | V | not designed | not designed | pending ("is it intentional?"). The formula is tested with the P2C numbers but not applied |
| CRIT-03-§1.no-verifica | No Vn limit, no minimum ρh, no maximum spacing in the sheet | 03 §1 | P | all three enforced (E.060 11.10) | not enforced; compared with E.060 and reported as `e060` warnings (`E060_2009.11.10`, `.11.10.7`, `.11.10.10`) | less strict, warned |
| CRIT-03-§1.vs-cero | Vs ≤ 0 gives negative s; no rule | 03 §1 | P | ρh floor decides | spacing = list top (25 cm), `pendiente` warning | defined by the engine, flagged |
| CRIT-03-§1.s-final | From s to the final spacing and its cap ⚠ | 03 §1 | V | floor to 2.5, cap min(3t, 40) | floor to the list, cap 25 | list instead of grid; practice rule "s ≥ 10 or upsize the bar" becomes ≥ 7.5 |
| CRIT-03-§1.mua | Mua of the same combination or the maximum ⚠ | 03 §1 | V | `mua_at` option, engineer's decision | same option | none |
| CRIT-03-§2.hx | hx_max = min(2b/3, 35) | 03 §2 | T | same | same | none |
| CRIT-03-§2.so-smax | so = 10 + (35−hx)/3; s_max = min(6db, b/3, so) | 03 §2 | T | so clamped to 10–15; s floored to 2.5 | so unclamped; s floored to the list; if s > 15 an `e060` warning names `E060_2009.21.6.4`; no list value below 7.5 → warning and 2.5 grid | so up to 20 allowed |
| CRIT-03-§2.ash | Av1 = 0.3(Ag/Ach − 1)(f'c/fy)·s·bc, Av2 = 0.09·s·bc·f'c/fy | 03 §2 | T | same, tie area 0.71 etc. | same with the predim table (3 legs of 3/8" = 2.13 cm²) | areas of the tables |
| CRIT-03-§2.bc-hc | bc = b − 4, hc = h − 4 | 03 §2 | V | `cover_to_tie` 2 per side | same | none (b is the drawn core width, not the sheet's 25 cm) |
| CRIT-03-§3.notacion | `1Ø1/2"@0.175`, `16Ø3/4"`, `1 []Ø3/8"@.10` | 03 §3 | T | `16Ø1" + []Ø3/8" @ .10 (n tr …)` | core callouts `16Ø3/4" + 1 []Ø3/8" + 2Ø3/8"@.10`; horizontal bars `label` `1Ø3/8"@0.20` in the design result | text only |

### 04 placas irregulares

| Id | Criterion | Source | Status | Today | Under `ingeniero` | Difference |
|---|---|---|---|---|---|---|
| CRIT-04-§1.tramos | Predimension each tramo as its own wall | 04 §1 | P | the complete pier section is built from its panels and checked | same | pending: no per-tramo predimensioning |
| CRIT-04-§1.retorno | 40 cm flange return when isolating a tramo ⚠ | 04 §1 | V | none | none | pending |
| CRIT-04-§1.seccion-completa | Verify the complete L/T section with the unified pier forces | 04 §1 | T | `check_wall`, `check_wall_biaxial` on the whole section | same | none |
| CRIT-04-§2.eje2 | Local axis 2 of the pier points to +Y (rotate 90° otherwise) | 04 §2 | T | `etabs_section.to_local`: section y = local 2 | same | none (adapter) |
| CRIT-04-§2.curva-momento | Which curve (0°/90°) vs M2/M3 ⚠ | 04 §2 | V | M3 strong, M2 weak | same | pending |
| CRIT-04-§2.giro | Does the rotation sense matter for L sections ⚠ | 04 §2 | V | both moment signs designed | same | pending |

## Differences found (summary)

1. Cover 6 → 5 cm; bar areas (1/2" 1.29 → 1.27 / 1.2668, 3/4" 2.84 → 2.85 / 2.8502); 1 3/8" is not in the engineer's list.
2. Spacings come from the list 7.5-25 (step 2.5) rounded down, instead of a free 2.5 grid.
3. New: redundant wall × 1.25.
4. Boundary element: c from the engineer's closed form instead of strain compatibility; Leb rounded up to 5 cm.
5. Shear: Vc = 0.53√f'c·t·0.8Lm (E.060 used α_c), s from Av·fy·d/Vs, amplification min(Mn/Mua, R) at every level with no lower clamp.
6. Ties: so is not clamped to 10-15 cm; 15 cm clear between restrained bars along the wall.
7. Horizontal web: no minimum ratio, no spacing limit and no Vn limit in the sheet: reported as E.060 warnings, not enforced.
8. Vertical web minimum is 0.0025 at every shear level.

## Left pending (never silently assumed)

Listed in `criterio_registry()` with `implementado: false` and returned in every result's `criterio.pendientes`:
direction 3-3 shear, Vs ≤ 0 rule beyond the engine's flagged default, φ step, demand/curve pairing, story to verify,
per-tramo predimensioning and the 40 cm return, rotation sense, offsets 0.05/0.03, height variation/laps/anchorage
(no criterion in the repository). Also asked of the engineer: how the critical combination is chosen, whether one of
the two boundary criteria is enough, the adoption rule of Leb, how to choose the core arrangement, how s_final is
chosen and capped, the meaning of the 15 cm clear rule, and the 1 3/8" area.

## Findings of the source that matter (hallazgos_excel.md)

The source documents defects of its own Excel (Comb3 Min duplicated as Max in P2 COMPLETE; the ETABS c is not used; the
stored s_real 10 > s_max 9.53 is not flagged; the stored vertical tie check fails). PlacaIA does not reproduce them:
s ≤ s_max by construction, c is the engine's, and the worked examples use the Excel's formulas, not its stored states.

## Not covered by this change

The desktop app's "Archivos" flow (CDB + ETABS table opened in-process, `placaia-app` `service.rs`) still calls the
E.060 engine entry points: the selector is in "Desde ETABS" as requested.
