import { afterEach, describe, expect, it, vi } from "vitest";
import type { BiaxialReport } from "./types";

const invoke = vi.fn();
let tauri = false;
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a), isTauri: () => tauri }));

const report: BiaxialReport = {
  angles: 72,
  signs: [
    { sign: "as_exported", passes: false, combinations: 90, failures: 2, max_demand_capacity: 1.65, governing: [] },
    { sign: "inverted", passes: true, combinations: 90, failures: 0, max_demand_capacity: 0.83, governing: [] },
  ],
  articles: [],
};

afterEach(() => { invoke.mockReset(); vi.unstubAllGlobals(); vi.resetModules(); tauri = false; });

describe("backend access", () => {
  it("opens a section on its own by sending a null forces table", async () => {
    tauri = true;
    invoke.mockResolvedValue({ name: "P1" });
    const api = await import("./api");
    await api.openProject("C:\obra\P1.json", null);
    expect(invoke).toHaveBeenCalledWith("open_project", { cdbPath: "C:\obra\P1.json", etabsPath: null, pier: null });
    await api.openProject("C:\obra\P1.json", "C:\obra\forces.csv", "P2");
    expect(invoke).toHaveBeenLastCalledWith("open_project", { cdbPath: "C:\obra\P1.json", etabsPath: "C:\obra\forces.csv", pier: "P2" });
  });

  it("asks the Rust engine for the biaxial check with the requested sign", async () => {
    tauri = true;
    invoke.mockResolvedValue(report);
    const api = await import("./api");
    expect(await api.checkBiaxial("both")).toBe(report);
    expect(invoke).toHaveBeenCalledWith("check_biaxial", { sign: "both" });
    await api.checkBiaxial("inverted");
    expect(invoke).toHaveBeenLastCalledWith("check_biaxial", { sign: "inverted" });
  });

  it("serves the example's engine output in the browser demo, filtered to the sign asked", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ biaxial: report }) })));
    const api = await import("./api");
    expect((await api.checkBiaxial("both")).signs).toHaveLength(2);
    const one = await api.checkBiaxial("inverted");
    expect(one.signs.map((s) => s.sign)).toEqual(["inverted"]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("runs the ETABS commands with the engineer's request", async () => {
    tauri = true;
    invoke.mockResolvedValue({});
    const api = await import("./api");
    const request = { pier: null, r: 4.86, drift_factor: 4.131, combos: ["Comb1"], seismic: ["SX"], signs: [], mua_at: "base" as const, out_dir: "C:\\out" };
    await api.etabsStatus();
    expect(invoke).toHaveBeenLastCalledWith("etabs_status");
    await api.etabsDisplacement("P1", ["SX", "SY"]);
    expect(invoke).toHaveBeenLastCalledWith("etabs_displacement", { pier: "P1", cases: ["SX", "SY"] });
    await api.etabsDesign(request);
    expect(invoke).toHaveBeenLastCalledWith("etabs_design", { request });
    await api.etabsLastUsed("C:\obras\a.EDB");
    expect(invoke).toHaveBeenLastCalledWith("etabs_last_used_get", { model: "C:\obras\a.EDB" });
    await api.etabsSaveLastUsed("C:\obras\a.EDB", { r: 4.86, drift_factor: 4.131 });
    expect(invoke).toHaveBeenLastCalledWith("etabs_last_used_set", { model: "C:\obras\a.EDB", used: { r: 4.86, drift_factor: 4.131 } });
    await api.etabsCliInfo();
    expect(invoke).toHaveBeenLastCalledWith("etabs_cli_info");
    await api.etabsCliSet("C:\\tools\\placaia.exe");
    expect(invoke).toHaveBeenLastCalledWith("etabs_cli_set", { path: "C:\\tools\\placaia.exe" });
  });

  it("assembles and exports the 3D model through the backend", async () => {
    tauri = true;
    invoke.mockResolvedValue({});
    const api = await import("./api");
    await api.model3dLoad("C:/out");
    expect(invoke).toHaveBeenLastCalledWith("model3d_load", { dir: "C:/out" });
    await api.model3dExportIfc("C:/out", "C:/out/edificio.ifc");
    expect(invoke).toHaveBeenLastCalledWith("model3d_export_ifc", { dir: "C:/out", out: "C:/out/edificio.ifc", withContext: false });
    await api.model3dExportIfc("C:/out", "C:/out/edificio.ifc", true);
    expect(invoke).toHaveBeenLastCalledWith("model3d_export_ifc", { dir: "C:/out", out: "C:/out/edificio.ifc", withContext: true });
    await api.model3dLoadContext("C:/out");
    expect(invoke).toHaveBeenLastCalledWith("model3d_load_context", { dir: "C:/out" });
  });

  it("writes the interaction diagrams and opens the page through the backend", async () => {
    tauri = true;
    invoke.mockResolvedValue("C:/out/diagramas_interaccion.html");
    const api = await import("./api");
    expect(await api.etabsDiagrams("C:/out")).toBe("C:/out/diagramas_interaccion.html");
    expect(invoke).toHaveBeenLastCalledWith("etabs_diagrams", { dir: "C:/out" });
    await api.openReportPage("C:/out/diagramas_interaccion.html");
    expect(invoke).toHaveBeenLastCalledWith("open_report_page", { path: "C:/out/diagramas_interaccion.html" });
  });

  it("refuses the 3D model in a plain browser without calling the backend", async () => {
    const api = await import("./api");
    await expect(api.model3dLoad("x")).rejects.toThrow(/escritorio/);
    await expect(api.model3dExportIfc("x", "y")).rejects.toThrow(/escritorio/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("refuses to read ETABS in a plain browser, in Spanish, without calling the backend", async () => {
    const api = await import("./api");
    await expect(api.etabsStatus()).rejects.toThrow(/app de escritorio/);
    await expect(api.etabsLastUsed("a.EDB")).rejects.toThrow(/escritorio/);
    await expect(api.etabsDesign({ pier: null, r: 1, drift_factor: 1, combos: [], seismic: [], signs: [], mua_at: null, out_dir: "" })).rejects.toThrow(/escritorio/);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("demo remembers the accepted layout", () => {
  afterEach(() => localStorage.clear());
  const demo = () => ({
    project: { name: "P1A", wall: { section: { rects: [], bars: ["original"] } } },
    signs: {
      as_exported: {
        analysis: { summary: { passes: false } },
        proposals: { none: { revision: { id: 5, applied: false, section_after: { rects: [], bars: ["propuesto"] } }, analysis_after: { summary: { passes: true } } } },
      },
      inverted: { analysis: { summary: { passes: true } }, proposals: {} },
    },
  });

  it("brings back an accepted proposal after the app is closed and opened again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => demo() })));
    let api = await import("./api");
    await api.openDemo();
    await api.applyRevision(5, "as_exported");

    vi.resetModules(); // a new session
    api = await import("./api");
    await api.openDemo();
    expect(await api.restoreRevision("inverted")).toBeNull();
    const back = await api.restoreRevision("as_exported");
    expect(back?.revision.id).toBe(5);
    expect(back?.revision.applied).toBe(true);
    expect(back?.project.revision).toBe(5);
    expect((back?.project.wall.section.bars as unknown[])[0]).toBe("propuesto");
    expect((await api.analyze("as_exported")).summary.passes).toBe(true);

    await api.revertRevision(5);
    vi.resetModules();
    api = await import("./api");
    await api.openDemo();
    expect(await api.restoreRevision("as_exported")).toBeNull();
  });
});
