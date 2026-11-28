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

export interface CheckRow {
  story: string; combo: string; location: string;
  pu: number; m3: number; m2: number;
  dc_strong: number; dc_weak: number; passes: boolean;
}

export interface Summary {
  passes: boolean; combinations: number; failures: number;
  max_demand_capacity: number; steel_area: number; rho: number;
}

export interface Analysis { sign: Sign; summary: Summary; strong: Diagram; weak: Diagram; checks: CheckRow[] }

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
