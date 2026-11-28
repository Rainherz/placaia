// From the building model to what is painted: translucent wall prisms, rebar segments and core outlines,
// sorted for the painter's algorithm, plus picking. Pure functions over the model and the camera.
import { project, toEye, type Camera, type Viewport } from "./camera";
import type { Deform } from "./sismo";
import type { BuildingModel, GroupStatus, ModelGroup, Vec3 } from "./types";
import type { Layers } from "./views";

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

export type ContextKind = "column" | "beam" | "slab" | "wall";

/** An element of the ETABS model that is not part of the design (neutral grey, no status, not selectable). */
export interface ContextPrism {
  kind: ContextKind;
  /** ETABS name of the element. */
  label: string;
  outline: [number, number][];
  z0: number;
  z1: number;
}

export interface Scene {
  /** Designed walls. */
  prisms: Prism[];
  /** The rest of the ETABS model; empty unless the layers ask for it. */
  context: ContextPrism[];
  /** Draw the bars and core outlines of the designed walls. */
  rebar: boolean;
  /** Seismic deformation: every point moves with its story. Absent: the building as designed. */
  deform?: Deform;
}

export const CONTEXT_RGB: Record<ContextKind, Rgb> = {
  column: [112, 118, 127],
  beam: [128, 134, 143],
  slab: [168, 174, 182],
  wall: [100, 106, 115],
};
const CONTEXT_ALPHA: Record<ContextKind, number> = { column: 0.3, beam: 0.28, slab: 0.12, wall: 0.2 };

const area = (poly: [number, number][]) =>
  poly.reduce((s, [x, y], i) => { const [x1, y1] = poly[(i + 1) % poly.length]; return s + x * y1 - x1 * y; }, 0) / 2;

const DESIGNED_ONLY: Layers = { designed: true, rebar: true, columns: false, beams: false, slabs: false, walls: false };
const EPS = 1e-9;

/** Rectangle around the segment a-b, `width` wide. */
function strip(a: [number, number], b: [number, number], width: number): [number, number][] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 1e-9) return [];
  const nx = (-(b[1] - a[1]) / len) * (width / 2), ny = ((b[0] - a[0]) / len) * (width / 2);
  return [[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]];
}

function columnOutline(x: number, y: number, b: number, h: number, angleDeg: number): [number, number][] {
  const a = (angleDeg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const corner = (u: number, v: number): [number, number] => [x + u * c - v * s, y + u * s + v * c];
  return [corner(-b / 2, -h / 2), corner(b / 2, -h / 2), corner(b / 2, h / 2), corner(-b / 2, h / 2)];
}

/** Designed (pier, story) pairs: the wall panels of those are drawn from the design, not from the context. */
function designedPanels(model: BuildingModel): Set<string> {
  const out = new Set<string>();
  for (const p of model.piers) for (const g of p.groups) if (g.polygon) for (const s of g.stories) out.add(`${p.pier}|${s}`);
  return out;
}

function contextPrisms(model: BuildingModel, cutZ: number | null, layers: Layers): ContextPrism[] {
  const ctx = model.context;
  if (!ctx) return [];
  const out: ContextPrism[] = [];
  const add = (kind: ContextKind, label: string, outline: [number, number][], z0: number, z1: number) => {
    if (outline.length < 3 || (cutZ !== null && cutZ <= z0 + EPS)) return;
    out.push({ kind, label, outline: area(outline) < 0 ? [...outline].reverse() : outline, z0, z1: cutZ === null ? z1 : Math.min(z1, cutZ) });
  };
  if (layers.slabs) for (const s of ctx.slabs) add("slab", s.name, s.polygon, s.z - s.thickness, s.z);
  if (layers.columns) for (const c of ctx.columns) add("column", c.name, columnOutline(c.x, c.y, c.b, c.h, c.angle_deg), c.z0, c.z1);
  if (layers.beams) {
    for (const b of ctx.beams) add("beam", b.name, strip([b.p1[0], b.p1[1]], [b.p2[0], b.p2[1]], b.b), Math.min(b.p1[2], b.p2[2]) - b.h, Math.max(b.p1[2], b.p2[2]));
  }
  if (layers.walls) {
    const designed = designedPanels(model);
    for (const w of ctx.walls) {
      if (w.pier && designed.has(`${w.pier}|${w.story}`)) continue;
      add("wall", w.name, strip(w.a, w.b, w.thickness), w.z0, w.z1);
    }
  }
  return out;
}

/** How many elements of each kind the scene draws from the ETABS model. */
export function contextCounts(scene: Scene): Record<ContextKind, number> {
  const out: Record<ContextKind, number> = { column: 0, beam: 0, slab: 0, wall: 0 };
  for (const c of scene.context) out[c.kind] += 1;
  return out;
}

/** Walls with a design (and, with `layers`, the rest of the ETABS model), up to the cutting level `cutZ` (null: the whole building). */
export function buildScene(model: BuildingModel, cutZ: number | null, layers: Layers = DESIGNED_ONLY): Scene {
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
  return { prisms: layers.designed ? prisms : [], context: contextPrisms(model, cutZ, layers), rebar: layers.rebar };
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

const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Interior story levels between z0 and z1: where a deformed element bends. */
const levelsBetween = (zs: number[], z0: number, z1: number) => zs.filter((z) => z > z0 + EPS && z < z1 - EPS);

/** Faces of the prism with every vertex moved by the deformation; vertical faces get a vertex at each story level they
 * cross so they bend with the stories. `anchor` makes the element follow one level (slabs and beams). */
function facesDeformed(p: { outline: [number, number][]; z0: number; z1: number }, d: Deform, anchor?: number): Face[] {
  const w = (q: Vec3) => d.warp(q, anchor);
  const mids = anchor === undefined ? levelsBetween(d.zs, p.z0, p.z1) : [];
  return facesPlain(p).map((f, i) => {
    const side = i < p.outline.length;
    let pts = f.pts;
    if (side && mids.length > 0) {
      const [a0, b0, b1, a1] = f.pts;
      pts = [a0, b0, ...mids.map((z): Vec3 => [b0[0], b0[1], z]), b1, a1, ...[...mids].reverse().map((z): Vec3 => [a0[0], a0[1], z])];
    }
    const moved = pts.map(w);
    const n = cross3(sub3(w(f.pts[1]), w(f.pts[0])), sub3(w(f.pts[2]), w(f.pts[0])));
    const len = Math.hypot(n[0], n[1], n[2]);
    return { pts: moved, normal: len > 1e-12 ? [n[0] / len, n[1] / len, n[2] / len] : f.normal, center: w(f.center) };
  });
}

function faces(p: { outline: [number, number][]; z0: number; z1: number }, d?: Deform, anchor?: number): Face[] {
  if (d) return facesDeformed(p, d, anchor);
  return facesPlain(p);
}

function facesPlain(p: { outline: [number, number][]; z0: number; z1: number }): Face[] {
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

/** Everything to paint for this view, far elements first. Context slabs go first of all (floors lie behind everything),
 * then context and designed elements by depth. Per designed wall: faces turned away, rebar and cores, then faces turned
 * toward the eye, so translucent concrete lies over the steel behind it. Context elements only show the faces turned to the eye. */
export function frame(scene: Scene, cam: Camera, view: Viewport, selected: string | null): DrawItem[] {
  const centre = (outline: [number, number][], z0: number, z1: number): Vec3 =>
    [outline.reduce((s, q) => s + q[0], 0) / outline.length, outline.reduce((s, q) => s + q[1], 0) / outline.length, (z0 + z1) / 2];

  type Entry = { depth: number; emit: () => void };
  const items: DrawItem[] = [];
  const entries: Entry[] = [];
  const slabs: Entry[] = [];

  const d = scene.deform;
  const anchorOf = (c: ContextPrism) => (c.kind === "slab" || c.kind === "beam" ? c.z1 : undefined); // rigid horizontal pieces
  for (const c of scene.context) {
    const mid = centre(c.outline, c.z0, c.z1);
    const depth = project(cam, d ? d.warp(mid, anchorOf(c)) : mid, view)?.depth ?? Infinity;
    if (depth === Infinity) continue;
    const id = `ctx:${c.kind}:${c.label}`;
    const emit = () => {
      for (const f of faces(c, d, anchorOf(c))) {
        if (dot(f.normal, toEye(cam, f.center)) <= 0) continue;
        const s = screen(cam, view, f.pts);
        if (s) items.push({ kind: "face", layer: "front", group: id, selected: false, pts: s, closed: true, color: CONTEXT_RGB[c.kind], alpha: CONTEXT_ALPHA[c.kind], width: 0.7 });
      }
    };
    (c.kind === "slab" ? slabs : entries).push({ depth, emit });
  }

  for (const p of scene.prisms) {
    const mid = centre(p.outline, p.z0, p.z1);
    const depth = project(cam, d ? d.warp(mid) : mid, view)?.depth ?? Infinity;
    if (depth === Infinity) continue;
    entries.push({ depth, emit: () => emitDesigned(p, scene.rebar, cam, view, selected, items, d) });
  }

  for (const group of [slabs, entries]) {
    group.sort((a, b) => b.depth - a.depth);
    for (const { emit } of group) emit();
  }
  return items;
}

function emitDesigned(p: Prism, rebar: boolean, cam: Camera, view: Viewport, selected: string | null, items: DrawItem[], d?: Deform): void {
  const sel = p.group.id === selected;
  const color = COLORS[p.group.status];
  const all = faces(p, d).map((f) => ({ f, front: dot(f.normal, toEye(cam, f.center)) > 0 }));
  const push = (layer: Layer, pts: { x: number; y: number }[], extra: Partial<DrawItem> & Pick<DrawItem, "kind" | "closed" | "color" | "alpha" | "width">) =>
    items.push({ layer, group: p.group.id, selected: sel, pts, ...extra });

  for (const { f } of all.filter((e) => !e.front)) {
    const s = screen(cam, view, f.pts);
    if (s) push("back", s, { kind: "face", closed: true, color, alpha: sel ? 0.22 : 0.08, width: sel ? 1.6 : 0.8 });
  }
  if (rebar) {
    for (const b of p.group.bars) {
      if (b.z0 >= p.z1) continue;
      const top = Math.min(b.z1, p.z1);
      const ends: Vec3[] = [[b.x, b.y, b.z0], ...(d ? levelsBetween(d.zs, b.z0, top).map((z): Vec3 => [b.x, b.y, z]) : []), [b.x, b.y, top]];
      const s = screen(cam, view, d ? ends.map((q) => d.warp(q)) : ends);
      if (s) push("bars", s, { kind: "line", closed: false, color: REBAR_RGB, alpha: 0.9, width: sel ? 1.8 : 1.2 });
    }
    for (const core of p.group.cores) {
      const s = screen(cam, view, core.map(([x, y]) => (d ? d.warp([x, y, p.z1]) : [x, y, p.z1]) as Vec3));
      if (s) push("core", s, { kind: "line", closed: true, color: REBAR_RGB, alpha: 0.7, width: 1 });
    }
  }
  for (const { f } of all.filter((e) => e.front)) {
    const s = screen(cam, view, f.pts);
    if (s) push("front", s, { kind: "face", closed: true, color, alpha: sel ? 0.42 : 0.2, width: sel ? 2 : 1 });
  }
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
    for (const f of faces(p, scene.deform)) {
      if (dot(f.normal, toEye(cam, f.center)) <= 0) continue;
      const s = screen(cam, view, f.pts);
      if (!s || !inside(s, x, y)) continue;
      const depth = avgDepth(s);
      if (!best || depth < best.depth) best = { id: p.group.id, depth };
    }
  }
  return best?.id ?? null;
}
