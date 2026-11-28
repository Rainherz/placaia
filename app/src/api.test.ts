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
});
