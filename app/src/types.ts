// Shapes returned by the Rust backend (app/src-tauri/src/service.rs). Units: cm, kg/cm², tonf, tonf·m.

export type Sign = "as_exported" | "inverted";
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

export interface Project {
  name: string;
  wall: Wall;
  piers: string[];
  pier: string | null;
  forces: PierForce[];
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
