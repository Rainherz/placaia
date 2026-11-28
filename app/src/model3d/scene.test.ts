import { describe, expect, it } from "vitest";
import { project, type Camera, type Viewport } from "./camera";
import { buildScene, frame, pickGroup, statusColor } from "./scene";
import type { BuildingModel, GroupStatus, ModelBar, ModelGroup } from "./types";

const view: Viewport = { width: 800, height: 600 };

const bar = (x: number, y: number, z0 = 0, z1 = 6): ModelBar => ({ x, y, z0, z1, diameter: 0.019, area: 2.8e-4, designation: '3/4"' });

const group = (id: string, x0: number, over: Partial<ModelGroup> = {}): ModelGroup => ({
  id, pier: id.split(":")[0], title: "N1-N2", stories: ["N1", "N2"], found: true, reason: null, status: "complete", approval: null,
  layout: null, layout_label: null, ties: null, shear: [], max_dc: null, steel_kg: null, boundary_needed_cm: null,
  hm_m: 6, delta_u_cm: 3, section: `C:/out/${id}.json`,
  polygon: [[x0, 0], [x0 + 0.25, 0], [x0 + 0.25, 3], [x0, 3]], cores: [[[x0, 0], [x0 + 0.25, 0], [x0 + 0.25, 0.6], [x0, 0.6]]],
  bars: [bar(x0 + 0.06, 0.06), bar(x0 + 0.19, 0.06), bar(x0 + 0.06, 2.94)],
  story_levels: [{ name: "N1", z_bottom: 0, z_top: 3 }, { name: "N2", z_bottom: 3, z_top: 6 }], z_bottom: 0, z_top: 6, ...over,
});

const model = (groups: ModelGroup[]): BuildingModel => ({
  format: "placaia-model3d/1", model: "e.EDB", source_dir: "C:/out",
  stories: [{ name: "N1", z_bottom: 0, z_top: 3 }, { name: "N2", z_bottom: 3, z_top: 6 }],
  piers: [{ pier: "P", status: "complete", hm_m: 6, delta_u_cm: 3, seismic_case: "SX", base_m: 0, groups }],
  skipped: {}, warnings: [], bounds: { min: [0, 0, 0], max: [10, 3, 6] },
  summary: { groups: groups.length, complete: groups.length, revisar: 0, aprobado: 0 },
});

// Eye on +x/+y side, slightly above: sees the +x and +y faces of a wall.
const cam: Camera = { yaw: Math.PI / 4, pitch: 0.4, distance: 14, target: [2, 1.5, 3] };

describe("buildScene", () => {
  it("draws only groups that have a design and are reached by the cut", () => {
    const g = [group("A:1", 0), group("B:1", 3, { polygon: null, found: false, bars: [], cores: [], z_bottom: null, z_top: null }), group("C:1", 6, { z_bottom: 3, z_top: 6 })];
    const all = buildScene(model(g), null);
    expect(all.prisms.map((p) => p.group.id)).toEqual(["A:1", "C:1"]);
    expect(buildScene(model(g), 3).prisms.map((p) => p.group.id)).toEqual(["A:1"]); // C starts at the cut
  });

  it("clips walls and bars at the cutting level", () => {
    const [p] = buildScene(model([group("A:1", 0)]), 4).prisms;
    expect(p.z0).toBe(0);
    expect(p.z1).toBe(4);
    expect(p.clipped).toBe(true);
    expect(buildScene(model([group("A:1", 0)]), null).prisms[0].clipped).toBe(false);
    expect(buildScene(model([group("A:1", 0)]), 99).prisms[0].z1).toBe(6);
  });

  it("orients the outline counter-clockwise whatever order it comes in", () => {
    const cw = group("A:1", 0, { polygon: [[0, 0], [0, 3], [0.25, 3], [0.25, 0]] });
    const [p] = buildScene(model([cw]), null).prisms;
    const area = p.outline.reduce((s, [x, y], i) => { const [x1, y1] = p.outline[(i + 1) % p.outline.length]; return s + x * y1 - x1 * y; }, 0) / 2;
    expect(area).toBeGreaterThan(0);
  });
});

describe("statusColor", () => {
  it("has a distinct colour per status", () => {
    const colours = (["complete", "revisar", "aprobado"] as GroupStatus[]).map((s) => statusColor(s).join(","));
    expect(new Set(colours).size).toBe(3);
  });
});

describe("frame", () => {
  it("paints back faces, then rebar, then front faces of each wall (translucent concrete over visible steel)", () => {
    const items = frame(buildScene(model([group("A:1", 0)]), null), cam, view, null);
    const layers = items.filter((i) => i.layer !== "core").map((i) => i.layer);
    const firstBars = layers.indexOf("bars");
    const lastBack = layers.lastIndexOf("back");
    const firstFront = layers.indexOf("front");
    expect(lastBack).toBeGreaterThanOrEqual(0);
    expect(lastBack).toBeLessThan(firstBars);
    expect(firstBars).toBeLessThan(firstFront);
    expect(layers.filter((l) => l === "bars")).toHaveLength(3);
    expect(layers.filter((l) => l === "back").length + layers.filter((l) => l === "front").length).toBe(6); // 4 sides + top + bottom
  });

  it("paints the farther wall first", () => {
    const near = group("N:1", 6); // closer to an eye on +x
    const far = group("F:1", 0);
    const items = frame(buildScene(model([near, far]), null), { ...cam, yaw: 0, pitch: 0.2 }, view, null);
    const order = [...new Set(items.map((i) => i.group))];
    expect(order).toEqual(["F:1", "N:1"]);
  });

  it("marks the selected wall and uses the status colour", () => {
    const bad = group("B:1", 3, { status: "revisar" });
    const items = frame(buildScene(model([group("A:1", 0), bad]), null), cam, view, "B:1");
    expect(items.filter((i) => i.group === "B:1").every((i) => i.selected)).toBe(true);
    expect(items.filter((i) => i.group === "A:1").some((i) => i.selected)).toBe(false);
    const face = (id: string) => items.find((i) => i.group === id && i.kind === "face")!.color;
    expect(face("B:1")).toEqual(statusColor("revisar"));
    expect(face("A:1")).toEqual(statusColor("complete"));
  });

  it("is the same for a clockwise outline", () => {
    const cw = group("A:1", 0, { polygon: [[0, 0], [0, 3], [0.25, 3], [0.25, 0]] });
    const a = frame(buildScene(model([group("A:1", 0)]), null), cam, view, null);
    const b = frame(buildScene(model([cw]), null), cam, view, null);
    expect(b.map((i) => i.layer)).toEqual(a.map((i) => i.layer));
  });

  it("draws the cores on the cut face", () => {
    const items = frame(buildScene(model([group("A:1", 0)]), 4), cam, view, null);
    expect(items.filter((i) => i.layer === "core")).toHaveLength(1);
  });
});

describe("pickGroup", () => {
  const scene = buildScene(model([group("A:1", 0), group("B:1", 3)]), null);

  it("returns the wall under the cursor", () => {
    const c: Camera = { yaw: Math.PI / 2, pitch: 0.0, distance: 14, target: [3, 1.5, 3] }; // looking along -y
    const a = project(c, [0.125, 3, 3], view)!;
    const b = project(c, [3.125, 3, 3], view)!;
    expect(pickGroup(scene, c, view, a.x, a.y)).toBe("A:1");
    expect(pickGroup(scene, c, view, b.x, b.y)).toBe("B:1");
  });

  it("returns null over empty space", () => {
    expect(pickGroup(scene, cam, view, 5, 5)).toBeNull();
  });

  it("returns the nearest wall when two overlap on screen", () => {
    const behind = buildScene(model([group("A:1", 0), group("B:1", 3)]), null);
    const c: Camera = { yaw: 0, pitch: 0, distance: 14, target: [1, 1.5, 3] }; // looking along -x: walls line up
    const p = project(c, [3.25, 1.5, 3], view)!;
    expect(pickGroup(behind, c, view, p.x, p.y)).toBe("B:1");
  });
});
