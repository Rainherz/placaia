// Shapes returned by the Rust backend (app/src-tauri/src/service.rs). Units: cm, kg/cm², tonf, tonf·m.

export type Sign = "as_exported" | "inverted";
/** Which sign conventions a biaxial check evaluates; "both" reports them side by side. */
export type SignRequest = Sign | "both";
export type Axis = "strong" | "weak";
export type Point = [number, number]; // (M, P)

export interface Rect { x: number; y: number; w: number; h: number }
export interface Bar { x: number; y: number; area: number; designation: string }

export interface Wall {
  section: { rects: Rect[]; bars: Bar[] };
  material: { fc: number; fy: number };
  polygon: Point[];
}

export interface PierForce {
  story: string; pier: string; combo: string; location: string;
  p: number; v2: number; v3: number; t: number; m2: number; m3: number;
}

/** Where a PlacaIA section file (built from the ETABS model) came from; absent for CSiCOL sections. */
export interface SectionSource {
  etabs_model: string; pier: string; story: string; stories: string[];
  axis_angle: number; panels: number; layout: unknown;
}

export interface Project {
  name: string;
  /** Engine layout revision currently applied (null: as read from the file). */
  revision?: number | null;
  /** `cdb` holds the section file, either a CSiCOL .CDB or a PlacaIA .json. */
  sources: { cdb: { name: string; sha256: string }; etabs: { name: string; sha256: string } };
  wall: Wall;
  section_source?: SectionSource | null;
  piers: string[];
  pier: string | null;
  forces: PierForce[];
  /** True when the forces came from the section .json itself (no separate ETABS table). */
  forces_in_section?: boolean;
}

export interface Diagram { nominal: Point[]; design: Point[]; p0: number; pt: number; phi_pn_max: number }

export interface BarState { strain: number; stress: number; yielded: boolean }
/** Nominal strain state at a combination's Pu (M3): what the section view draws. */
export interface SectionState {
  end: "low" | "high"; c: number; a: number; edge: number; neutral_axis: number;
  concrete_force: number; bars: BarState[];
}

export interface CheckRow {
  story: string; combo: string; location: string;
  pu: number; m3: number; m2: number;
  dc_strong: number; dc_weak: number; passes: boolean;
  state?: SectionState | null;
}

export interface Summary {
  passes: boolean; combinations: number; failures: number;
  max_demand_capacity: number; steel_area: number; rho: number;
}

export interface Analysis {
  sign: Sign; summary: Summary; strong: Diagram; weak: Diagram; checks: CheckRow[];
  /** Zone of each bar (cores and web) as the engine reads the layout. */
  zones?: Zone[];
  /** Confinement ties of each end core, designed as a special boundary element. */
  ties?: CoreTies[];
}

/** One rectangular stretch of a core, in section coordinates (cm), and the legs it needs. */
export interface TiePiece {
  x: number; y: number; w: number; h: number;
  b: number; l: number; hx: number; hx_ok: boolean; s: number;
  legs_b: number; legs_l: number; rows_b: number; rows_l: number;
}
export interface CoreTies {
  zone: Zone; pieces: TiePiece[]; smallest_bar: string; tie: string;
  s: number; hx_ok: boolean; legs_fit: boolean;
}
/** Transverse reinforcement an end gets (E.060 21.9.7.6). */
export type EndDetail = "special" | "ordinary" | "none";

export const dcOf = (c: CheckRow) => Math.max(c.dc_strong, c.dc_weak);

export interface ShearParams { story: string; hm: number; r: number; bar: string; layers: number }
export interface ShearResult {
  amplification: number; vu: number; alpha_c: number; vc: number; vs: number; rho_h: number;
  spacing_required: number; spacing_max: number; spacing: number; within_max_strength: boolean;
}
export interface WallShear { governing: PierForce; mn: number; lm: number; thickness: number; result: ShearResult }

export interface BoundaryParams { story: string; location: string; delta_u: number; hm: number }
export interface EndCheck {
  end: "low" | "high"; c_max: number; governing: string | null; c_limit: number;
  needs_by_displacement: boolean; stress_max: number; needs_by_stress: boolean;
  length: number; rho_end: number; rho_ok: boolean;
  /** Transverse reinforcement this end gets. */
  detail?: EndDetail;
}

/** One biaxial combination. `demand_capacity` is null when Pu is outside the design range (no capacity). */
export interface BiaxialRow {
  story: string; combo: string; location: string;
  pu: number; mu2: number; mu3: number; capacity: number;
  demand_capacity: number | null; inside: boolean;
}
export interface BiaxialSignResult {
  sign: Sign; passes: boolean; combinations: number; failures: number;
  max_demand_capacity: number | null; governing: BiaxialRow[];
}
/** A code article applied by the engine; `verified: false` until checked line by line against the official text. */
export interface Article { code: string; description: string; verified: boolean; reference: string }
export interface BiaxialReport { angles: number; signs: BiaxialSignResult[]; articles: Article[] }

export const BARS = ['3/8"', '1/2"', '5/8"', '3/4"', '1"'];

export interface SourceFile { name: string; sha256: string }
export interface ApprovalRequest {
  engineer: string; cip: string | null; notes: string; sign_confirmed: boolean;
  hm: number | null; delta_u: number | null;
}
export interface ApprovalRecord {
  id: number; created_at: string; engine_version: string; pier: string; sign: Sign;
  passes: boolean; max_demand_capacity: number; failures: number; combinations: number; steel_area: number;
  engineer: string; cip: string | null; notes: string; cdb: SourceFile; etabs: SourceFile;
  hm: number | null; delta_u: number | null;
}

// ---- "Dibujar en AutoCAD": approved groups sent through `placaia draw` (src-tauri/src/autocad.rs) ----

/** An approval the engineer signed and the section file it covers. */
export interface AutocadItem { approval_id: number; section: string }
export interface AutocadOutcome {
  /** `autocad`: drawn in the open drawing. `dxf`: AutoCAD was closed and a DXF was written instead. */
  mode: "autocad" | "dxf";
  drawn: number; autocad_open: boolean; drawing: string | null; dxf: string | null; warning: string | null;
  /** `true` for an unsigned draft: stamped "BORRADOR - SIN APROBAR", no engineer, CIP or approval id. */
  draft?: boolean;
  details: { name: string; title: string; approval_id: number | null; engineer?: string | null; cip?: string | null }[];
  /** What the engineer reads, written by the backend. */
  message: string;
}

// ---- "Desde ETABS": the PlacaIA command line run by the backend (app/src-tauri/src/etabs.rs) ----

export type CliSource = "env" | "setting" | "path";
export interface CliInfo { program: string; source: CliSource }

export interface EtabsStatus {
  model: string; version: string | null; analysed: boolean;
  piers: string[]; stories: string[]; combos: string[];
  /** Read-only hints from the model; absent when the installed `placaia` predates them. */
  suggested?: Suggested | null;
}

export type ComboKind = "seismic" | "gravity" | "service" | "envelope" | "other";
export interface SuggestedCombo { name: string; selected: boolean; kind: ComboKind; reason: string }
/** Spectrum behind a response-spectrum case; `peak`/`plateau_g` only exist for user-defined functions. */
export interface Spectrum { function: string; peak: number | null; scale_factor: number | null; plateau_g: number | null }
export interface SeismicCase { name: string; direction: string | null; spectrum: Spectrum | null }
export interface SuggestedPier { pier: string; from_story: string; to_story: string; stories: number }
export interface Suggested {
  combos: SuggestedCombo[]; seismic_cases: SeismicCase[]; piers: SuggestedPier[];
  /** A folder next to the model file for the results. */
  out_dir: string | null;
  /** What could not be read from the model. */
  warnings: string[];
}

/** R, the δu factor, the regularity it came from and the basements last used with a model: offered back to confirm, never applied silently. */
export interface LastUsed {
  r: number | null; drift_factor: number | null;
  /** "regular" (δu = 0.75 R × Δe) or "irregular" (0.85 R). Absent in files saved before the selector. */
  regularity?: "regular" | "irregular" | null;
  /** Number of lowest stories that are basements. */
  basements?: number | null;
}

export interface EtabsDisplacement {
  pier: string; hm_m: number; two_stories_m: number;
  /** Elastic top displacement (cm) of the governing case; δu is this times the engineer's factor. */
  top_elastic_displacement_cm: number; seismic_case: string; per_case: Record<string, number>;
}

export type MuaCriterion = "base" | "critical_max";

/** Design rules: the engineer's criteria (repository Proyecto_BIM, the default) or the E.060 behaviour of before. */
export type Criterio = "ingeniero" | "e060";

/** A warning of the design criterion, raised by the engine: a point the source leaves open (`pendiente`),
 * an E.060 article the engineer's rule is less strict than (`e060`), or a note (`info`). */
export interface CriterioAdvertencia {
  criterio: string; tipo: "pendiente" | "e060" | "info"; articulo: string | null; mensaje: string;
  /** How many cases the engine grouped into this one line. */
  casos?: number;
}

/** One criterion of the engineer's repository, with its source status. PlacaIA never marks it verified. */
export interface CriterioRef {
  id: string; descripcion: string; fuente: string;
  estado: "pendiente_de_confirmar" | "verificar" | "pendiente";
  implementado: boolean; verificado: boolean; referencia: string;
}

/** What a result was computed with: profile, criteria applied, points left open and the engine's warnings. */
export interface CriterioBlock {
  perfil: Criterio; etiqueta: string; redundante: boolean;
  criterios: CriterioRef[]; pendientes: CriterioRef[]; advertencias: CriterioAdvertencia[];
}

export interface EtabsDesignRequest {
  /** One pier, or null for every wall of the model. */
  pier: string | null;
  r: number; drift_factor: number;
  combos: string[]; seismic: string[];
  /** Confirmed sign conventions; empty designs for both. */
  signs: Sign[];
  mua_at: MuaCriterion | null;
  /** Design rules; omitted leaves the command line's default (the engineer's criteria). */
  criterio?: Criterio | null;
  /** A redundant wall multiplies P, M and V by 1.25. */
  redundante?: boolean;
  /** Number of lowest building stories that are basements (the engineer states it; 0 = none). */
  basements?: number;
  out_dir: string;
}

export interface EtabsGroup {
  stories: string[]; title: string | null; found: boolean; reason: string | null;
  layout: { core_bar: string; core_spacing: number; core_length: number; web_bar: string; web_spacing: number } | null;
  max_demand_capacity: Partial<Record<Sign, number | null>>;
  /** null: no capacity at some Pu (unbounded ratio), which fails. */
  biaxial_demand_capacity: Partial<Record<Sign, number | null>>;
  flexure_ok: boolean; biaxial_ok: boolean;
  shear: { story: string; bar: string; spacing: number; ok: boolean; basement?: boolean; status?: string | null }[]; shear_ok: boolean;
  boundary_needed_cm: number; cores_failing_hx: unknown[];
  /** Warnings of the design criterion for this group. */
  advertencias?: CriterioAdvertencia[];
  steel: { total_kg: number; concrete_m3?: number | null } | null;
  /** PlacaIA section file of the group: what "Abrir" loads. */
  section: string | null; dxf: string | null; memoria: string | null;
}

export interface EtabsPier {
  pier: string; found: boolean; complete: boolean;
  hm_m: number | null; delta_u_cm: number | null; seismic_case: string | null;
  steel_total_kg: number; infeasible_stories: string[]; advice: string | null;
  groups: EtabsGroup[];
  criterio?: CriterioBlock | null;
}

export interface EtabsDesign {
  out_dir: string; piers: EtabsPier[]; skipped: Record<string, string>;
  takeoff: string | null; steel_total_kg: number; complete: boolean;
  /** Criterion block of the whole design: profile, criteria applied, warnings of every wall. */
  criterio?: CriterioBlock | null;
}

/** The last design read back from its folder, with the files already generated next to it (null: not yet). */
export interface SavedDesign {
  design: EtabsDesign; modified_ms: number | null; diagrams: string | null; ifc: string | null; dxf: string | null;
}

/** Unit prices of the budget card, in S/. */
export interface Precios { acero: number; concreto: number; bombeo: number; bombeo_on: boolean }

/** Why a way of designing the pier is offered. `requires_engineer_decision`: Mua criterion and section changes are
 * the engineer's call; PlacaIA lists them and never picks. */
export interface EtabsAlternative {
  id: string; label: string; kind: "baseline" | "groups" | "grid" | "mua";
  changes: string[]; requires_engineer_decision: boolean;
  decision: "mua_criterion" | "section_change" | null; note: string | null;
  mua_at: MuaCriterion | null;
  found: boolean; complete: boolean; shear_ok: boolean;
  steel_total_kg: number; max_demand_capacity: number; delta_steel_kg: number; delta_max_demand_capacity: number;
  /** 1 = best of the comparison (the current design takes part in it). */
  rank: number;
  files: { sections: string[]; dxf: string[]; memoria: string[] };
  run_id: string | null;
  /** Full outcome of the pier with this alternative (groups and files): what replaces the row. */
  design: EtabsPier | null;
  /** resultado_design.json of this design: the baseline of a later improvement. */
  design_file: string | null;
}

/** Web thickness the engine's shear design accepts where Vn max is exceeded. A suggestion about the model: never applied. */
export interface EtabsSectionChange {
  found: boolean; step_cm: number; max_extra_cm: number;
  groups: { stories: string[]; failing_stories: string[]; current_thickness_cm: number; needed_thickness_cm: number | null; found: boolean }[];
  requires_engineer_decision: boolean; applied: boolean; note: string;
}

export interface EtabsImprovement {
  pier: string; mua_at: MuaCriterion;
  baseline: EtabsAlternative; alternatives: EtabsAlternative[];
  /** Ids best first, the current design included. */
  ranking: string[]; suggested: string | null; notes: string[];
  section_change: EtabsSectionChange | null;
}

/** The design the engineer ran, for one pier, plus the earlier result to reuse as the baseline. */
export interface EtabsImproveRequest extends EtabsDesignRequest { baseline: string | null }

/** Values of the ETABS design that pre-fill the shear and boundary panels (the engineer can edit them). */
export interface DesignHint {
  hm: number; delta_u: number; r: number | null;
  /** Boundary length (cm) the engine required for the group (Lb), when known. */
  boundary_cm?: number | null;
}

export type Zone = "low_end" | "web" | "high_end";
export interface RedesignStep {
  action: "upsize" | "downsize" | "reshape"; zone: Zone;
  changes: { from: string; to: string; count: number }[];
  reason: string; steel_area: number; max_demand_capacity: number; failures: number;
}
export interface LayoutSnapshot { steel_area: number; max_demand_capacity: number; failures: number; passes: boolean }
/** Layout revision proposed by the engine (stored in SQLite with both versions). */
export interface Revision {
  id: number; created_at: string; engine_version: string; pier: string; sign: Sign; cdb_sha256: string;
  before: LayoutSnapshot; after: LayoutSnapshot & { zones: Zone[] };
  /** Zones the engineer asked to keep, and what the engine did. */
  steps: {
    locked: Zone[]; core_length_low?: number | null; core_length_high?: number | null;
    core_min_size?: string | null; max_size?: string | null; steps: RedesignStep[];
  };
  section_before: Wall["section"]; section_after: Wall["section"];
  applied: boolean;
}

/** An engine proposal and the analysis of its layout, to preview before deciding. */
export interface Proposal { revision: Revision; analysis_after: Analysis }

/** What the engineer asks of a proposal: zones kept as they are and core lengths (cm). */
export interface RedesignOptions {
  locked: Zone[]; core_length_low?: number | null; core_length_high?: number | null;
  /** Smallest bar accepted in the cores and largest anywhere, e.g. '3/4"'. */
  core_min_size?: string | null; max_size?: string | null;
}
/** Bar size limits the engineer asks of a proposal. */
export interface SizeLimits { min: string | null; max: string | null }
