import { describe, expect, it } from "vitest";
import { cutAt } from "./levels";
import type { BuildingModel, ContextModel, ModelGroup } from "./types";
import { defaultFolder, defaultView, layersFor, readLastFolder, saveLastFolder, viewBounds, viewStories, viewsAvailable, type ViewOptions } from "./views";

const ctx = (over: Partial<ContextModel> = {}): ContextModel => ({
  format: "placaia-context/1", model: "e.EDB",
  stories: [{ name: "N1", z_bottom: 0, z_top: 3 }, { name: "N2", z_bottom: 3, z_top: 6 }, { name: "AZ", z_bottom: 6, z_top: 9 }],
  columns: [], beams: [], slabs: [], walls: [], bounds: { min: [-1, -1, 0], max: [20, 12, 9] }, warnings: [], ...over,
});

const model = (context: ContextModel | null | undefined): BuildingModel => ({
  format: "placaia-model3d/1", model: "e.EDB", source_dir: "C:/out",
  stories: [{ name: "N1", z_bottom: 0, z_top: 3 }, { name: "N2", z_bottom: 3, z_top: 6 }],
  piers: [{ pier: "P1", status: "complete", hm_m: 6, delta_u_cm: 3, seismic_case: "SX", base_m: 0, groups: [{ id: "P1:N1-N2" } as ModelGroup] }],
  skipped: {}, warnings: [], context, bounds: { min: [0, 0, 0], max: [3, 3, 6] }, summary: { groups: 1, complete: 1, revisar: 0, aprobado: 0 },
});

const opts = (over: Partial<ViewOptions> = {}): ViewOptions => ({ mode: "completo", showRebar: true, showSlabs: true, ...over });

describe("layersFor", () => {
  it("shows everything in the whole-building view", () => {
    expect(layersFor(opts(), true)).toEqual({ designed: true, rebar: true, columns: true, beams: true, slabs: true, walls: true });
  });

  it("shows only the designed walls in the plates-only view, whatever the toggles say", () => {
    expect(layersFor(opts({ mode: "placas", showSlabs: true }), true)).toEqual({ designed: true, rebar: true, columns: false, beams: false, slabs: false, walls: false });
  });

  it("has no slabs in the structure view even with the slab toggle on", () => {
    const l = layersFor(opts({ mode: "estructura", showSlabs: true }), true);
    expect(l).toMatchObject({ designed: true, columns: true, beams: true, walls: true, slabs: false });
  });

  it("the rebar toggle hides the bars in every view and the slab toggle only matters in the whole-building view", () => {
    for (const mode of ["completo", "placas", "estructura"] as const) expect(layersFor(opts({ mode, showRebar: false }), true).rebar).toBe(false);
    expect(layersFor(opts({ showSlabs: false }), true).slabs).toBe(false);
  });

  it("falls back to the designed walls when the ETABS geometry has not been loaded", () => {
    for (const mode of ["completo", "estructura"] as const) {
      expect(layersFor(opts({ mode }), false)).toEqual({ designed: true, rebar: true, columns: false, beams: false, slabs: false, walls: false });
    }
  });
});

describe("views and defaults", () => {
  it("opens on the whole building when the geometry is there and on the plates otherwise", () => {
    expect(defaultView(model(ctx()))).toBe("completo");
    expect(defaultView(model(null))).toBe("placas");
    expect(defaultView(model(undefined))).toBe("placas");
  });

  it("only the plates view exists without the ETABS geometry", () => {
    expect(viewsAvailable(model(ctx()))).toEqual({ completo: true, placas: true, estructura: true });
    expect(viewsAvailable(model(null))).toEqual({ completo: false, placas: true, estructura: false });
  });

  it("the story slider of the context views lists every story of the model, merged with the designed ones", () => {
    const m = model(ctx());
    expect(viewStories(m, "placas").map((s) => s.name)).toEqual(["N1", "N2"]);
    expect(viewStories(m, "completo").map((s) => s.name)).toEqual(["N1", "N2", "AZ"]);
    expect(viewStories(m, "estructura").map((s) => s.name)).toEqual(["N1", "N2", "AZ"]);
    // the cut still works on the longer list: position 1 is the top of N2
    expect(cutAt(viewStories(m, "completo"), 1)).toBe(6);
    expect(cutAt(viewStories(m, "completo"), 2)).toBeNull();
  });

  it("keeps the designed elevation of a story that both documents name, and orders by height", () => {
    const m = model(ctx({ stories: [{ name: "N2", z_bottom: 3.01, z_top: 6.01 }, { name: "N0", z_bottom: -3, z_top: 0 }] }));
    expect(viewStories(m, "completo").map((s) => [s.name, s.z_top])).toEqual([["N0", 0], ["N1", 3], ["N2", 6]]);
  });

  it("frames the designed walls alone in the plates view and the whole model in the others", () => {
    const m = model(ctx());
    expect(viewBounds(m, "placas")).toEqual({ min: [0, 0, 0], max: [3, 3, 6] });
    expect(viewBounds(m, "completo")).toEqual({ min: [-1, -1, 0], max: [20, 12, 9] });
    expect(viewBounds(model(null), "completo")).toEqual({ min: [0, 0, 0], max: [3, 3, 6] });
  });
});

describe("folder to start from", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  };

  it("prefers the folder of the design made in this session over the remembered one", () => {
    expect(defaultFolder("C:/ahora", "C:/antes")).toBe("C:/ahora");
    expect(defaultFolder(null, "C:/antes")).toBe("C:/antes");
    expect(defaultFolder("  ", null)).toBeNull();
  });

  it("remembers the last design folder between sessions", () => {
    const s = memory();
    expect(readLastFolder(s)).toBeNull();
    saveLastFolder(s, " C:/out ");
    expect(readLastFolder(s)).toBe("C:/out");
  });

  it("works without storage", () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readLastFolder(broken)).toBeNull();
    expect(() => saveLastFolder(broken, "C:/out")).not.toThrow();
  });
});
