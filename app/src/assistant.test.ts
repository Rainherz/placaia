import { describe, expect, it, vi } from "vitest";
import { ask, buildTools, systemPrompt, type AssistantContext } from "./assistant";
import type { Analysis, Project } from "./types";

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
    expect(names).toEqual(["get_results", "check_alternative", "design_shear", "check_boundary_elements"]);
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

describe("system prompt", () => {
  it("states who decides and what the model must not do", () => {
    const s = systemPrompt(project, "inverted", {});
    expect(s).toMatch(/no puedes aprobar/i);
    expect(s).toMatch(/nunca calcules/i);
    expect(s).toMatch(/invertido/i);
    expect(s).toMatch(/hm.*no ingresado/i);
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
