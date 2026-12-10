import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildingModel } from "./model3d/types";
import type { Analysis, EtabsDesign, EtabsImprovement, EtabsStatus, Project, Sign } from "./types";

const project: Project = {
  name: "P1",
  sources: { cdb: { name: "P1_N1-N2.json", sha256: "0".repeat(64) }, etabs: { name: "P1_N1-N2.json", sha256: "0".repeat(64) } },
  pier: "P1",
  piers: ["P1"],
  forces_in_section: true,
  section_source: { etabs_model: "edificio.EDB", pier: "P1", story: "N1", stories: ["N1", "N2"], axis_angle: 90, panels: 2, layout: null },
  wall: {
    material: { fc: 350, fy: 4200 },
    polygon: [[0, 0], [30, 0], [30, 300], [0, 300]],
    section: { rects: [{ x: 0, y: 0, w: 30, h: 300 }], bars: [{ x: 6, y: 6, area: 1.99, designation: '5/8"' }] },
  },
  forces: [
    { story: "N1", pier: "P1", combo: "Comb1", location: "Bottom", p: -50, v2: 5, v3: 0, t: 0, m2: 0, m3: 20 },
    { story: "N2", pier: "P1", combo: "Comb1", location: "Top", p: -40, v2: 4, v3: 0, t: 0, m2: 0, m3: 15 },
  ],
};

const analysis = (sign: Sign): Analysis => ({
  sign,
  summary: { passes: true, combinations: 2, failures: 0, max_demand_capacity: 0.5, steel_area: 5.1, rho: 0.001 },
  strong: { nominal: [[0, -10], [10, 0], [0, 100], [-10, 0]], design: [[0, -9], [9, 0], [0, 80], [-9, 0]], p0: 100, pt: -10, phi_pn_max: 80 },
  weak: { nominal: [[0, -10], [10, 0], [0, 100], [-10, 0]], design: [[0, -9], [9, 0], [0, 80], [-9, 0]], p0: 100, pt: -10, phi_pn_max: 80 },
  checks: [{ story: "N1", combo: "Comb1", location: "Bottom", pu: 50, m3: 20, m2: 0, dc_strong: 0.5, dc_weak: 0.1, passes: true }],
});

const status: EtabsStatus = { model: "edificio.EDB", version: "22.1", analysed: true, piers: ["P1"], stories: ["N2", "N1"], combos: ["Comb1", "Comb2"] };
const design: EtabsDesign = {
  out_dir: "C:\\out", skipped: {}, takeoff: null, steel_total_kg: 900, complete: true,
  piers: [{
    pier: "P1", found: true, complete: true, hm_m: 24.3, delta_u_cm: 5.1, seismic_case: "SX", steel_total_kg: 900, infeasible_stories: [], advice: null,
    groups: [{
      stories: ["N1", "N2"], title: "N1-N2", found: true, reason: null,
      layout: { core_bar: '3/4"', core_spacing: 10, core_length: 60, web_bar: '1/2"', web_spacing: 20 },
      max_demand_capacity: { as_exported: 0.5, inverted: 0.4 }, biaxial_demand_capacity: { as_exported: 0.6, inverted: 0.5 },
      flexure_ok: true, biaxial_ok: true, shear: [{ story: "N1", bar: '3/8"', spacing: 15, ok: true }], shear_ok: true,
      boundary_needed_cm: 40, cores_failing_hx: [], steel: { total_kg: 900 },
      section: "C:\\out\\P1\\P1_N1-N2.json", dxf: null, memoria: null,
    }],
  }],
};

const model3d: BuildingModel = {
  format: "placaia-model3d/1", model: "edificio.EDB", source_dir: "C:\\out",
  stories: [{ name: "N1", z_bottom: 0, z_top: 3 }, { name: "N2", z_bottom: 3, z_top: 6 }],
  piers: [{
    pier: "P1", status: "complete", hm_m: 24.3, delta_u_cm: 5.1, seismic_case: "SX", base_m: 0,
    groups: [{
      id: "P1:N1-N2", pier: "P1", title: "N1-N2", stories: ["N1", "N2"], found: true, reason: null, status: "complete", approval: null,
      layout: null, layout_label: "núcleos", ties: null, shear: [], max_dc: 0.5, steel_kg: 900, boundary_needed_cm: 40, hm_m: 24.3, delta_u_cm: 5.1,
      section: "C:\\out\\P1\\P1_N1-N2.json", polygon: [[0, 0], [0.3, 0], [0.3, 3], [0, 3]], cores: [], bars: [],
      story_levels: [{ name: "N1", z_bottom: 0, z_top: 3 }, { name: "N2", z_bottom: 3, z_top: 6 }], z_bottom: 0, z_top: 6,
    }],
  }],
  skipped: {}, warnings: [], bounds: { min: [0, 0, 0], max: [3, 3, 6] }, summary: { groups: 1, complete: 1, revisar: 0, aprobado: 0 },
};
const model3dLoad = vi.fn(async (_dir: string) => model3d);

const improvement: EtabsImprovement = {
  pier: "P1", mua_at: "base", ranking: ["actual"], suggested: null, notes: [], section_change: null, alternatives: [],
  baseline: {
    id: "actual", label: "Diseño actual", kind: "baseline", changes: [], requires_engineer_decision: false, decision: null, note: null,
    mua_at: "base", found: true, complete: true, shear_ok: true, steel_total_kg: 900, max_demand_capacity: 0.6, delta_steel_kg: 0,
    delta_max_demand_capacity: 0, rank: 1, files: { sections: [], dxf: [], memoria: [] }, run_id: null, design: null, design_file: null,
  },
};
const etabsImprove = vi.fn(async (_request: unknown) => improvement);
const askMock = vi.fn(async ({ ctx }: { ctx: { etabs?: { current: { improve: (pier: string) => Promise<EtabsImprovement> } | null } } }) => {
  const r = await ctx.etabs?.current?.improve("P1");
  return { text: `Mejora de ${r?.pier}`, history: [] };
});
vi.mock("./assistant", () => ({
  ask: (args: never) => askMock(args),
  createClient: () => ({}),
  apiMessage: (e: unknown) => String(e),
}));

const analyzeSign = vi.fn(async (sign: Sign) => analysis(sign));
const openProject = vi.fn(async (_cdb: string, _etabs: string | null, _pier?: string) => project);
const etabsDesign = vi.fn(async () => design);
vi.mock("./api", () => ({
  desktop: true,
  isDemo: () => false,
  openDemo: vi.fn(),
  openProject: (cdb: string, etabs: string | null, pier?: string) => openProject(cdb, etabs, pier),
  pickFile: vi.fn(),
  pickFolder: vi.fn(async () => "C:\\out"),
  analyze: (sign: Sign) => analyzeSign(sign),
  restoreRevision: async () => null,
  checkBiaxial: vi.fn(),
  exampleInputs: vi.fn(async () => null),
  shear: vi.fn(),
  boundary: vi.fn(),
  exportDxf: vi.fn(),
  alternative: vi.fn(),
  approve: vi.fn(),
  listApprovals: vi.fn(async () => []),
  etabsCliInfo: vi.fn(async () => ({ program: "placaia", source: "path" })),
  etabsCliSet: vi.fn(),
  etabsStatus: vi.fn(async () => status),
  etabsDisplacement: vi.fn(),
  etabsLastUsed: vi.fn(async () => null),
  etabsSaveLastUsed: vi.fn(async () => {}),
  etabsDesign: () => etabsDesign(),
  model3dLoad: (dir: string) => model3dLoad(dir),
  model3dExportIfc: vi.fn(),
  pickSavePath: vi.fn(),
  etabsImprove: (request: unknown) => etabsImprove(request),
}));

const { default: App } = await import("./App");

beforeEach(() => {
  openProject.mockClear(); analyzeSign.mockClear(); etabsDesign.mockClear(); model3dLoad.mockClear();
  // jsdom has no canvas; the painting itself is covered by the model3d unit tests
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(new Proxy({}, { get: () => () => undefined, set: () => true }) as unknown as CanvasRenderingContext2D);
});
afterEach(cleanup);

const designFromEtabs = async () => {
  fireEvent.click(screen.getByRole("button", { name: /Desde ETABS/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Leer modelo abierto" }));
  await screen.findByText("Analizado");
  fireEvent.change(screen.getByLabelText("R"), { target: { value: "4.86" } });
  fireEvent.change(screen.getByLabelText("Regularidad del edificio"), { target: { value: "irregular" } });
  fireEvent.change(screen.getByLabelText("Sótanos"), { target: { value: "0" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Comb1" }));
  fireEvent.change(screen.getByLabelText("Casos sísmicos"), { target: { value: "SX" } });
  fireEvent.click(screen.getByRole("button", { name: /Elegir carpeta/ }));
  await screen.findByRole("button", { name: "C:\\out" });
  fireEvent.click(screen.getByRole("button", { name: "Diseñar" }));
  return screen.findByRole("button", { name: /Abrir N1-N2/ });
};

describe("Desde ETABS in the app", () => {
  it("is the first step, and the flow still starts at Archivos", () => {
    render(<App initialView="files" />);
    const steps = within(screen.getByRole("navigation", { name: "Pasos" })).getAllByRole("button");
    expect(steps.map((b) => b.textContent)).toEqual([
      expect.stringContaining("Desde ETABS"), expect.stringContaining("Archivos"), expect.stringContaining("Signo de M"),
      expect.stringContaining("Resultados"), expect.stringContaining("Aprobación"), expect.stringContaining("Modelo 3D"),
    ]);
    expect(steps[1].getAttribute("aria-current")).toBe("step");
    expect((steps[0] as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps the form and the results when the engineer leaves the step and comes back", async () => {
    render(<App initialView="files" />);
    await designFromEtabs();
    fireEvent.click(screen.getByRole("button", { name: /Archivos/ }));
    expect(screen.queryByRole("button", { name: "Leer modelo abierto" })).toBeNull(); // hidden while away
    fireEvent.click(screen.getByRole("button", { name: /Desde ETABS/ }));
    expect(screen.getByRole("button", { name: /Abrir N1-N2/ })).toBeTruthy();
    expect((screen.getByLabelText("R") as HTMLInputElement).value).toBe("4.86");
  });

  it("opens a group's section alone, sets the sign to Como ETABS by itself and pre-fills hm and δu in shear and boundary", async () => {
    render(<App initialView="files" />);
    fireEvent.click(await designFromEtabs());
    await waitFor(() => expect(openProject).toHaveBeenCalledWith("C:\\out\\P1\\P1_N1-N2.json", null, undefined));
    await screen.findByText("CUMPLE"); // straight to the results: the sign step is skipped for sections built from ETABS
    expect(analyzeSign).toHaveBeenCalledWith("as_exported");
    expect(screen.getByText("Signo de M:").parentElement?.textContent).toContain("Como ETABS");
    const signStep = within(screen.getByRole("navigation", { name: "Pasos" })).getByRole("button", { name: /Signo de M/ });
    expect(signStep.textContent).toContain("Automático (ETABS)");

    // it can still be changed
    fireEvent.click(screen.getByRole("button", { name: /Cambiar signo/ }));
    expect((screen.getByRole("radio", { name: /Como ETABS/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/se aplicó automáticamente/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Invertido/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ver resultados" }));
    await screen.findByText("CUMPLE");
    expect(analyzeSign).toHaveBeenLastCalledWith("inverted");
    expect(signStep.textContent).not.toContain("Automático");

    fireEvent.click(screen.getByRole("tab", { name: "Corte" }));
    const panel = within(screen.getByRole("tabpanel"));
    expect((panel.getByLabelText("hm, altura total (m)") as HTMLInputElement).value).toBe("24.3");
    expect((panel.getByLabelText("R") as HTMLInputElement).value).toBe("4.86");
    expect(screen.getByText(/Valores del diseño desde ETABS/)).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Elementos de borde" }));
    expect((screen.getByLabelText("δu, desplazamiento en el tope (cm)") as HTMLInputElement).value).toBe("5.1");
    expect((screen.getByLabelText("hm, altura total (m)") as HTMLInputElement).value).toBe("24.3");

    // still editable
    fireEvent.change(screen.getByLabelText("δu, desplazamiento en el tope (cm)"), { target: { value: "6" } });
    expect((screen.getByLabelText("δu, desplazamiento en el tope (cm)") as HTMLInputElement).value).toBe("6");
  });

  it("lets the chat improve a wall from the design on screen, with the same request the button builds", async () => {
    localStorage.setItem("placaia.anthropic-key", "sk-ant-test");
    localStorage.setItem("placaia.chat-open", "1");
    render(<App initialView="files" />);
    fireEvent.click(await designFromEtabs());
    await waitFor(() => expect(openProject).toHaveBeenCalled());
    await screen.findByText("CUMPLE");
    fireEvent.change(screen.getByLabelText("Pregunta"), { target: { value: "mejorá la P1" } });
    fireEvent.click(screen.getByRole("button", { name: "Preguntar" }));
    await screen.findByText("Mejora de P1");
    expect(etabsImprove).toHaveBeenCalledWith(expect.objectContaining({
      pier: "P1", r: 4.86, drift_factor: 4.131, combos: ["Comb1"], seismic: ["SX"], baseline: "C:\\out/P1/resultado_design.json",
    }));
    localStorage.clear();
  });

  it("reports a section that cannot be opened without leaving the ETABS step", async () => {
    openProject.mockRejectedValueOnce("No se pudo leer la sección");
    render(<App initialView="files" />);
    fireEvent.click(await designFromEtabs());
    expect((await screen.findByRole("alert")).textContent).toContain("No se pudo leer la sección");
    expect(screen.getByRole("button", { name: /Abrir N1-N2/ })).toBeTruthy();
  });

  it("shows what was just designed in the final 3D model step and opens a group from it", async () => {
    render(<App initialView="files" />);
    await designFromEtabs();
    fireEvent.click(screen.getByRole("button", { name: /Modelo 3D/ }));
    await screen.findByRole("list", { name: "Placas" });
    expect(model3dLoad).toHaveBeenCalledWith("C:\\out"); // the folder of the design just made
    fireEvent.click(screen.getByRole("button", { name: /P1 N1-N2/ }));
    fireEvent.click(screen.getByRole("button", { name: "Abrir P1 N1-N2" }));
    await waitFor(() => expect(openProject).toHaveBeenCalledWith("C:\\out\\P1\\P1_N1-N2.json", null, undefined));
    await screen.findByText("CUMPLE"); // lands on the results: the sign of an ETABS section is automatic
  });

  it("remembers the folder of the last design so the 3D model step opens on it in the next session", async () => {
    localStorage.clear();
    render(<App initialView="files" />);
    await designFromEtabs();
    expect(localStorage.getItem("placaia.last-design-dir")).toBe("C:\\out");
    cleanup();
    model3dLoad.mockClear();
    localStorage.setItem("placaia.last-design-dir", "C:\\ayer");
    render(<App initialView="files" />);
    fireEvent.click(screen.getByRole("button", { name: /Modelo 3D/ }));
    await screen.findByRole("list", { name: "Placas" });
    expect(model3dLoad).toHaveBeenCalledWith("C:\\ayer");
    localStorage.clear();
  });
});
