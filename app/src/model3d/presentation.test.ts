import { describe, expect, it } from "vitest";
import {
  baysOf, buildPresentation, highlightsOf, MATERIAL_OF, PARAPET_HEIGHT, perimeterOf, STRUCTURAL_KINDS, type PresentationKind,
} from "./presentation";
import { REAL_CONTEXT } from "./presentation.fixture";
import type { BuildingModel, ContextColumn } from "./types";

type Pt = [number, number];
const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const area = (poly: Pt[]) => poly.reduce((s, [x, y], i) => { const [x1, y1] = poly[(i + 1) % poly.length]; return s + x * y1 - x1 * y; }, 0) / 2;
const col = (x: number, y: number, size = 0.5): ContextColumn => ({ name: `C${x},${y}`, section: "C", x, y, z0: 0, z1: 3, b: size, h: size, angle_deg: 0, nominal: false });

const count = (kind: PresentationKind, story?: string) =>
  buildPresentation(REAL_CONTEXT).prisms.filter((p) => p.kind === kind && (!story || p.story === story)).length;

describe("perimeterOf", () => {
  it("merges the bays of a grid into one rectangle, with no interior edges", () => {
    const { outers, holes } = perimeterOf([rect(0, 0, 4, 3), rect(4, 0, 9, 3), rect(0, 3, 4, 7), rect(4, 3, 9, 7)]);
    expect(holes).toHaveLength(0);
    expect(outers).toHaveLength(1);
    expect(outers[0]).toHaveLength(4); // collinear points merged
    expect(area(outers[0])).toBeCloseTo(63, 9);
  });

  it("keeps a non-convex boundary and splits edges where bays do not share corners", () => {
    const { outers } = perimeterOf([rect(0, 0, 6, 3), rect(0, 3, 2, 6), rect(2, 3, 6, 4)]);
    expect(outers).toHaveLength(1);
    expect(area(outers[0])).toBeCloseTo(18 + 6 + 4, 9);
  });

  it("reports a missing bay as an opening, not as perimeter", () => {
    const { outers, holes } = perimeterOf([rect(0, 0, 3, 3), rect(3, 0, 6, 3), rect(6, 0, 9, 3), rect(0, 3, 3, 6), rect(6, 3, 9, 6), rect(0, 6, 9, 9)]);
    expect(outers).toHaveLength(1);
    expect(holes).toHaveLength(1);
    expect(Math.abs(area(holes[0]))).toBeCloseTo(9, 9);
    expect(area(outers[0])).toBeCloseTo(81, 9); // the opening is inside the outline
  });

  it("finds the outline and the two openings of every story of the real model", () => {
    for (const story of ["N1", "N2"]) {
      const { outers, holes } = perimeterOf(REAL_CONTEXT.slabs.filter((s) => s.story === story).map((s) => s.polygon));
      expect(outers).toHaveLength(1);
      expect(outers[0]).toHaveLength(4);
      expect(area(outers[0])).toBeCloseTo(14.85 * 23.85, 6);
      expect(holes).toHaveLength(2);
    }
  });
});

describe("baysOf", () => {
  it("makes one glass bay between each pair of consecutive columns", () => {
    const bays = baysOf([0, 0], [9, 0], "N1", [col(0, 0), col(4, 0), col(9, 0)], []);
    expect(bays.map((b) => [b.fill, +b.a[0].toFixed(3), +b.b[0].toFixed(3)])).toEqual([["glass", 0.25, 3.75], ["glass", 4.25, 8.75]]);
  });

  it("leaves a wall along the edge as a solid bay and does not glaze it", () => {
    const bays = baysOf([0, 0], [10, 0], "N1", [col(0, 0), col(10, 0)], [{ a: [3, 0], b: [6, 0], thickness: 0.25 }]);
    expect(bays.map((b) => b.fill)).toEqual(["glass", "wall", "glass"]);
    expect(bays[1].length).toBeCloseTo(3, 9);
  });

  it("treats a wall that only ends on the edge as a support, not as a panel", () => {
    const bays = baysOf([0, 0], [10, 0], "N1", [col(0, 0), col(10, 0)], [{ a: [5, 0], b: [5, 4], thickness: 0.25 }]);
    expect(bays.map((b) => b.fill)).toEqual(["glass", "glass"]);
  });

  it("ignores columns that are away from the edge", () => {
    const bays = baysOf([0, 0], [8, 0], "N1", [col(0, 0), col(4, 3), col(8, 0)], []);
    expect(bays).toHaveLength(1);
  });
});

describe("buildPresentation on the real two-story model", () => {
  const scene = buildPresentation(REAL_CONTEXT);

  it("draws every structural element of the model, once", () => {
    expect(count("column")).toBe(REAL_CONTEXT.columns.length);
    expect(count("beam")).toBe(REAL_CONTEXT.beams.length);
    expect(count("wall")).toBe(REAL_CONTEXT.walls.length);
    expect(count("slab")).toBe(REAL_CONTEXT.slabs.length);
    expect(count("floor")).toBe(REAL_CONTEXT.slabs.length); // finish on every slab top
  });

  it("closes the perimeter with 18 glass bays per story (3 + 3 + 6 + 6 between supports)", () => {
    expect(scene.bays.filter((b) => b.story === "N1" && b.fill === "glass")).toHaveLength(18);
    expect(scene.bays.filter((b) => b.story === "N2" && b.fill === "glass")).toHaveLength(18);
    expect(count("glass", "N1")).toBe(18);
    expect(count("spandrel", "N2")).toBe(18); // one band per glazed bay
  });

  it("puts the parapet on the top story only, one piece per perimeter edge, 1.0 m above the top slab", () => {
    expect(scene.topStory).toBe("N2");
    const parapets = scene.prisms.filter((p) => p.kind === "parapet");
    expect(parapets).toHaveLength(4);
    expect(parapets.every((p) => p.story === "N2")).toBe(true);
    for (const p of parapets) {
      expect(p.z0).toBeCloseTo(7.1, 9);
      expect(p.z1 - p.z0).toBeCloseTo(PARAPET_HEIGHT, 9);
    }
  });

  it("assigns each element kind its material", () => {
    expect(scene.prisms.every((p) => p.material === MATERIAL_OF[p.kind])).toBe(true);
    for (const kind of STRUCTURAL_KINDS) expect(MATERIAL_OF[kind]).toBe("concrete");
    expect(MATERIAL_OF.floor).toBe("floor");
    expect(MATERIAL_OF.glass).toBe("glass");
    expect(new Set(scene.prisms.map((p) => p.material))).toEqual(new Set(["concrete", "floor", "glass", "spandrel", "parapet"]));
  });

  it("generates nothing inside the building: envelope pieces sit on the perimeter and nothing else is added", () => {
    const extra = scene.prisms.filter((p) => !STRUCTURAL_KINDS.includes(p.kind) && p.kind !== "floor");
    expect(extra.length).toBeGreaterThan(0);
    const onPerimeter = ([x, y]: Pt) => {
      const nearX = Math.min(Math.abs(x - 0), Math.abs(x - 14.85)), nearY = Math.min(Math.abs(y - 0), Math.abs(y - 23.85));
      return nearX < 0.35 || nearY < 0.35;
    };
    for (const p of extra) expect(p.outline.every(onPerimeter)).toBe(true);
    // The floor finish is exactly the slab polygons: no rooms, partitions, doors or furniture.
    const slabs = new Set(REAL_CONTEXT.slabs.map((s) => JSON.stringify(s.polygon)));
    for (const p of scene.prisms.filter((q) => q.kind === "floor")) expect(slabs.has(JSON.stringify(p.outline))).toBe(true);
    const total = REAL_CONTEXT.columns.length + REAL_CONTEXT.beams.length + REAL_CONTEXT.walls.length + 2 * REAL_CONTEXT.slabs.length;
    expect(scene.prisms.length).toBe(total + extra.length);
  });

  it("keeps the slab openings open: no piece is built over them", () => {
    // Stair/shaft void of the real model: x 5.725..7.725, y 17.125..19.125 (the walls around it are structure).
    const inside = ([x, y]: Pt) => x > 5.8 && x < 7.65 && y > 17.2 && y < 19.05;
    const covering = scene.prisms.filter((q) => ["slab", "floor", "glass", "spandrel", "parapet"].includes(q.kind));
    for (const p of covering) expect(p.outline.some(inside)).toBe(false);
  });

  it("starts the facade at ground level and frames the whole building", () => {
    expect(scene.groundZ).toBe(0);
    const glass = scene.prisms.filter((p) => p.kind === "glass" && p.story === "N1");
    expect(Math.min(...glass.map((p) => p.z0))).toBe(0);
    expect(scene.bounds.max[2]).toBeCloseTo(8.1, 9);
    expect(scene.bounds.min[2]).toBeCloseTo(-1.25, 9);
  });
});

describe("buildPresentation edge cases", () => {
  it("returns an empty massing for a model with no elements", () => {
    const s = buildPresentation({ ...REAL_CONTEXT, columns: [], beams: [], slabs: [], walls: [] });
    expect(s.prisms).toHaveLength(0);
    expect(s.topStory).toBeNull();
  });

  it("does not build a facade where the story has no slab", () => {
    const s = buildPresentation({ ...REAL_CONTEXT, slabs: REAL_CONTEXT.slabs.filter((x) => x.story === "N1") });
    expect(s.topStory).toBe("N1");
    expect(s.prisms.filter((p) => p.kind === "glass" && p.story === "N2")).toHaveLength(0);
    expect(s.prisms.filter((p) => p.kind === "parapet").every((p) => p.story === "N1")).toBe(true);
  });
});

describe("highlightsOf", () => {
  it("lists designed groups with geometry and their status", () => {
    const g = (id: string, polygon: Pt[] | null, zb: number | null) => ({ id, title: "N1", status: "revisar", polygon, z_bottom: zb, z_top: zb === null ? null : zb + 3 });
    const model = { piers: [{ pier: "PY-C", groups: [g("a", rect(0, 0, 1, 0.25), 0), g("b", null, null)] }] } as unknown as BuildingModel;
    expect(highlightsOf(model)).toEqual([{ id: "a", label: "PY-C N1", status: "revisar", outline: rect(0, 0, 1, 0.25), z0: 0, z1: 3 }]);
  });
});
