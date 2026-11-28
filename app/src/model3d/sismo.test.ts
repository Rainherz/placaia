import { describe, expect, it } from "vitest";
import type { Camera, Viewport } from "./camera";
import { buildScene, frame, pickGroup } from "./scene";
import {
  animationFactor, animationPeriod, autoScale, caseOptions, formatScale, legendRows, levelsFor, makeDeform, peakMovement, scaleRange,
} from "./sismo";
import type { BuildingModel, ModelGroup, SismoModel, SismoStory, Story } from "./types";
import { layersFor } from "./views";

const stories: Story[] = [{ name: "N1", z_bottom: 0, z_top: 3 }, { name: "N2", z_bottom: 3, z_top: 6 }];
const row = (story: string, over: Partial<SismoStory> = {}): SismoStory => ({ story, diaphragm: "D1", ux: 0, uy: 0, rz: 0, x: 0, y: 0, ...over });

const sismo: SismoModel = {
  format: "placaia-sismo/1",
  cases: [
    { id: "SDX", name: "SDX", kind: "spectrum", stories: [row("N1", { ux: 0.01, uy: 0.0, rz: 0.001, x: 2, y: 1 }), row("N2", { ux: 0.03, uy: 0.04, rz: 0.002, x: 2, y: 1 })] },
    { id: "SDX1", name: "SDX1", kind: "combo", stories: [row("N1", { ux: 0.02 }), row("N2", { ux: 0.05 })] },
  ],
  modes: [
    { id: "mode:1", mode: 1, case: "Modal", period: 0.523, stories: [row("N1", { ux: 0.1 }), row("N2", { ux: 0.3 })] },
    { id: "mode:2", mode: 2, case: "Modal", period: null, stories: [row("N1", { uy: 0.1 })] },
  ],
  drifts: [{ case: "SDX", story: "N1", direction: "X", elastic: 0.0009 }, { case: "SDX", story: "N2", direction: "X", elastic: 0.00104 }],
  derivas: {
    parametros: { factor: 6.8, material: "concreto_armado", limite: 0.007 },
    filas: [
      { case: "SDX", story: "N1", direction: "X", elastic: 0.0009, inelastic: 0.00612, limit: 0.007, ratio: 0.874, ok: true },
      { case: "SDX", story: "N1", direction: "Y", elastic: 0.0002, inelastic: 0.00136, limit: 0.007, ratio: 0.194, ok: true },
      { case: "SDX", story: "N2", direction: "X", elastic: 0.00104, inelastic: 0.007072, limit: 0.007, ratio: 1.0103, ok: false },
    ],
    articulos: [{ code: "E030_2018.31", description: "d", verified: false, reference: "r" }],
  },
  warnings: [],
};

describe("caseOptions", () => {
  it("lists the cases and combinations, then the modes with their period", () => {
    expect(caseOptions(sismo).map((o) => o.label)).toEqual(["SDX", "SDX1", "Modo 1 (T = 0.52 s)", "Modo 2"]);
    expect(caseOptions(sismo).map((o) => o.kind)).toEqual(["spectrum", "combo", "mode", "mode"]);
    expect(caseOptions(null)).toEqual([]);
  });
});

describe("levelsFor", () => {
  it("starts at the base without movement and has one level per story top, with its center of mass", () => {
    expect(levelsFor(sismo, stories, "SDX")).toEqual([
      { z: 0, ux: 0, uy: 0, rz: 0, cx: 2, cy: 1 },
      { z: 3, ux: 0.01, uy: 0, rz: 0.001, cx: 2, cy: 1 },
      { z: 6, ux: 0.03, uy: 0.04, rz: 0.002, cx: 2, cy: 1 },
    ]);
  });

  it("skips stories ETABS gave no diaphragm for and returns nothing for an unknown case", () => {
    expect(levelsFor(sismo, stories, "mode:2").map((l) => l.z)).toEqual([0, 3]);
    expect(levelsFor(sismo, stories, "nada")).toEqual([]);
    expect(levelsFor(null, stories, "SDX")).toEqual([]);
  });
});

describe("makeDeform", () => {
  const levels = levelsFor(sismo, stories, "SDX");

  it("moves a point by the displacement of its story and does not touch z", () => {
    const { warp } = makeDeform(levels, 1);
    const [x, y, z] = warp([2, 1, 3]); // the center of mass at the first story top: pure translation
    expect(x).toBeCloseTo(2.01, 9);
    expect(y).toBeCloseTo(1, 9);
    expect(z).toBe(3);
  });

  it("rotates a point about the story's center of mass by the scaled rz", () => {
    const rz = Math.PI / 2 / 100; // scale 100 turns the first story a quarter turn
    const lv = [{ z: 0, ux: 0, uy: 0, rz: 0, cx: 0, cy: 0 }, { z: 3, ux: 0, uy: 0, rz, cx: 0, cy: 0 }];
    const [x, y] = makeDeform(lv, 100).warp([1, 0, 3]);
    expect(x).toBeCloseTo(0, 9);
    expect(y).toBeCloseTo(1, 9);
  });

  it("interpolates linearly between story levels and keeps the base still", () => {
    const { warp } = makeDeform([{ z: 0, ux: 0, uy: 0, rz: 0, cx: 0, cy: 0 }, { z: 3, ux: 0.03, uy: 0, rz: 0, cx: 0, cy: 0 }], 10);
    expect(warp([5, 5, 0])[0]).toBeCloseTo(5, 9);
    expect(warp([5, 5, 1.5])[0]).toBeCloseTo(5.15, 9); // half of 0.03 · 10
    expect(warp([5, 5, 3])[0]).toBeCloseTo(5.3, 9);
    expect(warp([5, 5, 9])[0]).toBeCloseTo(5.3, 9); // above the top it keeps the top's movement
    expect(warp([5, 5, -2])[0]).toBeCloseTo(5, 9);
  });

  it("an anchored point follows that level only: slabs and beams move as a rigid piece", () => {
    const { warp } = makeDeform([{ z: 0, ux: 0, uy: 0, rz: 0, cx: 0, cy: 0 }, { z: 3, ux: 0.03, uy: 0, rz: 0, cx: 0, cy: 0 }], 10);
    expect(warp([5, 5, 2.8], 3)[0]).toBeCloseTo(5.3, 9);
    expect(warp([5, 5, 2.8], 3)[2]).toBe(2.8);
  });

  it("a zero scale (or no levels) leaves every point where it was", () => {
    expect(makeDeform(levels, 0).warp([3, 4, 5])).toEqual([3, 4, 5]);
    expect(makeDeform([], 50).warp([3, 4, 5])).toEqual([3, 4, 5]);
    expect(makeDeform(levels, 1).zs).toEqual([0, 3, 6]);
  });

  it("negative phase moves the building the other way", () => {
    const up = makeDeform(levels, 5).warp([2, 1, 6]), down = makeDeform(levels, -5).warp([2, 1, 6]);
    expect(up[0] - 2).toBeCloseTo(-(down[0] - 2), 9);
  });
});

describe("autoScale and scaleRange", () => {
  const levels = levelsFor(sismo, stories, "SDX");

  it("draws the largest movement as about 3 % of the height", () => {
    const peak = peakMovement(levels, 0);
    expect(peak).toBeCloseTo(0.05, 9); // hypot(0.03, 0.04)
    const s = autoScale(levels, 30, 0);
    expect(s * peak).toBeGreaterThan(0.029 * 30 * 0.95);
    expect(s * peak).toBeLessThan(0.031 * 30 * 1.05);
    expect(s).toBe(18); // 0.9 / 0.05
  });

  it("counts the rotation at the edge of the plan", () => {
    expect(peakMovement(levels, 10)).toBeCloseTo(0.05 + 0.02, 9);
  });

  it("is 1 when nothing moves, and the slider goes from a tenth to five times of it", () => {
    expect(autoScale([], 30, 5)).toBe(1);
    expect(autoScale(levelsFor(sismo, stories, "nada"), 30, 5)).toBe(1);
    expect(scaleRange(20)).toEqual({ min: 2, max: 100, step: 1 });
    expect(formatScale(18)).toBe("18");
    expect(formatScale(1.25)).toBe("1.3");
    expect(formatScale(250.4)).toBe("250");
  });
});

describe("animation", () => {
  it("is a sinusoid between -1 and +1 that starts at rest", () => {
    expect(animationFactor(0, 2)).toBeCloseTo(0, 12);
    expect(animationFactor(0.5, 2)).toBeCloseTo(1, 12);
    expect(animationFactor(1, 2)).toBeCloseTo(0, 12);
    expect(animationFactor(1.5, 2)).toBeCloseTo(-1, 12);
    expect(animationFactor(2.5, 2)).toBeCloseTo(animationFactor(0.5, 2), 12); // periodic
    for (let t = 0; t < 5; t += 0.137) expect(Math.abs(animationFactor(t, 2.5))).toBeLessThanOrEqual(1);
  });

  it("shows the maximum shape when there is no period", () => {
    expect(animationFactor(3, 0)).toBe(1);
  });

  it("slows modes down in proportion to their period within limits, and spectra beat at a fixed pace", () => {
    expect(animationPeriod(null)).toBe(2.5);
    expect(animationPeriod(undefined)).toBe(2.5);
    expect(animationPeriod(0.1)).toBe(1.5);
    expect(animationPeriod(1)).toBe(3);
    expect(animationPeriod(10)).toBe(6);
  });
});

describe("legendRows", () => {
  it("gives each story top first, its displacement in cm and the engine's verdict of its governing direction", () => {
    const rows = legendRows(sismo, "SDX");
    expect(rows.map((r) => r.story)).toEqual(["N2", "N1"]);
    expect(rows[0].dispCm).toBeCloseTo(5, 9); // hypot(3, 4) cm
    expect(rows[0]).toMatchObject({ checked: true, ok: false, limit: 0.007 });
    expect(rows[0].drift).toBeCloseTo(0.007072, 9);
    expect(rows[1]).toMatchObject({ checked: true, ok: true });
    expect(rows[1].drift).toBeCloseTo(0.00612, 9); // the direction with the larger ratio, not the larger index
  });

  it("without the engine's check it shows the elastic drift and no verdict", () => {
    const rows = legendRows({ ...sismo, derivas: null }, "SDX");
    expect(rows[0]).toMatchObject({ checked: false, ok: null, limit: null, drift: 0.00104 });
  });

  it("has no drift for a combination ETABS gave none for, and no rows for modes or unknown cases", () => {
    expect(legendRows(sismo, "SDX1").every((r) => r.drift === null && r.ok === null)).toBe(true);
    expect(legendRows(sismo, "mode:1")).toEqual([]);
    expect(legendRows(null, "SDX")).toEqual([]);
  });
});

// ---- the deformation reaches the painter ----
const view: Viewport = { width: 800, height: 600 };
const cam: Camera = { yaw: Math.PI / 4, pitch: 0.4, distance: 30, target: [1, 1, 3] };

const group: ModelGroup = {
  id: "P1:N1-N2", pier: "P1", title: "N1-N2", stories: ["N1", "N2"], found: true, reason: null, status: "complete", approval: null,
  layout: null, layout_label: null, ties: null, shear: [], max_dc: null, steel_kg: null, boundary_needed_cm: null, hm_m: 6, delta_u_cm: 1,
  section: "C:/o/P1.json", polygon: [[0, 0], [0.25, 0], [0.25, 2], [0, 2]], cores: [[[0, 0], [0.25, 0], [0.25, 0.6], [0, 0.6]]],
  bars: [{ x: 0.06, y: 0.06, z0: 0, z1: 6, diameter: 0.019, area: 2.8e-4, designation: '3/4"' }],
  story_levels: stories, z_bottom: 0, z_top: 6,
};
const model: BuildingModel = {
  format: "placaia-model3d/1", model: "e.EDB", source_dir: "C:/o", stories,
  piers: [{ pier: "P1", status: "complete", hm_m: 6, delta_u_cm: 1, seismic_case: "SDX", base_m: 0, groups: [group] }],
  skipped: {}, warnings: [], bounds: { min: [0, 0, 0], max: [0.25, 2, 6] },
  context: {
    format: "placaia-context/1", model: "e.EDB", stories,
    columns: [{ name: "C1", section: "C30x50", x: 4, y: 0, z0: 0, z1: 3, b: 0.3, h: 0.5, angle_deg: 0, nominal: false }],
    beams: [{ name: "B1", section: "V25x50", p1: [0, 0, 3], p2: [4, 0, 3], b: 0.25, h: 0.5, nominal: false }],
    slabs: [{ name: "F1", story: "N1", polygon: [[0, 0], [4, 0], [4, 3], [0, 3]], z: 3, thickness: 0.2, nominal: false }],
    walls: [], bounds: { min: [0, 0, 0], max: [4, 3, 6] }, warnings: [], sismo,
  },
  summary: { groups: 1, complete: 1, revisar: 0, aprobado: 0 },
};
const layers = layersFor({ mode: "completo", showRebar: true, showSlabs: true }, true);
const xs = (items: ReturnType<typeof frame>) => items.flatMap((i) => i.pts.map((p) => p.x));

describe("the deformed scene", () => {
  const deform = makeDeform(levelsFor(sismo, stories, "SDX"), 40);

  it("draws the same items, moved, and the original when there is no deformation", () => {
    const plain = buildScene(model, null, layers);
    const moved = { ...plain, deform };
    const a = frame(plain, cam, view, null), b = frame(moved, cam, view, null);
    expect(b.filter((i) => i.layer === "front" || i.layer === "bars").length).toBeGreaterThan(0);
    expect(xs(b)).not.toEqual(xs(a));
    const still = frame({ ...plain, deform: makeDeform(levelsFor(sismo, stories, "SDX"), 0) }, cam, view, null);
    const ends = (items: typeof a) => { const p = items.find((i) => i.layer === "bars")!.pts; return [p[0], p[p.length - 1]]; };
    expect(ends(still)).toEqual(ends(a)); // zero scale: the same drawing (tall faces only gain vertices on their edges)
  });

  it("bends a bar that crosses a story level: it gets a vertex at the level", () => {
    const plain = buildScene(model, null, layers);
    const bar = (s: typeof plain) => frame(s, cam, view, null).find((i) => i.layer === "bars")!;
    expect(bar(plain).pts).toHaveLength(2);
    expect(bar({ ...plain, deform }).pts).toHaveLength(3); // z0, the N1 top at z = 3, z1
  });

  it("moves every kind of element: columns, beams, slabs and designed walls", () => {
    const plain = buildScene(model, null, layers);
    const ids = (s: typeof plain) => new Set(frame(s, cam, view, null).map((i) => i.group));
    expect(ids({ ...plain, deform })).toEqual(ids(plain));
    expect([...ids(plain)].filter((g) => g.startsWith("ctx:")).sort()).toEqual(["ctx:beam:B1", "ctx:column:C1", "ctx:slab:F1"]);
  });

  it("picks the designed wall where it is drawn now, not where it was", () => {
    const plain = buildScene(model, null, layers);
    const moved = { ...plain, deform };
    const front = frame(moved, cam, view, null).filter((i) => i.group === "P1:N1-N2" && i.layer === "front");
    const pts = front[0].pts;
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length, cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    expect(pickGroup(moved, cam, view, cx, cy)).toBe("P1:N1-N2");
  });
});
