// From the building model to what is painted: translucent wall prisms, rebar segments and core outlines,
// sorted for the painter's algorithm, plus picking. Pure functions over the model and the camera.
import { project, toEye, type Camera, type Viewport } from "./camera";
import type { BuildingModel, GroupStatus, ModelGroup, Vec3 } from "./types";

export type Rgb = [number, number, number];

const COLORS: Record<GroupStatus, Rgb> = {
  complete: [47, 125, 91], // design meets every check
  revisar: [214, 78, 36], // something to review
  aprobado: [31, 95, 174], // signed by the engineer
};
export const REBAR_RGB: Rgb = [38, 46, 58];

export const statusColor = (s: GroupStatus): Rgb => COLORS[s];

/** A wall group as a vertical prism over its plan outline, cut at the section level. */
export interface Prism {
  group: ModelGroup;
  /** Counter-clockwise plan outline, m. */
  outline: [number, number][];
  z0: number;
  z1: number;
  /** True when the cutting level lowered the top of the wall. */
  clipped: boolean;
}

export interface Scene { prisms: Prism[] }

const area = (poly: [number, number][]) =>
  poly.reduce((s, [x, y], i) => { const [x1, y1] = poly[(i + 1) % poly.length]; return s + x * y1 - x1 * y; }, 0) / 2;

/** Walls with a design, up to the cutting level `cutZ` (null: the whole building). */
export function buildScene(model: BuildingModel, cutZ: number | null): Scene {
  const prisms: Prism[] = [];
  for (const pier of model.piers) {
    for (const g of pier.groups) {
      if (!g.polygon || g.z_bottom === null || g.z_top === null) continue;
      if (cutZ !== null && cutZ <= g.z_bottom + 1e-9) continue;
      const z1 = cutZ === null ? g.z_top : Math.min(g.z_top, cutZ);
      const outline = area(g.polygon) < 0 ? [...g.polygon].reverse() : g.polygon;
      prisms.push({ group: g, outline, z0: g.z_bottom, z1, clipped: z1 < g.z_top });
    }
  }
  return { prisms };
}

export type Layer = "back" | "bars" | "core" | "front";

export interface DrawItem {
  kind: "face" | "line";
  layer: Layer;
  group: string;
  selected: boolean;
  /** Screen points. */
  pts: { x: number; y: number }[];
  closed: boolean;
  color: Rgb;
  alpha: number;
  width: number;
}

interface Face { pts: Vec3[]; normal: Vec3; center: Vec3 }

function faces(p: Prism): Face[] {
  const out: Face[] = [];
  const n = p.outline.length;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = p.outline[i];
    const [bx, by] = p.outline[(i + 1) % n];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    out.push({
      pts: [[ax, ay, p.z0], [bx, by, p.z0], [bx, by, p.z1], [ax, ay, p.z1]],
      normal: [(by - ay) / len, -(bx - ax) / len, 0], // CCW outline: the outside is to the right of each edge
      center: [(ax + bx) / 2, (ay + by) / 2, (p.z0 + p.z1) / 2],
    });
  }
  const cx = p.outline.reduce((s, q) => s + q[0], 0) / n;
  const cy = p.outline.reduce((s, q) => s + q[1], 0) / n;
  out.push({ pts: p.outline.map(([x, y]) => [x, y, p.z1] as Vec3), normal: [0, 0, 1], center: [cx, cy, p.z1] });
  out.push({ pts: [...p.outline].reverse().map(([x, y]) => [x, y, p.z0] as Vec3), normal: [0, 0, -1], center: [cx, cy, p.z0] });
  return out;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function screen(c: Camera, view: Viewport, pts: Vec3[]): { x: number; y: number; depth: number }[] | null {
  const out = [];
  for (const q of pts) {
    const s = project(c, q, view);
    if (!s) return null; // a vertex behind the eye: skip the whole shape
    out.push(s);
  }
  return out;
}

const avgDepth = (pts: { depth: number }[]) => pts.reduce((s, q) => s + q.depth, 0) / pts.length;

/** Everything to paint for this view, far walls first. Per wall: faces turned away, rebar and cores, then faces
 * turned toward the eye, so translucent concrete lies over the steel behind it. */
export function frame(scene: Scene, cam: Camera, view: Viewport, selected: string | null): DrawItem[] {
  const ordered = scene.prisms
    .map((p) => {
      const mid: Vec3 = [p.outline.reduce((s, q) => s + q[0], 0) / p.outline.length, p.outline.reduce((s, q) => s + q[1], 0) / p.outline.length, (p.z0 + p.z1) / 2];
      return { p, depth: project(cam, mid, view)?.depth ?? Infinity };
    })
    .filter((e) => e.depth !== Infinity)
    .sort((a, b) => b.depth - a.depth);

  const items: DrawItem[] = [];
  for (const { p } of ordered) {
    const sel = p.group.id === selected;
    const color = COLORS[p.group.status];
    const all = faces(p).map((f) => ({ f, front: dot(f.normal, toEye(cam, f.center)) > 0 }));
    const push = (layer: Layer, pts: { x: number; y: number }[], extra: Partial<DrawItem> & Pick<DrawItem, "kind" | "closed" | "color" | "alpha" | "width">) =>
      items.push({ layer, group: p.group.id, selected: sel, pts, ...extra });

    for (const { f } of all.filter((e) => !e.front)) {
      const s = screen(cam, view, f.pts);
      if (s) push("back", s, { kind: "face", closed: true, color, alpha: sel ? 0.22 : 0.08, width: sel ? 1.6 : 0.8 });
    }
    for (const b of p.group.bars) {
      if (b.z0 >= p.z1) continue;
      const s = screen(cam, view, [[b.x, b.y, b.z0], [b.x, b.y, Math.min(b.z1, p.z1)]]);
      if (s) push("bars", s, { kind: "line", closed: false, color: REBAR_RGB, alpha: 0.9, width: sel ? 1.8 : 1.2 });
    }
    for (const core of p.group.cores) {
      const s = screen(cam, view, core.map(([x, y]) => [x, y, p.z1] as Vec3));
      if (s) push("core", s, { kind: "line", closed: true, color: REBAR_RGB, alpha: 0.7, width: 1 });
    }
    for (const { f } of all.filter((e) => e.front)) {
      const s = screen(cam, view, f.pts);
      if (s) push("front", s, { kind: "face", closed: true, color, alpha: sel ? 0.42 : 0.2, width: sel ? 2 : 1 });
    }
  }
  return items;
}

function inside(poly: { x: number; y: number }[], x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

/** The nearest wall under the screen point, or null. */
export function pickGroup(scene: Scene, cam: Camera, view: Viewport, x: number, y: number): string | null {
  let best: { id: string; depth: number } | null = null;
  for (const p of scene.prisms) {
    for (const f of faces(p)) {
      if (dot(f.normal, toEye(cam, f.center)) <= 0) continue;
      const s = screen(cam, view, f.pts);
      if (!s || !inside(s, x, y)) continue;
      const depth = avgDepth(s);
      if (!best || depth < best.depth) best = { id: p.group.id, depth };
    }
  }
  return best?.id ?? null;
}
