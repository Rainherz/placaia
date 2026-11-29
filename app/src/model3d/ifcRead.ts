// A small, pure reader for the IFC4 files PlacaIA writes itself (python/placaia/ifc.py): STEP (ISO-10303-21) text in,
// walls / columns / beams / slabs / bars and storeys out, in world metres, ready for the painter of scene.ts.
// It evaluates only the subset the writer emits (local placement chains, IfcExtrudedAreaSolid over rectangle or polyline
// profiles, IfcSweptDiskSolid bars, aggregates and containment); everything else is counted and ignored, never fatal.
import type { ContextKind, ContextPrism, Prism, Scene } from "./scene";
import type { GroupStatus, ModelBar, ModelGroup, Story, Vec3 } from "./types";

// ---- STEP syntax ----

export interface Ref { ref: number }
export interface EnumVal { enumVal: string }
export interface Typed { type: string; args: Val[] }
export type Val = number | string | Ref | EnumVal | Typed | Val[] | null | { star: true };

export interface Entity { id: number; name: string; args: Val[] }

const isRef = (v: Val | undefined): v is Ref => typeof v === "object" && v !== null && !Array.isArray(v) && "ref" in v;
const isTyped = (v: Val | undefined): v is Typed => typeof v === "object" && v !== null && !Array.isArray(v) && "type" in v;

/** Splits the DATA section into statements at `;`, ignoring `;` inside strings and in block comments. */
function statements(text: string): string[] {
  const start = text.search(/\bDATA\s*;/i);
  if (start < 0) return [];
  const out: string[] = [];
  let cur = "";
  let inStr = false;
  for (let i = start + 5; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      cur += c;
      if (c === "'") { if (text[i + 1] === "'") { cur += "'"; i++; } else inStr = false; }
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    if (c === "'") { inStr = true; cur += c; continue; }
    if (c === ";") {
      const s = cur.trim();
      if (/^ENDSEC$/i.test(s)) break;
      if (s) out.push(s);
      cur = "";
      continue;
    }
    cur += c;
  }
  return out;
}

class Parser {
  private i = 0;
  private readonly s: string;
  constructor(s: string) { this.s = s; }

  private ws() { while (this.i < this.s.length && /\s/.test(this.s[this.i])) this.i++; }

  /** One value; throws on malformed text (the caller drops that statement). */
  value(): Val {
    this.ws();
    const c = this.s[this.i];
    if (c === "$") { this.i++; return null; }
    if (c === "*") { this.i++; return { star: true }; }
    if (c === "'") return this.string();
    if (c === "#") {
      const m = /^#(\d+)/.exec(this.s.slice(this.i, this.i + 24));
      if (!m) throw new Error("ref");
      this.i += m[0].length;
      return { ref: Number(m[1]) };
    }
    if (c === ".") {
      const end = this.s.indexOf(".", this.i + 1);
      if (end < 0) throw new Error("enum");
      const v = this.s.slice(this.i + 1, end);
      this.i = end + 1;
      return { enumVal: v.toUpperCase() };
    }
    if (c === "(") return this.list();
    if (c === "-" || c === "+" || (c >= "0" && c <= "9")) {
      const m = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(this.s.slice(this.i, this.i + 40));
      if (!m) throw new Error("number");
      this.i += m[0].length;
      return Number(m[0]);
    }
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.s.slice(this.i, this.i + 80));
    if (!m) throw new Error("token");
    this.i += m[0].length;
    this.ws();
    if (this.s[this.i] !== "(") throw new Error("typed");
    const args = this.list();
    return { type: m[0].toUpperCase(), args };
  }

  private string(): string {
    let out = "";
    this.i++; // opening quote
    while (this.i < this.s.length) {
      const c = this.s[this.i];
      if (c === "'") {
        if (this.s[this.i + 1] === "'") { out += "'"; this.i += 2; continue; }
        this.i++;
        return out;
      }
      out += c;
      this.i++;
    }
    throw new Error("string");
  }

  list(): Val[] {
    this.ws();
    if (this.s[this.i] !== "(") throw new Error("list");
    this.i++;
    const out: Val[] = [];
    this.ws();
    if (this.s[this.i] === ")") { this.i++; return out; }
    for (;;) {
      out.push(this.value());
      this.ws();
      const c = this.s[this.i++];
      if (c === ")") return out;
      if (c !== ",") throw new Error("list separator");
    }
  }
}

/** Entities of the DATA section by id. Statements it cannot read (complex entities, damaged text) are dropped and counted. */
export function parseStep(text: string): { entities: Map<number, Entity>; skipped: number } {
  const entities = new Map<number, Entity>();
  let skipped = 0;
  for (const st of statements(text)) {
    const m = /^#(\d+)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(st);
    if (!m) { skipped++; continue; }
    try {
      const args = new Parser(st.slice(m[0].length - 1)).list();
      entities.set(Number(m[1]), { id: Number(m[1]), name: m[2].toUpperCase(), args });
    } catch {
      skipped++;
    }
  }
  return { entities, skipped };
}

// ---- geometry helpers (right-handed frames: origin + three unit axes) ----

interface Frame { o: Vec3; x: Vec3; y: Vec3; z: Vec3 }

const IDENTITY: Frame = { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 | null => { const n = Math.hypot(a[0], a[1], a[2]); return n < 1e-12 ? null : [a[0] / n, a[1] / n, a[2] / n]; };
const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale3 = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];

/** Rotation of `f` applied to a free vector. */
const rotate = (f: Frame, v: Vec3): Vec3 => add3(add3(scale3(f.x, v[0]), scale3(f.y, v[1])), scale3(f.z, v[2]));
/** Point of local coordinates `p` in the parent system of `f`. */
const apply = (f: Frame, p: Vec3): Vec3 => add3(f.o, rotate(f, p));
/** `inner` expressed in the parent system of `outer`. */
const compose = (outer: Frame, inner: Frame): Frame => ({ o: apply(outer, inner.o), x: rotate(outer, inner.x), y: rotate(outer, inner.y), z: rotate(outer, inner.z) });

class Reader {
  private readonly frames = new Map<number, Frame | null>();
  readonly entities: Map<number, Entity>;
  constructor(entities: Map<number, Entity>) { this.entities = entities; }

  get(v: Val | undefined, ...names: string[]): Entity | null {
    if (!isRef(v)) return null;
    const e = this.entities.get(v.ref);
    return e && (names.length === 0 || names.includes(e.name)) ? e : null;
  }

  list(v: Val | undefined): Val[] { return Array.isArray(v) ? v : []; }

  point(v: Val | undefined): number[] | null {
    const e = this.get(v, "IFCCARTESIANPOINT");
    const c = e && Array.isArray(e.args[0]) ? e.args[0] : null;
    return c && c.length >= 2 && c.every((n) => typeof n === "number") ? (c as number[]) : null;
  }

  private direction(v: Val | undefined): Vec3 | null {
    const e = this.get(v, "IFCDIRECTION");
    const c = e && Array.isArray(e.args[0]) ? e.args[0] : null;
    if (!c || c.length < 2 || !c.every((n) => typeof n === "number")) return null;
    return [c[0] as number, c[1] as number, (c[2] as number | undefined) ?? 0];
  }

  /** IfcAxis2Placement3D as a frame (axis = local Z, refDirection = local X, defaults as the standard says). */
  axis3(v: Val | undefined): Frame | null {
    const e = this.get(v, "IFCAXIS2PLACEMENT3D");
    if (!e) return null;
    const p = this.point(e.args[0]);
    if (!p) return null;
    const z = unit(this.direction(e.args[1]) ?? [0, 0, 1]);
    const ref = this.direction(e.args[2]) ?? [1, 0, 0];
    if (!z) return null;
    const xr = unit(add3(ref, scale3(z, -dot(ref, z)))) ?? unit(cross([0, 1, 0], z)) ?? [1, 0, 0];
    return { o: [p[0], p[1], p[2] ?? 0], x: xr, y: cross(z, xr), z };
  }

  /** World frame of an IfcLocalPlacement chain; null when it is not one we understand (or loops). */
  placement(v: Val | undefined): Frame {
    if (!isRef(v)) return IDENTITY;
    if (this.frames.has(v.ref)) return this.frames.get(v.ref) ?? IDENTITY;
    this.frames.set(v.ref, null); // a cycle resolves to identity instead of recursing forever
    const e = this.get(v, "IFCLOCALPLACEMENT");
    let out: Frame = IDENTITY;
    if (e) {
      const parent = this.placement(e.args[0]);
      const own = this.axis3(e.args[1]) ?? IDENTITY;
      out = compose(parent, own);
    }
    this.frames.set(v.ref, out);
    return out;
  }

  /** Profile outline in its 2D system as [u, v] points, or null when the profile is not rectangle / closed polyline. */
  profile(v: Val | undefined): [number, number][] | null {
    const e = this.get(v);
    if (!e) return null;
    if (e.name === "IFCRECTANGLEPROFILEDEF") {
      const dx = e.args[3], dy = e.args[4];
      if (typeof dx !== "number" || typeof dy !== "number") return null;
      const pos = this.get(e.args[2], "IFCAXIS2PLACEMENT2D");
      const loc = pos ? this.point(pos.args[0]) : null;
      const ref = pos ? this.get(pos.args[1], "IFCDIRECTION") : null;
      const rd = ref && Array.isArray(ref.args[0]) ? (ref.args[0] as number[]) : [1, 0];
      const n = Math.hypot(rd[0], rd[1]) || 1;
      const ux = rd[0] / n, uy = rd[1] / n;
      const cx = loc?.[0] ?? 0, cy = loc?.[1] ?? 0;
      const corner = (a: number, b: number): [number, number] => [cx + a * ux - b * uy, cy + a * uy + b * ux];
      return [corner(-dx / 2, -dy / 2), corner(dx / 2, -dy / 2), corner(dx / 2, dy / 2), corner(-dx / 2, dy / 2)];
    }
    if (e.name === "IFCARBITRARYCLOSEDPROFILEDEF") {
      const curve = this.get(e.args[2], "IFCPOLYLINE");
      if (!curve) return null;
      const pts: [number, number][] = [];
      for (const r of this.list(curve.args[0])) {
        const p = this.point(r);
        if (!p) return null;
        pts.push([p[0], p[1]]);
      }
      const first = pts[0], last = pts[pts.length - 1];
      if (pts.length > 1 && Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) pts.pop();
      return pts.length >= 3 ? pts : null;
    }
    return null;
  }

  /** Representation items (solids, curves) of a product, whatever their representation type. */
  items(product: Entity, shapeIndex = 6): Entity[] {
    const def = this.get(product.args[shapeIndex], "IFCPRODUCTDEFINITIONSHAPE");
    if (!def) return [];
    const out: Entity[] = [];
    for (const r of this.list(def.args[2])) {
      const rep = this.get(r, "IFCSHAPEREPRESENTATION");
      if (!rep) continue;
      for (const it of this.list(rep.args[3])) { const e = this.get(it); if (e) out.push(e); }
    }
    return out;
  }
}

// ---- elements ----

export type IfcKind = "wall" | "column" | "beam" | "slab";

export interface IfcBar { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number; diameter: number; name: string }

export interface IfcElement {
  id: number;
  kind: IfcKind;
  name: string;
  storey: string | null;
  /** Counter-clockwise plan outline, m. */
  outline: [number, number][];
  z0: number;
  z1: number;
  /** PlacaIA_Grupo status of a designed wall; null for everything else. */
  status: GroupStatus | null;
  /** Reinforcing bars aggregated to this element. */
  bars: IfcBar[];
}

export interface IfcStorey { name: string; elevation: number }

export interface IfcModel {
  storeys: IfcStorey[];
  elements: IfcElement[];
  /** Bars without a parent element: counted, not drawn. */
  looseBars: number;
  /** Elements per kind, plus `bar` and `storey`. */
  counts: Record<IfcKind | "bar" | "storey", number>;
  /** Products (and STEP statements) the reader did not evaluate, with how many of each IFC type. */
  unsupported: { total: number; types: Record<string, number> };
  bounds: { min: Vec3; max: Vec3 };
}

const KINDS: Record<string, IfcKind> = {
  IFCWALL: "wall", IFCWALLSTANDARDCASE: "wall", IFCCOLUMN: "column", IFCBEAM: "beam", IFCSLAB: "slab",
};
/** Products the reader handles besides the four kinds. */
const KNOWN_PRODUCTS = new Set(["IFCBUILDINGSTOREY", "IFCBUILDING", "IFCSITE", "IFCREINFORCINGBAR"]);
const STATUSES = new Set<GroupStatus>(["complete", "revisar", "aprobado"]);

const hull = (pts: [number, number][]): [number, number][] => {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const turn = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const build = (seq: [number, number][]) => {
    const h: [number, number][] = [];
    for (const q of seq) {
      while (h.length >= 2 && turn(h[h.length - 2], h[h.length - 1], q) <= 1e-12) h.pop();
      h.push(q);
    }
    h.pop();
    return h;
  };
  return [...build(p), ...build([...p].reverse())];
};

const area = (poly: [number, number][]) =>
  poly.reduce((s, [x, y], i) => { const [x1, y1] = poly[(i + 1) % poly.length]; return s + x * y1 - x1 * y; }, 0) / 2;
const ccw = (poly: [number, number][]) => (area(poly) < 0 ? [...poly].reverse() : poly);

/** Plan outline and z range of an IfcExtrudedAreaSolid under the product's world frame. A vertical extrusion keeps the profile
 * as the outline; any other direction (a beam) becomes the footprint hull of the whole solid. */
function solidShape(r: Reader, solid: Entity, world: Frame): { outline: [number, number][]; z0: number; z1: number } | null {
  const prof = r.profile(solid.args[0]);
  const pos = r.axis3(solid.args[1]) ?? IDENTITY;
  const dir = unit(((): Vec3 => { const e = r.get(solid.args[2], "IFCDIRECTION"); const c = e && Array.isArray(e.args[0]) ? (e.args[0] as number[]) : [0, 0, 1]; return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0]; })());
  const depth = solid.args[3];
  if (!prof || !dir || typeof depth !== "number") return null;
  const f = compose(world, pos);
  const bottom = prof.map(([u, v]) => apply(f, [u, v, 0]));
  const step = rotate(f, scale3(dir, depth));
  const top = bottom.map((p) => add3(p, step));
  const zs = [...bottom, ...top].map((p) => p[2]);
  const z0 = Math.min(...zs), z1 = Math.max(...zs);
  const vertical = Math.abs(unit(step)?.[2] ?? 0) > 1 - 1e-9;
  const outline = vertical ? ccw(bottom.map((p): [number, number] => [p[0], p[1]])) : hull([...bottom, ...top].map((p): [number, number] => [p[0], p[1]]));
  if (outline.length < 3) return null;
  return { outline, z0, z1 };
}

/** The bar as a segment in world metres (swept disk along a polyline, or an extruded circle). */
function barSegment(r: Reader, bar: Entity): IfcBar | null {
  const world = r.placement(bar.args[5]);
  const name = typeof bar.args[2] === "string" ? bar.args[2] : "";
  const nominal = typeof bar.args[9] === "number" ? bar.args[9] : 0;
  for (const it of r.items(bar)) {
    if (it.name === "IFCSWEPTDISKSOLID") {
      const curve = r.get(it.args[0], "IFCPOLYLINE");
      const pts = curve ? r.list(curve.args[0]).map((p) => r.point(p)) : [];
      if (pts.length < 2 || pts.some((p) => !p)) continue;
      const a = apply(world, [pts[0]![0], pts[0]![1], pts[0]![2] ?? 0]);
      const b = apply(world, [pts[pts.length - 1]![0], pts[pts.length - 1]![1], pts[pts.length - 1]![2] ?? 0]);
      const radius = typeof it.args[1] === "number" ? it.args[1] : nominal / 2;
      return { x0: a[0], y0: a[1], z0: a[2], x1: b[0], y1: b[1], z1: b[2], diameter: nominal || radius * 2, name };
    }
    if (it.name === "IFCEXTRUDEDAREASOLID") {
      const pos = r.axis3(it.args[1]) ?? IDENTITY;
      const e = r.get(it.args[2], "IFCDIRECTION");
      const c = e && Array.isArray(e.args[0]) ? (e.args[0] as number[]) : [0, 0, 1];
      const depth = it.args[3];
      if (typeof depth !== "number") continue;
      const f = compose(world, pos);
      const a = apply(f, [0, 0, 0]);
      const b = apply(f, [(c[0] ?? 0) * depth, (c[1] ?? 0) * depth, (c[2] ?? 0) * depth]);
      return { x0: a[0], y0: a[1], z0: a[2], x1: b[0], y1: b[1], z1: b[2], diameter: nominal, name };
    }
  }
  return null;
}

/** Name of the property set `pset` -> property name -> text/number, for one product. */
function properties(r: Reader, rels: Entity[], product: number, pset: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rel of rels) {
    if (!r.list(rel.args[4]).some((x) => isRef(x) && x.ref === product)) continue;
    const ps = r.get(rel.args[5], "IFCPROPERTYSET");
    if (!ps || ps.args[2] !== pset) continue;
    for (const pr of r.list(ps.args[4])) {
      const p = r.get(pr, "IFCPROPERTYSINGLEVALUE");
      const nominal = p?.args[2];
      if (p && typeof p.args[0] === "string" && isTyped(nominal) && nominal.args.length > 0) out[p.args[0]] = String(nominal.args[0]);
    }
  }
  return out;
}

/** Reads the IFC text. Never throws on content it does not understand: that is counted in `unsupported`. */
export function readIfc(text: string): IfcModel {
  const { entities, skipped } = parseStep(text);
  const r = new Reader(entities);
  const all = [...entities.values()];
  const typesOut: Record<string, number> = {};
  let unsupported = skipped;
  if (skipped > 0) typesOut["(sin leer)"] = skipped;
  const refuse = (name: string) => { unsupported++; typesOut[name] = (typesOut[name] ?? 0) + 1; };

  // storeys, containment and aggregation
  const storeys: IfcStorey[] = [];
  const storeyOf = new Map<number, string>(); // storey entity id -> name
  for (const e of all) {
    if (e.name !== "IFCBUILDINGSTOREY") continue;
    const elevation = typeof e.args[9] === "number" ? e.args[9] : r.placement(e.args[5]).o[2];
    const name = typeof e.args[2] === "string" && e.args[2] ? e.args[2] : `#${e.id}`;
    storeyOf.set(e.id, name);
    storeys.push({ name, elevation });
  }
  storeys.sort((a, b) => a.elevation - b.elevation || a.name.localeCompare(b.name));
  const containedIn = new Map<number, string>();
  const parentOf = new Map<number, number>();
  const definesRels = all.filter((e) => e.name === "IFCRELDEFINESBYPROPERTIES");
  for (const e of all) {
    if (e.name === "IFCRELCONTAINEDINSPATIALSTRUCTURE" && isRef(e.args[5])) {
      const st = storeyOf.get(e.args[5].ref);
      if (st) for (const x of r.list(e.args[4])) if (isRef(x)) containedIn.set(x.ref, st);
    } else if (e.name === "IFCRELAGGREGATES" && isRef(e.args[4])) {
      const parent = e.args[4].ref;
      for (const x of r.list(e.args[5])) if (isRef(x)) parentOf.set(x.ref, parent);
    }
  }

  const elements: IfcElement[] = [];
  const byId = new Map<number, IfcElement>();
  const counts: IfcModel["counts"] = { wall: 0, column: 0, beam: 0, slab: 0, bar: 0, storey: storeys.length };
  const bars: { id: number; bar: IfcBar }[] = [];
  let looseBars = 0;

  for (const e of all) {
    const kind = KINDS[e.name];
    if (kind) {
      const world = r.placement(e.args[5]);
      const shapes = r.items(e).filter((it) => it.name === "IFCEXTRUDEDAREASOLID").map((s) => solidShape(r, s, world));
      const shape = shapes.find((s) => s !== null) ?? null;
      if (!shape) { refuse(`${e.name} (geometría)`); continue; }
      let status: GroupStatus | null = null;
      if (kind === "wall") {
        const estado = properties(r, definesRels, e.id, "PlacaIA_Grupo").Estado;
        if (estado && STATUSES.has(estado as GroupStatus)) status = estado as GroupStatus;
      }
      const el: IfcElement = {
        id: e.id, kind, name: typeof e.args[2] === "string" ? e.args[2] : "", storey: containedIn.get(e.id) ?? null,
        outline: shape.outline, z0: shape.z0, z1: shape.z1, status, bars: [],
      };
      elements.push(el);
      byId.set(e.id, el);
      counts[kind]++;
    } else if (e.name === "IFCREINFORCINGBAR") {
      const seg = barSegment(r, e);
      if (!seg) { refuse("IFCREINFORCINGBAR (geometría)"); continue; }
      bars.push({ id: e.id, bar: seg });
      counts.bar++;
    } else if (!KNOWN_PRODUCTS.has(e.name) && isRef(e.args[5]) && r.get(e.args[5], "IFCLOCALPLACEMENT")) {
      refuse(e.name); // a placed product of a type we do not draw
    }
  }
  for (const { id, bar } of bars) {
    const owner = byId.get(parentOf.get(id) ?? -1);
    if (owner) owner.bars.push(bar); else looseBars++;
  }

  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const el of elements) {
    for (const [x, y] of el.outline) { min[0] = Math.min(min[0], x); max[0] = Math.max(max[0], x); min[1] = Math.min(min[1], y); max[1] = Math.max(max[1], y); }
    min[2] = Math.min(min[2], el.z0); max[2] = Math.max(max[2], el.z1);
  }
  const bounds = elements.length > 0 ? { min, max } : { min: [0, 0, 0] as Vec3, max: [1, 1, 1] as Vec3 };
  return { storeys, elements, looseBars, counts, unsupported: { total: unsupported, types: typesOut }, bounds };
}

// ---- to the painter ----

/** Stories for the cut slider: each runs from its elevation to the next one (the last, to the top of the model). */
export function ifcStories(model: IfcModel): Story[] {
  return model.storeys.map((s, i) => ({ name: s.name, z_bottom: s.elevation, z_top: model.storeys[i + 1]?.elevation ?? Math.max(model.bounds.max[2], s.elevation) }));
}

export interface IfcLayers { rebar: boolean; slabs: boolean }

const EPS = 1e-9;

function groupOf(el: IfcElement): ModelGroup {
  const bars: ModelBar[] = el.bars
    .filter((b) => Math.hypot(b.x1 - b.x0, b.y1 - b.y0) < 1e-6) // the painter draws vertical bars
    .map((b) => ({ x: b.x0, y: b.y0, z0: Math.min(b.z0, b.z1), z1: Math.max(b.z0, b.z1), diameter: b.diameter, area: Math.PI * b.diameter * b.diameter / 4, designation: "" }));
  return {
    id: `ifc:${el.id}`, pier: el.name, title: el.name, stories: el.storey ? [el.storey] : [], found: true, reason: null,
    status: el.status ?? "revisar", approval: null, layout: null, layout_label: null, ties: null, shear: [], max_dc: null, steel_kg: null,
    boundary_needed_cm: null, hm_m: null, delta_u_cm: null, section: null, polygon: el.outline, cores: [], bars, story_levels: [],
    z_bottom: el.z0, z_top: el.z1,
  };
}

/** Scene of the IFC up to the cutting level `cutZ` (null: everything). Designed walls (with a PlacaIA_Grupo status) are
 * coloured prisms with their bars; the other walls, columns, beams and slabs are the neutral grey context. */
export function ifcScene(model: IfcModel, cutZ: number | null, layers: IfcLayers = { rebar: true, slabs: true }): Scene {
  const prisms: Prism[] = [];
  const context: ContextPrism[] = [];
  for (const el of model.elements) {
    if (cutZ !== null && cutZ <= el.z0 + EPS) continue;
    if (el.kind === "slab" && !layers.slabs) continue;
    const z1 = cutZ === null ? el.z1 : Math.min(el.z1, cutZ);
    if (el.kind === "wall" && el.status) {
      prisms.push({ group: groupOf(el), outline: el.outline, z0: el.z0, z1, clipped: z1 < el.z1 });
    } else {
      context.push({ kind: el.kind as ContextKind, label: el.name || String(el.id), outline: el.outline, z0: el.z0, z1 });
    }
  }
  return { prisms, context, rebar: layers.rebar };
}

/** `IFC: 35 muros · 85 columnas …` pieces for the badge: how many elements the file has, without storeys and bars. */
export function ifcElementCount(model: IfcModel): number {
  return model.counts.wall + model.counts.column + model.counts.beam + model.counts.slab;
}
