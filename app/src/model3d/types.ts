// Shape of the building model document written by `placaia model3d --json` (python/placaia/building_model.py).
// Lengths are metres in global coordinates: x, y in plan and z up.

export type GroupStatus = "complete" | "revisar" | "aprobado";
export type Vec3 = [number, number, number];

export interface Story { name: string; z_bottom: number; z_top: number }

export interface ModelBar {
  x: number; y: number; z0: number; z1: number;
  /** Nominal diameter, m. */
  diameter: number; area: number; designation: string;
}

export interface ModelGroup {
  id: string; pier: string; title: string; stories: string[];
  found: boolean; reason: string | null;
  status: GroupStatus;
  approval: { id: number; engineer: string; cip: string | null; created_at: string } | null;
  layout: { core_bar: string; core_spacing: number; core_length: number; web_bar: string; web_spacing: number } | null;
  layout_label: string | null;
  ties: { bar: string | null; core_spacings_cm: number[]; min_spacing_cm: number | null } | null;
  shear: { story: string; bar: string; spacing: number; ok: boolean; basement?: boolean }[];
  max_dc: number | null; steel_kg: number | null; boundary_needed_cm: number | null;
  hm_m: number | null; delta_u_cm: number | null;
  /** PlacaIA section file of the group: what "Abrir" loads. */
  section: string | null;
  /** Plan outline (global m). Null when the group has no design. */
  polygon: [number, number][] | null;
  /** Confined cores as rectangles of four corners. */
  cores: [number, number][][];
  bars: ModelBar[];
  story_levels: Story[];
  z_bottom: number | null; z_top: number | null;
}

/** Rectangular column: b along global X at angle 0, h along Y; z0 to z1. */
export interface ContextColumn { name: string; section: string; x: number; y: number; z0: number; z1: number; b: number; h: number; angle_deg: number; nominal: boolean }
/** Beam between two joints, b wide and h deep, hanging below its line (top aligned). */
export interface ContextBeam { name: string; section: string; p1: Vec3; p2: Vec3; b: number; h: number; nominal: boolean }
/** Horizontal slab: plan outline, top elevation z and thickness. */
export interface ContextSlab { name: string; story: string; polygon: [number, number][]; z: number; thickness: number; nominal: boolean }
/** Vertical wall panel seen as a segment a-b in plan; `pier` is its ETABS pier label (null when it has none). */
export interface ContextWall { name: string; pier: string | null; story: string; a: [number, number]; b: [number, number]; z0: number; z1: number; thickness: number; nominal: boolean }

/** A story's diaphragm at its center of mass: displacement (m) and rotation about Z (rad) from ETABS, plus where it sits (m). */
export interface SismoStory { story: string; diaphragm: string; ux: number; uy: number; rz: number; x: number; y: number }
/** Response-spectrum case (or SDX/SDY-like combination): displacements of each story, maximum step. */
export interface SismoCase { id: string; name: string; kind: "spectrum" | "combo"; stories: SismoStory[] }
/** Modal shape: arbitrary amplitude (ETABS normalization), with its period in seconds when the table gave it. */
export interface SismoMode { id: string; mode: number; case: string; period: number | null; stories: SismoStory[] }
/** One story drift row after the engine's check (E.030-2018 arts. 31 and 32; the articles are unverified). */
export interface SismoDriftRow { case: string; story: string; direction: string; elastic: number; inelastic: number; limit: number; ratio: number; ok: boolean }
export interface SismoDerivas {
  parametros: { factor: number; material: string; limite: number };
  filas: SismoDriftRow[];
  articulos: { code: string; description: string; verified: boolean; reference: string }[];
}
/** Seismic response read from ETABS (`sismo` of modelo_etabs.json, placaia-sismo/1, metres and radians). */
export interface SismoModel {
  format: "placaia-sismo/1";
  cases: SismoCase[];
  modes: SismoMode[];
  /** Elastic drift (Δ/h) per case, story and direction. */
  drifts: { case: string; story: string; direction: string; elastic: number }[];
  /** The engine's check of those drifts; null when no inelastic factor was known. */
  derivas: SismoDerivas | null;
  warnings: string[];
}

/** Geometry of the whole ETABS model (`modelo_etabs.json`, placaia-context/1, metres). Context only: nothing here is a design result. */
export interface ContextModel {
  format: "placaia-context/1";
  model: string;
  stories: Story[];
  columns: ContextColumn[]; beams: ContextBeam[]; slabs: ContextSlab[]; walls: ContextWall[];
  bounds: { min: Vec3; max: Vec3 };
  warnings: string[];
  /** Seismic response of the analysed model; absent when ETABS had no results or it was skipped. */
  sismo?: SismoModel | null;
}

export interface ModelPier {
  pier: string; status: GroupStatus;
  hm_m: number | null; delta_u_cm: number | null; seismic_case: string | null; base_m: number;
  groups: ModelGroup[];
}

export interface BuildingModel {
  format: "placaia-model3d/1";
  model: string; source_dir: string;
  stories: Story[]; piers: ModelPier[];
  skipped: Record<string, string>; warnings: string[];
  /** The rest of the ETABS model; null (or absent) until the geometry is loaded from ETABS. */
  context?: ContextModel | null;
  bounds: { min: Vec3; max: Vec3 };
  summary: { groups: number } & Record<GroupStatus, number>;
}

export interface IfcExport { path: string; storeys: number; walls: number; bars: number; columns?: number; beams?: number; slabs?: number }

/** An IFC file read for the viewer: where it came from and its text. */
export interface IfcFile { path: string; text: string }

/** What loading the geometry from ETABS saved. */
export interface ContextInfo { path: string; counts: Record<string, number>; warnings: string[] }
