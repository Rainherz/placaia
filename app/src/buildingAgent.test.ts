import { describe, expect, it, vi } from "vitest";
import { buildBuildingTools, buildingSystemPrompt } from "./assistant";
import {
  budgetView, makeBuildingHost, NO_MODEL_HINT, QUICK_ACTIONS, quickIdOf, runQuickAction,
  type Built, type DesignOutcome, type HomeAgentBridge, type HomeValues,
} from "./buildingAgent";
import { DEFAULT_PRECIOS, quantitiesOf } from "./budget";
import { buildingFixture } from "./components/buildingFixture";
import type { AutocadOutcome, EtabsDesign, EtabsDesignRequest, EtabsImprovement, EtabsStatus } from "./types";

const request: EtabsDesignRequest = {
  pier: null, r: 8, drift_factor: 6.8, combos: ["C1"], seismic: ["SDX"], signs: [], mua_at: "base", criterio: "ingeniero", redundante: false, out_dir: "C:/out",
};
const built: Built = { design: buildingFixture, request };
const values: HomeValues = { r: 8, driftFactor: 6.8, regularity: "irregular", basements: 0, criterio: "ingeniero", combos: ["C1"], seismic: ["SDX"], folder: "C:/out", blocker: null };
const status: EtabsStatus = {
  model: "C:\\obra\\edificio.EDB", version: "22.1", analysed: true, piers: ["PX-A", "PY-C", "PU-E"], stories: ["N1", "N2"], combos: ["C1"],
  suggested: { combos: [{ name: "C1", selected: true, kind: "seismic", reason: "" }], seismic_cases: [{ name: "SDX", direction: null, spectrum: null }], piers: [], out_dir: "C:\\obra\\diseno", warnings: [] },
};
const draft: AutocadOutcome = { mode: "autocad", drawn: 5, autocad_open: true, drawing: null, dxf: null, warning: null, draft: true, details: [], message: "Dibujé 5 grupos como borrador." };
const improvement = {
  pier: "PX-A", mua_at: "base", ranking: ["base", "g2"], suggested: "g2", notes: [], section_change: null,
  baseline: { id: "base", label: "Actual", kind: "baseline", changes: [], requires_engineer_decision: false, decision: null, note: null, mua_at: "base", found: true, complete: true, shear_ok: true, steel_total_kg: 2177, max_demand_capacity: 0.91, delta_steel_kg: 0, delta_max_demand_capacity: 0, rank: 2, files: { sections: ["C:/secret/path.json"], dxf: [], memoria: [] }, run_id: null, design: null, design_file: null },
  alternatives: [{ id: "g2", label: "Más grupos", kind: "groups", changes: ["N2-N3 juntos"], requires_engineer_decision: false, decision: null, note: null, mua_at: "base", found: true, complete: true, shear_ok: true, steel_total_kg: 2100, max_demand_capacity: 0.93, delta_steel_kg: -77, delta_max_demand_capacity: 0.02, rank: 1, files: { sections: [], dxf: [], memoria: [] }, run_id: null, design: null, design_file: null }],
} as unknown as EtabsImprovement;

/** A host wired to mocks of the same engine calls the Inicio's buttons use. */
function setup(over: { current?: Built | null; outcome?: DesignOutcome; files?: { diagrams?: string; ifc?: string } } = {}) {
  const hasCurrent = "current" in over ? over.current ?? null : built;
  const files: { diagrams: string | null; ifc: string | null; dxf: string | null } = { diagrams: over.files?.diagrams ?? null, ifc: over.files?.ifc ?? null, dxf: null };
  const bridge: HomeAgentBridge = {
    read: vi.fn(async () => status),
    status: () => status,
    values: () => values,
    current: () => hasCurrent,
    run: vi.fn(async () => over.outcome ?? { ok: true as const, ...built }),
    files: () => files,
    setFiles: vi.fn((patch: Partial<typeof files>) => { Object.assign(files, patch); }),
  };
  const engine = {
    autocadDrawDraft: vi.fn(async (_sections: string[]) => draft),
    exportIfc: vi.fn(async () => ({ path: "C:/x/edificio.ifc", storeys: 5, walls: 3, bars: 120 })),
    diagrams: vi.fn(async () => "C:/out/diagramas.html"),
    openFile: vi.fn(async (_dir: string, _path: string, _reveal?: boolean) => {}),
    improve: vi.fn(async () => improvement),
  };
  const deps = { show3D: vi.fn(), showZapatas: vi.fn(), prices: vi.fn(async () => DEFAULT_PRECIOS) };
  const host = makeBuildingHost({ bridge: () => bridge, engine, ...deps });
  const onTool = vi.fn();
  const tools = buildBuildingTools({ host, onTool });
  const call = async (name: string, input: unknown = {}) => {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error(`missing tool ${name}`);
    return String(await (t.run as (i: unknown) => unknown)(input));
  };
  return { bridge, engine, deps, host, onTool, call, tools };
}

const noBars = (json: string) => { expect(json).not.toMatch(/"bars"|"vertices"|"polygon"|"rects"|C:[\\/]/); };

describe("budgetView (budget.ts)", () => {
  const withConcrete = (m3: (number | undefined)[]): EtabsDesign => {
    const groups = buildingFixture.piers.flatMap((p) => p.groups).filter((g) => g.found);
    const d = structuredClone(buildingFixture);
    d.piers.flatMap((p) => p.groups).filter((g) => g.found).forEach((g, i) => { g.steel = { total_kg: g.steel?.total_kg ?? 0, concrete_m3: m3[i] ?? m3[0] } as { total_kg: number }; });
    expect(groups.length).toBeGreaterThan(0);
    return d;
  };

  it("multiplies the design's kg and m3 by the unit prices", () => {
    const d = withConcrete([10]);
    const n = d.piers.flatMap((p) => p.groups).filter((g) => g.found).length;
    const b = budgetView(d, DEFAULT_PRECIOS);
    expect(b.steel_kg).toBeGreaterThan(0);
    expect(b.concrete_m3).toBe(10 * n);
    expect(b.steel_cost).toBeCloseTo(quantitiesOf(d).steelKg * 4.1, 2);
    expect(b.concrete_cost).toBe(10 * n * 295);
    expect(b.total).toBeCloseTo(quantitiesOf(d).steelKg * 4.1 + 10 * n * 295, 2);
    expect(b.partial).toBe(false);
    expect(b.currency).toBe("S/");
  });

  it("uses the prices it is given", () => {
    const d = withConcrete([2]);
    const a = budgetView(d, DEFAULT_PRECIOS);
    const b = budgetView(d, { ...DEFAULT_PRECIOS, acero: 5, concreto: 300 });
    expect(b.total).toBeGreaterThan(a.total);
    expect(b.prices).toMatchObject({ acero: 5, concreto: 300 });
  });

  it("leaves concrete out and says so when the engine reported none", () => {
    const b = budgetView(buildingFixture, DEFAULT_PRECIOS);
    expect(b.concrete_m3).toBeNull();
    expect(b.concrete_cost).toBeNull();
    expect(b.partial).toBe(true);
    expect(b.total).toBeCloseTo(quantitiesOf(buildingFixture).steelKg * 4.1, 2);
    expect(b.note).toMatch(/no reportó/);
  });

  it("is partial when only some groups report concrete", () => {
    const d = withConcrete([3]);
    const first = d.piers.flatMap((p) => p.groups).find((g) => g.found)!;
    first.steel = { total_kg: first.steel?.total_kg ?? 0 };
    const b = budgetView(d, DEFAULT_PRECIOS);
    expect(b.partial).toBe(true);
    expect(b.concrete_m3).not.toBeNull();
  });
});

describe("building tools", () => {
  it("offers the building tools and none that approves", () => {
    const names = setup().tools.map((t) => t.name);
    expect(names).toEqual(["read_etabs", "design_building", "improve_pier", "building_budget", "draw_autocad", "open_view", "explain_wall"]);
    expect(names.some((n) => /approv|aprob|firm/i.test(n))).toBe(false);
  });

  it("read_etabs reads ETABS on the Inicio and returns a compact status", async () => {
    const s = setup();
    const out = await s.call("read_etabs");
    expect(s.bridge.read).toHaveBeenCalled();
    const j = JSON.parse(out);
    expect(j).toMatchObject({ open: true, model: "edificio.EDB", analysed: true, piers: { count: 3 }, home_values: { r: 8, ready: true } });
    expect(j.suggested.seismic_cases).toEqual(["SDX"]);
    noBars(out);
  });

  it("design_building runs the Inicio's design with the overrides and summarizes each wall", async () => {
    const s = setup();
    const out = await s.call("design_building", { r: 7 });
    expect(s.bridge.run).toHaveBeenCalledWith({ r: 7, drift_factor: undefined, basements: undefined, criterio: undefined });
    const j = JSON.parse(out);
    expect(j.walls_total).toBe(3);
    expect(j.walls[0]).toEqual(expect.objectContaining({ pier: "PX-A", ok: expect.any(Boolean), kg: expect.any(Number), layout: expect.any(String), warnings: expect.any(Number) }));
    expect(j.steel_total_kg).toBeCloseTo(buildingFixture.steel_total_kg, 0);
    expect(j.approved).toBe(false);
    expect(j.most_demanded).toBeTruthy();
    noBars(out);
    expect(out.length).toBeLessThan(2500);
    expect(s.onTool).toHaveBeenCalledWith(expect.objectContaining({ name: "design_building", ok: true }));
  });

  it("design_building reports why it could not run, without inventing values", async () => {
    const s = setup({ outcome: { ok: false, error: "Falta R" } });
    expect(await s.call("design_building")).toBe("ERROR: Falta R");
    expect(s.onTool).toHaveBeenCalledWith(expect.objectContaining({ ok: false, summary: "Falta R" }));
  });

  it("improve_pier asks the engine with the building design's request and a compact comparison", async () => {
    const s = setup();
    const out = await s.call("improve_pier", { pier: "PX-A" });
    expect(s.engine.improve).toHaveBeenCalledWith(expect.objectContaining({ pier: "PX-A", r: 8, baseline: "C:/out/PX-A/resultado_design.json" }));
    const j = JSON.parse(out);
    expect(j).toMatchObject({ pier: "PX-A", suggested: "g2", applied: false });
    expect(j.options.map((o: { id: string }) => o.id)).toEqual(["base", "g2"]);
    noBars(out);
    expect(out).not.toMatch(/secret/);
  });

  it("improve_pier refuses an unknown wall and needs a design", async () => {
    expect(await setup().call("improve_pier", { pier: "ZZ" })).toMatch(/ERROR: La placa ZZ no está/);
    const s = setup({ current: null });
    expect(await s.call("improve_pier", { pier: "PX-A" })).toMatch(/ERROR: .*diseñar el edificio/);
    expect(s.engine.improve).not.toHaveBeenCalled();
  });

  it("building_budget prices the design with the settings' prices; the numbers are computed in code", async () => {
    const s = setup();
    const j = JSON.parse(await s.call("building_budget"));
    expect(s.deps.prices).toHaveBeenCalled();
    expect(j.steel_kg).toBeCloseTo(buildingFixture.steel_total_kg, 0);
    expect(j.prices).toMatchObject({ acero: 4.1, concreto: 295 });
    expect(j.total).toBeCloseTo(quantitiesOf(buildingFixture).steelKg * 4.1, 1);
  });

  it("draw_autocad draws every found group as a draft, never the approved path", async () => {
    const s = setup();
    const out = await s.call("draw_autocad");
    expect(s.engine.autocadDrawDraft).toHaveBeenCalledTimes(1);
    const sections = s.engine.autocadDrawDraft.mock.calls[0][0] as string[];
    expect(sections).toContain("C:/out/PX-A/PX-A_N1.json");
    expect(new Set(sections).size).toBe(sections.length);
    const j = JSON.parse(out);
    expect(j).toMatchObject({ draft: true, label: "BORRADOR - SIN APROBAR", drawn: 5 });
    expect(s.onTool.mock.calls[0][0].summary).toMatch(/BORRADOR - SIN APROBAR/);
  });

  it("open_view opens the 3D, the diagrams and the footings like the Inicio's buttons", async () => {
    const s = setup();
    await s.call("open_view", { target: "edificio_3d" });
    expect(s.deps.show3D).toHaveBeenCalledWith("C:/out");
    await s.call("open_view", { target: "diagramas" });
    expect(s.engine.diagrams).toHaveBeenCalledWith("C:/out");
    expect(s.engine.openFile).toHaveBeenCalledWith("C:/out", "C:/out/diagramas.html");
    await s.call("open_view", { target: "zapatas" });
    expect(s.deps.showZapatas).toHaveBeenCalled();
  });

  it("revit_ifc opens the IFC already in the design folder, with no dialog", async () => {
    const s = setup({ files: { ifc: "C:/out/edificio_completo.ifc", diagrams: "C:/out/d.html" } });
    await s.call("open_view", { target: "revit_ifc" });
    expect(s.engine.exportIfc).not.toHaveBeenCalled();
    expect(s.engine.openFile).toHaveBeenCalledWith("C:/out", "C:/out/edificio_completo.ifc", true);
    await s.call("open_view", { target: "diagramas" });
    expect(s.engine.diagrams).not.toHaveBeenCalled();
  });

  it("revit_ifc writes edificio_completo.ifc into the folder only when it is missing", async () => {
    const s = setup();
    await s.call("open_view", { target: "revit_ifc" });
    expect(s.engine.exportIfc).toHaveBeenCalledWith("C:/out", "C:/out/edificio_completo.ifc", true);
    expect(s.bridge.setFiles).toHaveBeenCalledWith({ ifc: "C:/x/edificio.ifc" });
    expect(s.engine.openFile).toHaveBeenCalledWith("C:/out", "C:/x/edificio.ifc", true);
    await s.call("open_view", { target: "revit_ifc" }); // now it exists
    expect(s.engine.exportIfc).toHaveBeenCalledTimes(1);
  });

  it("open_view rejects unknown targets and needs a design", async () => {
    const s = setup();
    expect(await s.call("open_view", { target: "luna" })).toMatch(/ERROR: Vista no válida/);
    expect(await setup({ current: null }).call("open_view", { target: "edificio_3d" })).toMatch(/ERROR/);
  });

  it("explain_wall returns one wall's compact numbers (no bars, no paths)", async () => {
    const s = setup();
    const out = await s.call("explain_wall", { pier: "py-c" });
    const j = JSON.parse(out);
    expect(j.pier).toBe("PY-C");
    expect(j.groups.length).toBeGreaterThan(0);
    expect(j.groups[0]).toEqual(expect.objectContaining({ flexure_ok: expect.any(Boolean), shear: expect.objectContaining({ stories: expect.any(Number) }), layout: expect.anything() }));
    noBars(out);
    expect(await s.call("explain_wall", { pier: "nada" })).toMatch(/ERROR: La placa nada no está/);
  });
});

describe("building system prompt", () => {
  const prompt = buildingSystemPrompt();
  it("names every building tool and the workflow", () => {
    for (const n of ["read_etabs", "design_building", "improve_pier", "building_budget", "draw_autocad", "open_view", "explain_wall"]) expect(prompt).toContain(n);
  });
  it("keeps the LLM away from numbers and approval, and calls AutoCAD a draft", () => {
    expect(prompt).toMatch(/Nunca calcules/);
    expect(prompt).toMatch(/No puedes aprobar/);
    expect(prompt).toContain("BORRADOR - SIN APROBAR");
    expect(prompt).toMatch(/siempre es un borrador/);
  });
});

describe("quick actions without a model", () => {
  it("sends each chip's own text and recognizes it", () => {
    expect(QUICK_ACTIONS.map((q) => q.prompt)).toEqual([
      "Diseñá el edificio", "¿Qué placa está más exigida?", "Mejorá la placa más cargada", "Presupuesto", "Dibujalo en AutoCAD", "Mostrame el 3D",
    ]);
    expect(quickIdOf("  Presupuesto ")).toBe("budget");
    expect(quickIdOf("hola")).toBeNull();
    expect(NO_MODEL_HINT).toMatch(/botones rápidos/);
  });

  it("design chip runs the design directly", async () => {
    const s = setup();
    const text = await runQuickAction("design", s.host, s.onTool);
    expect(s.bridge.run).toHaveBeenCalledTimes(1);
    expect(text).toMatch(/placas cumplen/);
    expect(text).toMatch(/sin aprobar/);
  });

  it("budget, draw and 3D chips run their action; the draft is labeled", async () => {
    const s = setup();
    expect(await runQuickAction("budget", s.host, s.onTool)).toMatch(/Presupuesto:\*\* S\//);
    expect(await runQuickAction("draw", s.host, s.onTool)).toMatch(/BORRADOR - SIN APROBAR/);
    await runQuickAction("view3d", s.host, s.onTool);
    expect(s.engine.autocadDrawDraft).toHaveBeenCalledTimes(1);
    expect(s.deps.show3D).toHaveBeenCalledWith("C:/out");
    expect(s.bridge.run).not.toHaveBeenCalled(); // a design was already on screen
  });

  it("hardest and improve chips pick the most demanded wall from the results", async () => {
    const s = setup();
    const hard = await runQuickAction("hardest", s.host, s.onTool);
    const name = /\*\*(.+?)\*\*/.exec(hard)![1];
    expect(["PX-A", "PY-C", "PU-E"]).toContain(name);
    await runQuickAction("improve", s.host, s.onTool);
    expect(s.engine.improve).toHaveBeenCalledWith(expect.objectContaining({ pier: name }));
  });

  it("designs first when there is no design, and explains failures as text", async () => {
    let shown: Built | null = null;
    const s = setup({ current: null });
    s.bridge.current = () => shown;
    (s.bridge.run as ReturnType<typeof vi.fn>).mockImplementation(async () => { shown = built; return { ok: true, ...built }; });
    await runQuickAction("budget", s.host, s.onTool);
    expect(s.bridge.run).toHaveBeenCalledTimes(1);

    const blocked = setup({ current: null, outcome: { ok: false, error: "Falta R" } });
    expect(await runQuickAction("draw", blocked.host, blocked.onTool)).toBe("No se pudo: Falta R");
    expect(blocked.engine.autocadDrawDraft).not.toHaveBeenCalled();
  });
});
