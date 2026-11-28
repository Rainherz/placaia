import { describe, expect, it, vi } from "vitest";
import { ask, buildTools, systemPrompt, type AssistantContext } from "./assistant";
import type { Analysis, BiaxialReport, BiaxialRow, BiaxialSignResult, EtabsAlternative, EtabsImprovement, Project, SignRequest } from "./types";

const project = {
  name: "P1a", pier: "P1a", piers: ["P1a"],
  wall: { material: { fc: 350, fy: 4200 }, polygon: [], section: { rects: [], bars: [{ x: 0, y: 0, area: 5.1, designation: '1"' }] } },
  forces: [{ story: "N1", pier: "P1a", combo: "Comb1", location: "Bottom", p: -1, v2: 1, v3: 0, t: 0, m2: 0, m3: 1 }],
} as unknown as Project;

const analysis = (passes: boolean, dc: number): Analysis => ({
  sign: "inverted",
  summary: { passes, combinations: 90, failures: passes ? 0 : 1, max_demand_capacity: dc, steel_area: 261.5, rho: 0.013 },
  strong: { nominal: [], design: [], p0: 0, pt: 0, phi_pn_max: 0 },
  weak: { nominal: [], design: [], p0: 0, pt: 0, phi_pn_max: 0 },
  checks: [{ story: "N1", combo: "Comb4 Max", location: "Bottom", pu: -390, m3: 2849, m2: 3, dc_strong: dc, dc_weak: 0.1, passes }],
});

const brow = (over: Partial<BiaxialRow> = {}): BiaxialRow => ({
  story: "N1", combo: "Comb4 Max", location: "Bottom", pu: 390.24, mu2: 3.14, mu3: 2849.46, capacity: 3400.5,
  demand_capacity: 0.8412, inside: true, ...over,
});
const bsign = (over: Partial<BiaxialSignResult> = {}): BiaxialSignResult => ({
  sign: "as_exported", passes: true, combinations: 90, failures: 0, max_demand_capacity: 0.8412, governing: [brow()], ...over,
});
const inverted = bsign({ sign: "inverted", passes: false, failures: 2, max_demand_capacity: 1.2345, governing: [brow({ demand_capacity: 1.2345, inside: false })] });
const biaxialReport = (signs: BiaxialSignResult[] = [bsign(), inverted]): BiaxialReport => ({
  angles: 72,
  signs,
  articles: [
    { code: "E060_2009.10.2", description: "Compatibilidad de deformaciones", verified: false, reference: "E.060-2009, art. 10.2 (por contrastar con el texto oficial)" },
    { code: "E060_2009.9.3.2", description: "Factor φ", verified: true, reference: "E.060-2009, art. 9.3.2" },
  ],
});

function ctx(over: Partial<AssistantContext> = {}): AssistantContext {
  return {
    project,
    sign: "inverted",
    modelData: {},
    engine: {
      analyze: vi.fn(async () => analysis(true, 0.81)),
      alternative: vi.fn(async () => analysis(false, 1.21)),
      shear: vi.fn(),
      boundary: vi.fn(),
      biaxial: vi.fn(async (sign: SignRequest) => biaxialReport([bsign(), inverted].filter((s) => sign === "both" || s.sign === sign))),
    },
    onTool: vi.fn(),
    ...over,
  };
}

/** Call a tool's run() with raw model input, as the tool runner would. */
const run = async (c: AssistantContext, name: string, input: unknown) => {
  const t = buildTools(c).find((x) => x.name === name);
  if (!t) throw new Error(`missing tool ${name}`);
  return String(await (t.run as (i: unknown) => unknown)(input));
};

describe("assistant tools", () => {
  it("offers engine tools only, none to approve", () => {
    const names = buildTools(ctx()).map((t) => t.name);
    expect(names).toEqual(["get_results", "check_alternative", "design_shear", "check_boundary_elements", "check_biaxial", "improve_pier"]);
    expect(names.some((n) => /approv|aprob|firm/i.test(n))).toBe(false);
  });

  it("checks an alternative through the engine and reports it", async () => {
    const c = ctx();
    const out = JSON.parse(await run(c, "check_alternative", { replace_diameters: { '1"': '3/4"' } }));
    expect(c.engine.alternative).toHaveBeenCalledWith("inverted", { '1"': '3/4"' });
    expect(out).toMatchObject({ passes: false, max_demand_capacity: 1.21, steel_area_cm2: 261.5 });
    expect(out.worst[0]).toMatchObject({ combo: "Comb4 Max", dc: 1.21 });
    expect(c.onTool).toHaveBeenCalledWith(expect.objectContaining({ name: "check_alternative", ok: true }));
  });

  it("refuses to design shear until the engineer has entered hm", async () => {
    const c = ctx();
    const out = await run(c, "design_shear", { story: "N1" });
    expect(out).toMatch(/hm/);
    expect(c.engine.shear).not.toHaveBeenCalled();
  });

  it("uses the engineer's hm, never one from the model", async () => {
    const shear = vi.fn(async () => ({ governing: project.forces[0], mn: 1, lm: 5.95, thickness: 30, result: { vu: 345, spacing: 15 } }));
    const c = ctx({ modelData: { hm: 37.25 }, engine: { ...ctx().engine, shear } as unknown as AssistantContext["engine"] });
    await run(c, "design_shear", { story: "N1", hm: 99 });
    expect(shear).toHaveBeenCalledWith("inverted", expect.objectContaining({ story: "N1", hm: 37.25 }));
  });

  it("returns engine errors as text so the model can explain them", async () => {
    const c = ctx({ engine: { ...ctx().engine, alternative: vi.fn(async () => { throw "Diámetro de barra no disponible: 7/8\""; }) } });
    const out = await run(c, "check_alternative", { replace_diameters: { '1"': '7/8"' } });
    expect(out).toMatch(/^ERROR: Diámetro/);
  });
});

describe("check_biaxial tool", () => {
  const biaxialTool = () => buildTools(ctx()).find((t) => t.name === "check_biaxial")!;

  it("takes a sign argument with the two conventions and both", () => {
    const schema = (biaxialTool() as unknown as { input_schema: { properties: { sign: { enum: string[] } } } }).input_schema;
    expect(schema.properties.sign.enum).toEqual(["as_exported", "inverted", "both"]);
  });

  it("evaluates both signs through the engine and reports them side by side", async () => {
    const c = ctx();
    const out = JSON.parse(await run(c, "check_biaxial", { sign: "both" }));
    expect(c.engine.biaxial).toHaveBeenCalledWith("both");
    expect(out.signs.map((s: { sign: string }) => s.sign)).toEqual(["as_exported", "inverted"]);
    expect(out.signs[0]).toMatchObject({ passes: true, combinations: 90, failures: 0, max_demand_capacity: 0.84 });
    expect(out.signs[1]).toMatchObject({ passes: false, failures: 2, max_demand_capacity: 1.23 });
    expect(out.signs[1].governing[0]).toMatchObject({ story: "N1", combo: "Comb4 Max", location: "Bottom", pu_t: 390.2, dc: 1.23, passes: false });
    expect(c.onTool).toHaveBeenCalledWith(expect.objectContaining({
      name: "check_biaxial", ok: true, summary: expect.stringMatching(/Como ETABS.*cumple.*0\.84.*Invertido.*no cumple.*1\.23/),
    }));
  });

  it("passes a single sign on as the model asked", async () => {
    const c = ctx();
    const out = JSON.parse(await run(c, "check_biaxial", { sign: "inverted" }));
    expect(c.engine.biaxial).toHaveBeenCalledWith("inverted");
    expect(out.signs).toHaveLength(1);
    expect(out.signs[0].sign).toBe("inverted");
  });

  it("falls back to the sign the engineer chose in the app, never one of its own", async () => {
    const c = ctx({ sign: "as_exported" });
    await run(c, "check_biaxial", {});
    expect(c.engine.biaxial).toHaveBeenCalledWith("as_exported");
  });

  it("rejects a sign outside the allowed ones without calling the engine", async () => {
    const c = ctx();
    const out = await run(c, "check_biaxial", { sign: "whatever" });
    expect(out).toMatch(/^ERROR:/);
    expect(c.engine.biaxial).not.toHaveBeenCalled();
  });

  it("hands over the applied articles with their verification state so they get flagged", async () => {
    const out = JSON.parse(await run(ctx(), "check_biaxial", { sign: "both" }));
    expect(out.articles).toEqual([
      { code: "E060_2009.10.2", verified: false, reference: "E.060-2009, art. 10.2 (por contrastar con el texto oficial)" },
      { code: "E060_2009.9.3.2", verified: true, reference: "E.060-2009, art. 9.3.2" },
    ]);
    expect(out.unverified_articles).toBe(1);
  });

  it("reports a combination without capacity as failing, with no invented number", async () => {
    const none = bsign({ passes: false, failures: 1, max_demand_capacity: null, governing: [brow({ pu: 9000, demand_capacity: null, inside: false })] });
    const c = ctx({ engine: { ...ctx().engine, biaxial: vi.fn(async () => biaxialReport([none])) } });
    const out = JSON.parse(await run(c, "check_biaxial", { sign: "as_exported" }));
    expect(out.signs[0].max_demand_capacity).toBeNull();
    expect(out.signs[0].governing[0]).toMatchObject({ dc: null, passes: false });
    expect(out.signs[0].note).toMatch(/fuera del rango/);
  });

  it("sends a compact summary: no capacities, raw moments or section geometry", async () => {
    const out = await run(ctx(), "check_biaxial", { sign: "both" });
    expect(out).not.toMatch(/"capacity"|"mu2"|"mu3"|polygon|rects/);
  });

  it("returns engine errors as text", async () => {
    const c = ctx({ engine: { ...ctx().engine, biaxial: vi.fn(async () => { throw "Primero abre la sección y la tabla de ETABS."; }) } });
    expect(await run(c, "check_biaxial", { sign: "both" })).toMatch(/^ERROR: Primero abre/);
  });
});

const alt = (over: Partial<EtabsAlternative> = {}): EtabsAlternative => ({
  id: "actual", label: "Diseño actual", kind: "baseline", changes: [], requires_engineer_decision: false, decision: null, note: null,
  mua_at: "base", found: true, complete: true, shear_ok: true, steel_total_kg: 1234.567, max_demand_capacity: 1.0512,
  delta_steel_kg: 0, delta_max_demand_capacity: 0, rank: 2,
  files: { sections: ["C:\\obra\\P4_N1-N4.json"], dxf: ["C:\\obra\\P4.dxf"], memoria: ["C:\\obra\\memoria.xlsx"] }, run_id: "r0",
  design: { pier: "P4", found: true, complete: true, hm_m: 24, delta_u_cm: 5, seismic_case: "SX", steel_total_kg: 1234.567, infeasible_stories: [], advice: null, groups: [] },
  design_file: "C:\\obra\\resultado_design.json", ...over,
});

const improvement = (over: Partial<EtabsImprovement> = {}): EtabsImprovement => ({
  pier: "P4", mua_at: "base", baseline: alt(), ranking: ["groups_3", "actual", "mua_critical_max"], suggested: "groups_3", notes: [],
  alternatives: [
    alt({ id: "groups_3", label: "3 grupos de pisos", kind: "groups", changes: ["De 2 a 3 grupos de pisos"], steel_total_kg: 1100.04, delta_steel_kg: -134.527,
      max_demand_capacity: 0.9712, delta_max_demand_capacity: -0.0799, rank: 1 }),
    alt({ id: "mua_critical_max", label: "Mua: máximo en el piso base", kind: "mua", mua_at: "critical_max", requires_engineer_decision: true, decision: "mua_criterion",
      note: "El criterio de Mua es decisión del ingeniero.", steel_total_kg: 1300, delta_steel_kg: 65.4, shear_ok: false, complete: false, rank: 3 }),
  ],
  section_change: {
    found: true, step_cm: 5, max_extra_cm: 50, requires_engineer_decision: true, applied: false, note: "Cambio estructural a considerar por el ingeniero.",
    groups: [{ stories: ["N1", "N2"], failing_stories: ["N1"], current_thickness_cm: 25, needed_thickness_cm: 30, found: true }],
  },
  ...over,
});

describe("improve_pier tool", () => {
  const withEtabs = (improve = vi.fn(async (_pier: string) => improvement()), piers = ["P4", "P5"]) =>
    ctx({ etabs: { current: { piers: () => piers, improve } } });

  it("asks the app for the improvement of that wall and returns only the compact comparison", async () => {
    const improve = vi.fn(async (_pier: string) => improvement());
    const c = withEtabs(improve);
    const out = JSON.parse(await run(c, "improve_pier", { pier: "P4" }));
    expect(improve).toHaveBeenCalledWith("P4");
    expect(out.pier).toBe("P4");
    expect(out.suggested).toBe("groups_3");
    expect(out.applied).toBe(false);
    expect(out.options.map((o: { id: string }) => o.id)).toEqual(["groups_3", "actual", "mua_critical_max"]);
    expect(out.options[0]).toMatchObject({ label: "3 grupos de pisos", rank: 1, steel_kg: 1100, delta_steel_kg: -134.5, max_dc: 0.97, delta_dc: -0.08, shear_ok: true, complete: true });
    expect(out.options[0].changes).toEqual(["De 2 a 3 grupos de pisos"]);
    // no raw designs, geometry, bars or file paths go to the model
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/\.json|\.dxf|\.xlsx|layout|"design"|"files"/);
    expect(out.options.every((o: Record<string, unknown>) => !("design" in o) && !("files" in o))).toBe(true);
    expect(c.onTool).toHaveBeenCalledWith(expect.objectContaining({ name: "improve_pier", ok: true, summary: expect.stringMatching(/P4.*3 grupos de pisos.*134[.,]5/) }));
  });

  it("marks what only the engineer can decide and never recommends it", async () => {
    const out = JSON.parse(await run(withEtabs(), "improve_pier", { pier: "P4" }));
    const mua = out.options.find((o: { id: string }) => o.id === "mua_critical_max");
    expect(mua.requires_engineer_decision).toBe(true);
    expect(out.decisions_for_the_engineer).toEqual(expect.arrayContaining([expect.stringMatching(/Mua/), expect.stringMatching(/espesor/i)]));
    expect(out.structural_change).toMatchObject({ requires_engineer_decision: true, applied: false, groups: [{ stories: ["N1", "N2"], current_thickness_cm: 25, needed_thickness_cm: 30 }] });
    expect(out.note).toMatch(/no se aplica|nada se aplica/i);
  });

  it("keeps a suggestion null when only decisions of the engineer are better", async () => {
    const out = JSON.parse(await run(withEtabs(vi.fn(async () => improvement({ suggested: null, section_change: null }))), "improve_pier", { pier: "P4" }));
    expect(out.suggested).toBeNull();
    expect(out.structural_change).toBeNull();
  });

  it("explains there is no ETABS design instead of inventing one", async () => {
    const out = await run(ctx(), "improve_pier", { pier: "P4" });
    expect(out).toMatch(/^ERROR: .*diseño desde ETABS/);
  });

  it("returns the app's error text so the model can explain it", async () => {
    const c = withEtabs(vi.fn(async () => { throw new Error("La placa P9 no está en el diseño actual (placas: P4, P5)."); }));
    expect(await run(c, "improve_pier", { pier: "P9" })).toMatch(/^ERROR: La placa P9 no está/);
    expect(c.onTool).toHaveBeenCalledWith(expect.objectContaining({ name: "improve_pier", ok: false }));
  });

  it("asks for a wall name rather than guessing it", async () => {
    const improve = vi.fn(async (_pier: string) => improvement());
    expect(await run(withEtabs(improve), "improve_pier", { pier: "  " })).toMatch(/^ERROR: .*placa/i);
    expect(improve).not.toHaveBeenCalled();
  });

  it("is declared with the wall name as its only input so 'mejora la P4' maps to it", () => {
    const tool = buildTools(withEtabs()).find((t) => t.name === "improve_pier")! as unknown as { input_schema: unknown; description: string };
    const schema = JSON.stringify(tool.input_schema);
    expect(schema).toMatch(/"pier"/);
    expect(tool.description).toMatch(/Mua/);
    expect(tool.description).toMatch(/no aplica|nunca aplica/i);
  });

  it("is explained in the system prompt, with the engineer keeping the decisions", () => {
    const s = systemPrompt(project, "inverted", {});
    expect(s).toMatch(/improve_pier/);
    expect(s).toMatch(/mejor[aá]/i);
    expect(s).toMatch(/Mua.*decisi[oó]n del ingeniero|decisi[oó]n del ingeniero.*Mua/i);
  });
});

describe("system prompt", () => {
  it("states who decides and what the model must not do", () => {
    const s = systemPrompt(project, "inverted", {});
    expect(s).toMatch(/no puedes aprobar/i);
    expect(s).toMatch(/nunca calcules/i);
    expect(s).toMatch(/invertido/i);
    expect(s).toMatch(/hm.*no ingresado/i);
  });

  it("says biaxial is available and both signs may be shown side by side without picking one", () => {
    const s = systemPrompt(project, "inverted", {});
    expect(s).toMatch(/check_biaxial/);
    expect(s).toMatch(/biaxial.*disponible/i);
    expect(s).toMatch(/ambos signos/i);
    expect(s).toMatch(/lado a lado/i);
    expect(s).toMatch(/nunca elijas/i);
    expect(s).not.toMatch(/no está disponible|no aplica/i);
  });

  it("keeps every number on the tools, flags unverified articles and has no approval route", () => {
    const s = systemPrompt(project, "inverted", {});
    expect(s).toMatch(/solo.*herramientas/i);
    expect(s).toMatch(/verified.*false|sin verificar/i);
    expect(s).toMatch(/no puedes aprobar/i);
  });
});

describe("ask", () => {
  it("runs the tool runner with Opus 5 and fallbacks, returning the answer text", async () => {
    const toolRunner = vi.fn(() => Promise.resolve({ stop_reason: "end_turn", content: [{ type: "text", text: "Cumple con D/C 0.81." }] }));
    const client = { beta: { messages: { toolRunner } } };
    const r = await ask({ client: client as never, history: [], question: "¿Cumple?", ctx: ctx() });
    expect(r.text).toBe("Cumple con D/C 0.81.");
    const params = (toolRunner.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(params).toMatchObject({ model: "claude-opus-5", fallbacks: "default", betas: ["server-side-fallback-2026-07-01"] });
    expect(r.history).toEqual([
      { role: "user", content: "¿Cumple?" },
      { role: "assistant", content: "Cumple con D/C 0.81." },
    ]);
  });

  it("explains a refusal instead of showing an empty answer", async () => {
    const client = { beta: { messages: { toolRunner: vi.fn(() => Promise.resolve({ stop_reason: "refusal", content: [] })) } } };
    const r = await ask({ client: client as never, history: [], question: "x", ctx: ctx() });
    expect(r.text).toMatch(/no pudo responder/i);
  });
});

describe("calculation report tool", () => {
  it("passes the assistant's observations and returns where the report was saved", async () => {
    const writeReport = vi.fn(async () => ({ saved: "/home/ing/Memoria P1a.md", markdown: "# Memoria de cálculo · Placa P1a" }));
    const out = JSON.parse(await run(ctx({ writeReport }), "write_report", { observations: "Gobierna el extremo izquierdo." }));
    expect(writeReport).toHaveBeenCalledWith("Gobierna el extremo izquierdo.");
    expect(out.saved).toBe("/home/ing/Memoria P1a.md");
    expect(out.report).toContain("Memoria de cálculo");
  });

  it("is not offered when the app cannot write reports", () => {
    expect(buildTools(ctx()).map((t) => t.name)).not.toContain("write_report");
  });
});
