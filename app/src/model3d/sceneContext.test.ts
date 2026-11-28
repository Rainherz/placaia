import { describe, expect, it } from "vitest";
import type { Camera, Viewport } from "./camera";
import { buildScene, frame, pickGroup } from "./scene";
import type { BuildingModel, ContextModel, ModelGroup } from "./types";
import { layersFor, type ViewOptions } from "./views";

const view: Viewport = { width: 800, height: 600 };
const cam: Camera = { yaw: Math.PI / 4, pitch: 0.4, distance: 30, target: [4, 2, 3] };

const group: ModelGroup = {
  id: "P1:N1", pier: "P1", title: "N1", stories: ["N1"], found: true, reason: null, status: "complete", approval: null,
  layout: null, layout_label: null, ties: null, shear: [], max_dc: null, steel_kg: null, boundary_needed_cm: null, hm_m: 3, delta_u_cm: 1,
  section: "C:/o/P1.json", polygon: [[4, 0], [4.25, 0], [4.25, 3], [4, 3]], cores: [[[4, 0], [4.25, 0], [4.25, 0.6], [4, 0.6]]],
  bars: [{ x: 4.06, y: 0.06, z0: 0, z1: 3, diameter: 0.019, area: 2.8e-4, designation: '3/4"' }],
  story_levels: [{ name: "N1", z_bottom: 0, z_top: 3 }], z_bottom: 0, z_top: 3,
};

const context: ContextModel = {
  format: "placaia-context/1", model: "e.EDB",
  stories: [{ name: "N1", z_bottom: 0, z_top: 3 }, { name: "N2", z_bottom: 3, z_top: 6 }],
  columns: [{ name: "C1", section: "C30x50", x: 0, y: 0, z0: 0, z1: 3, b: 0.3, h: 0.5, angle_deg: 0, nominal: false },
            { name: "C2", section: "C30x50", x: 8, y: 0, z0: 3, z1: 6, b: 0.3, h: 0.5, angle_deg: 90, nominal: false }],
  beams: [{ name: "B1", section: "V25x50", p1: [0, 0, 3], p2: [8, 0, 3], b: 0.25, h: 0.5, nominal: false }],
  slabs: [{ name: "F1", story: "N1", polygon: [[0, 0], [8, 0], [8, 4], [0, 4]], z: 3, thickness: 0.2, nominal: false }],
  walls: [
    { name: "W1", pier: "P1", story: "N1", a: [4, 0], b: [4, 3], z0: 0, z1: 3, thickness: 0.25, nominal: false }, // the designed one
    { name: "W2", pier: "P1", story: "N2", a: [4, 0], b: [4, 3], z0: 3, z1: 6, thickness: 0.25, nominal: false }, // same pier, story not designed
    { name: "W3", pier: null, story: "N1", a: [0, 4], b: [8, 4], z0: 0, z1: 3, thickness: 0.2, nominal: false },
  ],
  bounds: { min: [-0.15, -0.25, 0], max: [8.15, 4, 6] }, warnings: [],
};

const model: BuildingModel = {
  format: "placaia-model3d/1", model: "e.EDB", source_dir: "C:/o", stories: [{ name: "N1", z_bottom: 0, z_top: 3 }],
  piers: [{ pier: "P1", status: "complete", hm_m: 3, delta_u_cm: 1, seismic_case: "SX", base_m: 0, groups: [group] }],
  skipped: {}, warnings: [], context, bounds: { min: [4, 0, 0], max: [4.25, 3, 3] },
  summary: { groups: 1, complete: 1, revisar: 0, aprobado: 0 },
};

const layers = (over: Partial<ViewOptions> = {}) => layersFor({ mode: "completo", showRebar: true, showSlabs: true, ...over }, true);
const bbox = (outline: [number, number][]) => ({
  x: [Math.min(...outline.map((p) => p[0])), Math.max(...outline.map((p) => p[0]))],
  y: [Math.min(...outline.map((p) => p[1])), Math.max(...outline.map((p) => p[1]))],
});

describe("buildScene context layers", () => {
  it("keeps today's scene (designed walls only) when no layers are asked for", () => {
    const s = buildScene(model, null);
    expect(s.context).toEqual([]);
    expect(s.prisms.map((p) => p.group.id)).toEqual(["P1:N1"]);
    expect(s.rebar).toBe(true);
  });

  it("builds a prism per column, rotated by its angle, from z0 to z1", () => {
    const cols = buildScene(model, null, layers()).context.filter((c) => c.kind === "column");
    const c1 = cols.find((c) => c.label === "C1")!, c2 = cols.find((c) => c.label === "C2")!;
    expect(bbox(c1.outline).x.map((v) => +v.toFixed(3))).toEqual([-0.15, 0.15]);
    expect(bbox(c1.outline).y.map((v) => +v.toFixed(3))).toEqual([-0.25, 0.25]);
    expect(bbox(c2.outline).x.map((v) => +v.toFixed(3))).toEqual([7.75, 8.25]); // turned a quarter: b and h swap
    expect([c2.z0, c2.z1]).toEqual([3, 6]);
  });

  it("hangs a beam below its line, as wide as its section", () => {
    const [b] = buildScene(model, null, layers()).context.filter((c) => c.kind === "beam");
    expect([b.z0, b.z1]).toEqual([2.5, 3]);
    expect(bbox(b.outline).x).toEqual([0, 8]);
    expect(bbox(b.outline).y.map((v) => +v.toFixed(3))).toEqual([-0.125, 0.125]);
  });

  it("puts a slab's thickness under its top level", () => {
    const [s] = buildScene(model, null, layers()).context.filter((c) => c.kind === "slab");
    expect([s.z0, s.z1]).toEqual([2.8, 3]);
    expect(s.outline).toHaveLength(4);
  });

  it("draws another wall as a slab-thick rectangle but not the panels the design already shows", () => {
    const walls = buildScene(model, null, layers()).context.filter((c) => c.kind === "wall").map((c) => c.label);
    expect(walls).toEqual(["W2", "W3"]); // W1 is the designed P1 N1
    const w3 = buildScene(model, null, layers()).context.find((c) => c.label === "W3")!;
    expect(bbox(w3.outline).y.map((v) => +v.toFixed(3))).toEqual([3.9, 4.1]);
  });

  it("each layer can be left out", () => {
    const only = (o: Partial<ViewOptions>) => new Set(buildScene(model, null, layers(o)).context.map((c) => c.kind));
    expect(only({ showSlabs: false }).has("slab")).toBe(false);
    expect([...only({ mode: "estructura" })].sort()).toEqual(["beam", "column", "wall"]);
    expect(buildScene(model, null, layers({ mode: "placas" })).context).toEqual([]);
  });

  it("the section cut hides what starts above it and clips what crosses it, in every layer", () => {
    const s = buildScene(model, 3, layers());
    expect(s.context.map((c) => c.label).sort()).toEqual(["B1", "C1", "F1", "W3"]); // C2 and W2 start at 3
    const cut = buildScene(model, 2, layers());
    expect(cut.context.find((c) => c.label === "C1")!.z1).toBe(2);
    expect(cut.context.find((c) => c.label === "B1")).toBeUndefined(); // 2.5 to 3 is above the cut
    expect(cut.context.find((c) => c.label === "F1")).toBeUndefined();
  });

  it("carries the rebar toggle", () => {
    expect(buildScene(model, null, layers({ showRebar: false })).rebar).toBe(false);
  });
});

describe("frame with context", () => {
  const kinds = (items: ReturnType<typeof frame>, prefix: string) => items.filter((i) => i.group.startsWith(prefix));

  it("paints the context in neutral grey under the status colours and never marks it as selected", () => {
    const items = frame(buildScene(model, null, layers()), cam, view, "P1:N1");
    const ctx = kinds(items, "ctx:");
    expect(ctx.length).toBeGreaterThan(0);
    expect(ctx.every((i) => !i.selected)).toBe(true);
    expect(ctx.every((i) => Math.abs(i.color[0] - i.color[1]) < 12)).toBe(true); // greys, not the green/orange/blue of the status
    expect(kinds(items, "P1:N1").some((i) => i.selected)).toBe(true);
  });

  it("draws only the faces turned to the eye for the context (a box shows at most three)", () => {
    const one: BuildingModel = { ...model, context: { ...context, beams: [], slabs: [], walls: [], columns: [context.columns[0]] } };
    expect(kinds(frame(buildScene(one, null, layers()), cam, view, null), "ctx:")).toHaveLength(3);
  });

  it("paints slabs before the rest so the floors lie behind everything", () => {
    const items = frame(buildScene(model, null, layers()), cam, view, null);
    const firstOther = items.findIndex((i) => !i.group.startsWith("ctx:slab:"));
    const lastSlab = items.map((i) => i.group.startsWith("ctx:slab:")).lastIndexOf(true);
    expect(lastSlab).toBeLessThan(firstOther);
  });

  it("leaves out the rebar when asked", () => {
    const on = frame(buildScene(model, null, layers()), cam, view, null).filter((i) => i.layer === "bars" || i.layer === "core");
    const off = frame(buildScene(model, null, layers({ showRebar: false })), cam, view, null).filter((i) => i.layer === "bars" || i.layer === "core");
    expect(on.length).toBeGreaterThan(0);
    expect(off).toHaveLength(0);
  });

  it("picking still answers with a designed group only", () => {
    const scene = buildScene(model, null, layers());
    const hits = new Set<string | null>();
    for (let x = 0; x < view.width; x += 20) for (let y = 0; y < view.height; y += 20) hits.add(pickGroup(scene, cam, view, x, y));
    expect([...hits].every((h) => h === null || h === "P1:N1")).toBe(true);
  });
});

describe("contextCounts", () => {
  it("counts what the scene draws, by kind", async () => {
    const { contextCounts } = await import("./scene");
    expect(contextCounts(buildScene(model, null, layers()))).toEqual({ column: 2, beam: 1, slab: 1, wall: 2 });
    expect(contextCounts(buildScene(model, null, layers({ mode: "placas" })))).toEqual({ column: 0, beam: 0, slab: 0, wall: 0 });
  });
});
