// Seismic response in the 3D view: which cases the model offers, the displacement of every story, the transform that moves
// a point of the building with its story, the animation phase and the per-story legend. Pure functions. Nothing is
// computed about the design here: displacements come from ETABS and the drift check (ok / ratio) is the engine's.
import type { SismoModel, SismoStory, Story, Vec3 } from "./types";

export const NONE = "none";
export const TARGET_FRACTION = 0.03; // the automatic scale shows the largest displacement as this share of the height

export interface CaseOption { id: string; label: string; kind: "spectrum" | "combo" | "mode"; period: number | null }

/** Selector entries after "Ninguno": every spectrum case and combination, then the modes with their period. */
export function caseOptions(s: SismoModel | null | undefined): CaseOption[] {
  if (!s) return [];
  const cases = s.cases.map((c): CaseOption => ({ id: c.id, label: c.name, kind: c.kind, period: null }));
  const modes = s.modes.map((m): CaseOption => ({
    id: m.id, kind: "mode", period: m.period,
    label: m.period === null ? `Modo ${m.mode}` : `Modo ${m.mode} (T = ${m.period.toFixed(2)} s)`,
  }));
  return [...cases, ...modes];
}

/** Story rows of a case or mode, or [] for an unknown id. */
function rowsOf(s: SismoModel, id: string): SismoStory[] {
  return s.cases.find((c) => c.id === id)?.stories ?? s.modes.find((m) => m.id === id)?.stories ?? [];
}

/** Displacement field of a story level (its top): translation of the center of mass and rotation about Z. */
export interface Level { z: number; ux: number; uy: number; rz: number; cx: number; cy: number }

/** Levels bottom-up for a case: the base (no movement) and the top of every story ETABS gave a diaphragm for. */
export function levelsFor(s: SismoModel | null | undefined, stories: Story[], id: string): Level[] {
  if (!s || stories.length === 0) return [];
  const rows = new Map(rowsOf(s, id).map((r) => [r.story, r]));
  const levels: Level[] = [];
  for (const st of [...stories].sort((a, b) => a.z_top - b.z_top)) {
    const r = rows.get(st.name);
    if (r) levels.push({ z: st.z_top, ux: r.ux, uy: r.uy, rz: r.rz, cx: r.x, cy: r.y });
  }
  if (levels.length === 0) return [];
  const base = Math.min(...stories.map((st) => st.z_bottom));
  return [{ z: base, ux: 0, uy: 0, rz: 0, cx: levels[0].cx, cy: levels[0].cy }, ...levels];
}

/** Largest horizontal movement of the building in `levels` (centre translation plus rotation at `radius` metres from it). */
export function peakMovement(levels: Level[], radius: number): number {
  return levels.reduce((m, l) => Math.max(m, Math.hypot(l.ux, l.uy) + Math.abs(l.rz) * radius), 0);
}

/** Scale that draws the largest movement as ~3 % of the building height (1 when there is nothing to scale). */
export function autoScale(levels: Level[], height: number, radius: number): number {
  const peak = peakMovement(levels, radius);
  if (!(peak > 0) || !(height > 0)) return 1;
  const raw = (TARGET_FRACTION * height) / peak;
  const digits = Math.floor(Math.log10(raw)); // two significant digits keep the slider value readable
  const step = 10 ** (digits - 1);
  return Math.max(step, Math.round(raw / step) * step);
}

/** Slider limits around the automatic scale: a tenth to five times. */
export function scaleRange(auto: number): { min: number; max: number; step: number } {
  return { min: auto / 10, max: auto * 5, step: auto / 20 };
}

export function formatScale(v: number): string {
  return v >= 100 ? Math.round(v).toString() : v >= 10 ? v.toFixed(0) : v.toFixed(1);
}

/** Moves a point with its story. `anchor` (a z) makes the point follow that level only, for slabs and beams that
 * move as one rigid piece; without it the movement is interpolated linearly between story levels. */
export type Warp = (p: Vec3, anchor?: number) => Vec3;

export interface Deform {
  warp: Warp;
  /** Elevations of the story levels: tall elements are cut there so their bend follows the stories. */
  zs: number[];
}

const IDENTITY: Warp = (p) => p;

export function makeDeform(levels: Level[], scale: number): Deform {
  if (levels.length === 0 || scale === 0) return { warp: IDENTITY, zs: levels.map((l) => l.z) };
  const field = (z: number): Omit<Level, "z"> => {
    if (z <= levels[0].z) return levels[0];
    const top = levels[levels.length - 1];
    if (z >= top.z) return top;
    let i = 1;
    while (levels[i].z < z) i++;
    const a = levels[i - 1], b = levels[i];
    const t = (z - a.z) / (b.z - a.z);
    const mix = (u: number, v: number) => u + (v - u) * t;
    return { ux: mix(a.ux, b.ux), uy: mix(a.uy, b.uy), rz: mix(a.rz, b.rz), cx: mix(a.cx, b.cx), cy: mix(a.cy, b.cy) };
  };
  const warp: Warp = (p, anchor) => {
    const f = field(anchor ?? p[2]);
    const th = f.rz * scale, c = Math.cos(th), s = Math.sin(th);
    const dx = p[0] - f.cx, dy = p[1] - f.cy;
    return [f.cx + dx * c - dy * s + f.ux * scale, f.cy + dx * s + dy * c + f.uy * scale, p[2]];
  };
  return { warp, zs: levels.map((l) => l.z) };
}

/** Seconds of one drawn oscillation: modes beat in proportion to their period (slowed down), spectra at a fixed pace. */
export function animationPeriod(modePeriod: number | null | undefined): number {
  if (typeof modePeriod === "number" && modePeriod > 0) return Math.min(6, Math.max(1.5, modePeriod * 3));
  return 2.5;
}

/** Share of the maximum shape at `tSec` seconds: sinusoidal, 0 at the start, +1 and -1 at the extremes. */
export function animationFactor(tSec: number, period: number): number {
  if (!(period > 0)) return 1;
  return Math.sin((2 * Math.PI * tSec) / period);
}

export interface LegendRow {
  story: string;
  /** Horizontal displacement of the story's center of mass, cm. */
  dispCm: number;
  /** Inelastic drift when the engine checked it, else the elastic one from ETABS (Δ/h). */
  drift: number | null;
  checked: boolean;
  limit: number | null;
  /** Engine verdict of the governing direction; null when the drift was not checked. */
  ok: boolean | null;
}

/** Per story, top first: displacement of a case and its drift with the engine's verdict. Modes have no drifts. */
export function legendRows(s: SismoModel | null | undefined, id: string): LegendRow[] {
  if (!s) return [];
  const rows = s.cases.find((c) => c.id === id)?.stories ?? [];
  const out: LegendRow[] = rows.map((r) => {
    const checks = (s.derivas?.filas ?? []).filter((f) => f.case === id && f.story === r.story);
    const worst = checks.reduce<(typeof checks)[number] | null>((w, f) => (w === null || f.ratio > w.ratio ? f : w), null);
    if (worst) return { story: r.story, dispCm: Math.hypot(r.ux, r.uy) * 100, drift: worst.inelastic, checked: true, limit: worst.limit, ok: worst.ok };
    const elastic = s.drifts.filter((d) => d.case === id && d.story === r.story).reduce((m, d) => Math.max(m, d.elastic), -1);
    return { story: r.story, dispCm: Math.hypot(r.ux, r.uy) * 100, drift: elastic >= 0 ? elastic : null, checked: false, limit: null, ok: null };
  });
  return out.reverse();
}
