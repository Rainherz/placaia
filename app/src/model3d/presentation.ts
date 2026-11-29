// "Vista Presentación": a building massing derived ONLY from the structural model (placaia-context/1, metres).
// Nothing architectural is invented here: no rooms, partitions, doors or furniture. The only additions are the
// envelope pieces a massing needs (floor finish, curtain wall on the perimeter bays, spandrel, roof parapet).
// Pure functions: no three.js, so they run in tests without WebGL.
import type { BuildingModel, ContextColumn, ContextModel, GroupStatus, Story } from "./types";

export const PRESENTATION_LABEL = "Volumetría ilustrativa — no es diseño arquitectónico";

type Pt = [number, number];

export type PresentationKind = "column" | "beam" | "slab" | "wall" | "floor" | "glass" | "spandrel" | "parapet";
export type PresentationMaterial = "concrete" | "floor" | "glass" | "spandrel" | "parapet";

/** Material of every element kind: structure is concrete, the rest are envelope finishes. */
export const MATERIAL_OF: Record<PresentationKind, PresentationMaterial> = {
  column: "concrete", beam: "concrete", slab: "concrete", wall: "concrete",
  floor: "floor", glass: "glass", spandrel: "spandrel", parapet: "parapet",
};

/** Kinds that come from the structural model; the others are envelope pieces on the perimeter or the slab top. */
export const STRUCTURAL_KINDS: PresentationKind[] = ["column", "beam", "slab", "wall"];

export const MATERIAL_HEX: Record<PresentationMaterial, number> = {
  concrete: 0xc4c6c3, floor: 0xcaa982, glass: 0x7a93a3, spandrel: 0x56626c, parapet: 0xd9d7d1,
};

// Presentation constants (m). Visual minimums, not design values.
export const FLOOR_FINISH = 0.02;
export const SLAB_MIN = 0.12; // the ETABS slab can be a thin membrane; a massing needs a readable edge
export const SPANDREL_HEIGHT = 0.6;
export const PARAPET_HEIGHT = 1.0;
export const PARAPET_THICKNESS = 0.2;
const GLASS_THICKNESS = 0.05;
const SPANDREL_THICKNESS = 0.08;
const SPANDREL_OFFSET = 0.2; // outward from the perimeter line, so it stays flush inside the column face
const SNAP = 0.15; // m: a support this close to the perimeter line belongs to it
const MIN_BAY = 0.1;

/** A solid piece of the massing: a plan outline extruded from z0 to z1. */
export interface PresentationPrism {
  kind: PresentationKind;
  material: PresentationMaterial;
  outline: Pt[];
  z0: number;
  z1: number;
  story: string;
  label: string;
}

/** Stretch of a perimeter edge between two supports (columns or walls) at one story. */
export interface Bay {
  story: string;
  /** "glass": curtain wall closes it. "wall": a structural wall already is the solid panel there. */
  fill: "glass" | "wall";
  a: Pt;
  b: Pt;
  length: number;
}

export interface PresentationScene {
  prisms: PresentationPrism[];
  bays: Bay[];
  /** Elevation of the ground plane. */
  groundZ: number;
  /** The highest story that has slabs: the one that gets the roof parapet. */
  topStory: string | null;
  bounds: { min: [number, number, number]; max: [number, number, number] };
}

const sub = (p: Pt, q: Pt): Pt => [p[0] - q[0], p[1] - q[1]];
const dot = (p: Pt, q: Pt) => p[0] * q[0] + p[1] * q[1];
const cross = (p: Pt, q: Pt) => p[0] * q[1] - p[1] * q[0];
const signedArea = (poly: Pt[]) => poly.reduce((s, p, i) => s + cross(p, poly[(i + 1) % poly.length]), 0) / 2;
const mm = (v: number) => Math.round(v * 1000);
const keyOf = (p: Pt) => `${mm(p[0])},${mm(p[1])}`;

/** Rectangle around the segment a-b, `width` wide, centred `shift` m to the left of a->b. */
export function strip(a: Pt, b: Pt, width: number, shift = 0): Pt[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 1e-9) return [];
  const dx = (b[0] - a[0]) / len, dy = (b[1] - a[1]) / len;
  const nx = -dy, ny = dx; // left normal
  const h = width / 2;
  const c = (p: Pt, s: number): Pt => [p[0] + nx * (shift + s), p[1] + ny * (shift + s)];
  return [c(a, -h), c(b, -h), c(b, h), c(a, h)];
}

function columnOutline(c: ContextColumn): Pt[] {
  const t = (c.angle_deg * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
  const k = (u: number, v: number): Pt => [c.x + u * cs - v * sn, c.y + u * sn + v * cs];
  return [k(-c.b / 2, -c.h / 2), k(c.b / 2, -c.h / 2), k(c.b / 2, c.h / 2), k(-c.b / 2, c.h / 2)];
}

export interface Perimeter {
  /** Counter-clockwise boundaries of the slabbed area (interior on the left), collinear points merged. */
  outers: Pt[][];
  /** Clockwise loops: openings inside the slab (stairs, shafts). They stay open: no facade is built there. */
  holes: Pt[][];
}

/** Boundary of the union of the slab polygons: shared edges cancel, what is left is the outline plus any openings. */
export function perimeterOf(polygons: Pt[][]): Perimeter {
  const polys = polygons.filter((p) => p.length >= 3 && Math.abs(signedArea(p)) > 1e-9).map((p) => (signedArea(p) < 0 ? [...p].reverse() : p));
  const pts = new Map<string, Pt>();
  for (const poly of polys) for (const p of poly) if (!pts.has(keyOf(p))) pts.set(keyOf(p), p);
  const all = [...pts.values()];

  // Split every edge at the vertices of other polygons that lie on it (slabs of different bays do not share corners).
  const net = new Map<string, { a: Pt; b: Pt; n: number }>();
  const add = (a: Pt, b: Pt, n: number) => {
    if (keyOf(a) === keyOf(b)) return;
    const k = `${keyOf(a)}>${keyOf(b)}`;
    const cur = net.get(k);
    if (cur) cur.n += n; else net.set(k, { a, b, n });
  };
  for (const poly of polys) {
    poly.forEach((a, i) => {
      const b = poly[(i + 1) % poly.length];
      const d = sub(b, a), len2 = dot(d, d);
      const on = all.filter((p) => {
        const t = dot(sub(p, a), d) / len2;
        if (t <= 1e-6 || t >= 1 - 1e-6) return false;
        return Math.abs(cross(d, sub(p, a))) / Math.sqrt(len2) < 2e-3;
      }).sort((p, q) => dot(sub(p, a), d) - dot(sub(q, a), d));
      const chain = [a, ...on, b];
      for (let j = 0; j + 1 < chain.length; j++) add(chain[j], chain[j + 1], 1);
    });
  }
  // Net direction: an edge used in both senses is interior.
  const edges = new Map<string, { a: Pt; b: Pt }[]>();
  for (const e of net.values()) {
    const back = net.get(`${keyOf(e.b)}>${keyOf(e.a)}`);
    if (e.n - (back?.n ?? 0) > 0) {
      const list = edges.get(keyOf(e.a)) ?? [];
      list.push({ a: e.a, b: e.b });
      edges.set(keyOf(e.a), list);
    }
  }

  const outers: Pt[][] = [], holes: Pt[][] = [];
  for (const [startKey, list] of edges) {
    while (list.length > 0) {
      const loop: Pt[] = [];
      let e = list.pop()!;
      loop.push(e.a);
      const guard = net.size + 2;
      for (let i = 0; i < guard; i++) {
        const nextKey = keyOf(e.b);
        if (nextKey === startKey) break;
        loop.push(e.b);
        const out = edges.get(nextKey);
        if (!out || out.length === 0) break;
        e = out.pop()!;
      }
      const clean = loop.filter((p, i) => {
        const prev = loop[(i + loop.length - 1) % loop.length], next = loop[(i + 1) % loop.length];
        return Math.abs(cross(sub(p, prev), sub(next, p))) > 1e-9 || dot(sub(p, prev), sub(next, p)) < 0;
      });
      if (clean.length < 3) continue;
      (signedArea(clean) > 0 ? outers : holes).push(clean);
    }
  }
  return { outers, holes };
}

interface Support { t0: number; t1: number; kind: "column" | "wall"; along: boolean }

/** Supports (columns, walls) that stand on the edge a-b of the perimeter at one story, as intervals along it. */
function supportsOn(a: Pt, b: Pt, columns: ContextColumn[], walls: { a: Pt; b: Pt; thickness: number }[]): Support[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const d: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const n: Pt = [d[1], -d[0]];
  const out: Support[] = [];
  for (const c of columns) {
    const th = (c.angle_deg * Math.PI) / 180;
    const e1: Pt = [Math.cos(th), Math.sin(th)], e2: Pt = [-Math.sin(th), Math.cos(th)];
    const half = (v: Pt) => (c.b / 2) * Math.abs(dot(v, e1)) + (c.h / 2) * Math.abs(dot(v, e2));
    const rel = sub([c.x, c.y], a);
    const t = dot(rel, d), dist = Math.abs(dot(rel, n));
    if (dist <= half(n) + SNAP && t >= -half(d) && t <= len + half(d)) out.push({ t0: t - half(d), t1: t + half(d), kind: "column", along: false });
  }
  for (const w of walls) {
    const near = (p: Pt) => Math.abs(dot(sub(p, a), n)) <= w.thickness / 2 + SNAP;
    const ta = dot(sub(w.a, a), d), tb = dot(sub(w.b, a), d);
    if (near(w.a) && near(w.b)) out.push({ t0: Math.min(ta, tb), t1: Math.max(ta, tb), kind: "wall", along: true }); // runs along the edge
    else if (near(w.a) || near(w.b)) { // ends on the edge: a rib, it only supports
      const t = near(w.a) ? ta : tb;
      out.push({ t0: t - w.thickness / 2, t1: t + w.thickness / 2, kind: "wall", along: false });
    }
  }
  return out;
}

/** Bays of one perimeter edge: the gaps between supports, plus the stretches already occupied by a wall along the edge. */
export function baysOf(a: Pt, b: Pt, story: string, columns: ContextColumn[], walls: { a: Pt; b: Pt; thickness: number }[]): Bay[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < MIN_BAY) return [];
  const d: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const at = (t: number): Pt => [a[0] + d[0] * t, a[1] + d[1] * t];
  const sup = supportsOn(a, b, columns, walls)
    .map((s) => ({ ...s, t0: Math.max(0, s.t0), t1: Math.min(len, s.t1) }))
    .filter((s) => s.t1 - s.t0 > 1e-6)
    .sort((p, q) => p.t0 - q.t0);
  const bays: Bay[] = [];
  const pushBay = (fill: Bay["fill"], t0: number, t1: number) => bays.push({ story, fill, a: at(t0), b: at(t1), length: t1 - t0 });
  let cursor = 0;
  for (const s of sup) {
    if (s.t0 - cursor > MIN_BAY) pushBay("glass", cursor, s.t0);
    if (s.kind === "wall" && s.along && s.t1 - s.t0 > MIN_BAY && s.t1 - Math.max(cursor, s.t0) > MIN_BAY) pushBay("wall", Math.max(cursor, s.t0), s.t1);
    cursor = Math.max(cursor, s.t1);
  }
  if (len - cursor > MIN_BAY) pushBay("glass", cursor, len);
  return bays;
}

const overlaps = (z0: number, z1: number, lo: number, hi: number) => z1 > lo + 1e-6 && z0 < hi - 1e-6;

/** The massing of the building: structure as modelled, plus floor finish, perimeter curtain wall, spandrel and roof parapet. */
export function buildPresentation(ctx: ContextModel): PresentationScene {
  const prisms: PresentationPrism[] = [];
  const bays: Bay[] = [];
  const put = (kind: PresentationKind, outline: Pt[], z0: number, z1: number, story: string, label: string) => {
    if (outline.length >= 3 && z1 - z0 > 1e-6) prisms.push({ kind, material: MATERIAL_OF[kind], outline, z0, z1, story, label });
  };
  const storyAt = (z: number) => ctx.stories.find((s) => z > s.z_bottom - 1e-6 && z <= s.z_top + 1e-6)?.name ?? "";

  for (const c of ctx.columns) put("column", columnOutline(c), c.z0, c.z1, storyAt((c.z0 + c.z1) / 2), c.name);
  for (const b of ctx.beams) {
    const top = (b.p1[2] + b.p2[2]) / 2;
    put("beam", strip([b.p1[0], b.p1[1]], [b.p2[0], b.p2[1]], b.b), top - b.h, top, storyAt(top - b.h / 2), b.name);
  }
  for (const w of ctx.walls) put("wall", strip(w.a, w.b, w.thickness), w.z0, w.z1, w.story, w.name);
  for (const s of ctx.slabs) {
    put("slab", s.polygon, s.z - Math.max(s.thickness, SLAB_MIN), s.z, s.story, s.name);
    put("floor", s.polygon, s.z, s.z + FLOOR_FINISH, s.story, s.name);
  }

  const withSlabs = ctx.stories.filter((st) => ctx.slabs.some((s) => s.story === st.name));
  const topStory = withSlabs.length > 0 ? withSlabs.reduce((m, s) => (s.z_top > m.z_top ? s : m)).name : null;
  const first = ctx.stories.reduce<Story | null>((m, s) => (!m || s.z_bottom < m.z_bottom ? s : m), null);
  const groundZ = first ? (first.z_bottom < 0 && first.z_top > 0 ? 0 : first.z_bottom) : 0;

  for (const st of withSlabs) {
    const slabs = ctx.slabs.filter((s) => s.story === st.name);
    const zTop = Math.max(...slabs.map((s) => s.z));
    const zBottom = Math.max(st.z_bottom, groundZ);
    const columns = ctx.columns.filter((c) => overlaps(c.z0, c.z1, st.z_bottom, st.z_top));
    const walls = ctx.walls.filter((w) => w.story === st.name || overlaps(w.z0, w.z1, st.z_bottom, st.z_top));
    const { outers } = perimeterOf(slabs.map((s) => s.polygon));
    for (const loop of outers) {
      loop.forEach((a, i) => {
        const b = loop[(i + 1) % loop.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const d: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
        // Counter-clockwise loop: the outside is on the right of a->b and strip() shifts to the left, hence the minus.
        const outward = -1;
        for (const bay of baysOf(a, b, st.name, columns, walls)) {
          bays.push(bay);
          if (bay.fill !== "glass") continue;
          const glassTop = zTop - SPANDREL_HEIGHT;
          put("glass", strip(bay.a, bay.b, GLASS_THICKNESS), zBottom, glassTop, st.name, `${st.name} vidrio`);
          put("spandrel", strip(bay.a, bay.b, SPANDREL_THICKNESS, outward * SPANDREL_OFFSET), Math.max(zBottom, glassTop), zTop, st.name, `${st.name} antepecho`);
        }
        if (st.name === topStory) {
          const ext = PARAPET_THICKNESS / 2;
          const pa: Pt = [a[0] - d[0] * ext, a[1] - d[1] * ext], pb: Pt = [b[0] + d[0] * ext, b[1] + d[1] * ext];
          put("parapet", strip(pa, pb, PARAPET_THICKNESS), zTop, zTop + PARAPET_HEIGHT, st.name, `${st.name} parapeto`);
        }
      });
    }
  }

  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of prisms) {
    for (const [x, y] of p.outline) { min[0] = Math.min(min[0], x); max[0] = Math.max(max[0], x); min[1] = Math.min(min[1], y); max[1] = Math.max(max[1], y); }
    min[2] = Math.min(min[2], p.z0); max[2] = Math.max(max[2], p.z1);
  }
  if (prisms.length === 0) return { prisms, bays, groundZ, topStory, bounds: { min: [0, 0, 0], max: [1, 1, 1] } };
  return { prisms, bays, groundZ, topStory, bounds: { min, max } };
}

/** A designed wall group to colour by status over the massing. */
export interface Highlight { id: string; label: string; status: GroupStatus; outline: Pt[]; z0: number; z1: number }

export function highlightsOf(model: BuildingModel): Highlight[] {
  return model.piers.flatMap((p) => p.groups.flatMap((g) => (
    g.polygon && g.polygon.length >= 3 && g.z_bottom !== null && g.z_top !== null
      ? [{ id: g.id, label: `${p.pier} ${g.title}`, status: g.status, outline: g.polygon, z0: g.z_bottom, z1: g.z_top }]
      : []
  )));
}

export const hasMassing = (model: BuildingModel) => !!model.context && model.context.slabs.length + model.context.columns.length > 0;
