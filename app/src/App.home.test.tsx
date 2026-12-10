import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EtabsStatus, SavedDesign } from "./types";
import { buildingFixture } from "./components/buildingFixture";

const status: EtabsStatus = {
  model: "C:\\obra\\edificio.EDB", version: "22.1", analysed: true, piers: ["PX-A"], stories: ["N1"], combos: ["C1"],
  suggested: { combos: [{ name: "C1", selected: true, kind: "seismic", reason: "" }], seismic_cases: [{ name: "SDX", direction: null, spectrum: null }], piers: [], out_dir: "C:\\obra\\diseno", warnings: [] },
};

const etabsStatus = vi.fn(async () => status);
const etabsDesign = vi.fn(async () => buildingFixture);
const zapatasStart = vi.fn();
let zapatasDir = "";
let zapatasUp = false;
let saved: SavedDesign | null = null;
vi.mock("./api", () => ({
  desktop: true,
  etabsStatus: () => etabsStatus(),
  etabsLastUsed: async () => ({ r: 8, drift_factor: 6.8, basements: 0 }),
  etabsSaveLastUsed: async () => {},
  etabsDesign: () => etabsDesign(),
  etabsCliInfo: async () => ({ program: "placaia", source: "path" }),
  pickFolder: async () => null,
  exampleInputs: async () => null,
  zapatasConfig: async () => ({ url: "http://127.0.0.1:8000", dir: zapatasDir }),
  zapatasStatus: async () => zapatasUp,
  zapatasStart: async () => { zapatasStart(); },
  savedDesignLoad: async () => saved,
  preciosGet: async () => ({ acero: 4.1, concreto: 295, bombeo: 38, bombeo_on: false }),
  preciosSet: async () => {},
}));

import App from "./App";

afterEach(() => { cleanup(); etabsStatus.mockClear(); etabsDesign.mockClear(); zapatasStart.mockClear(); zapatasDir = ""; zapatasUp = false; saved = null; localStorage.clear(); });

describe("App opens on the home screen", () => {
  it("starts on Inicio, reading ETABS, with the step-by-step flow out of the way", async () => {
    render(<App />);
    expect(await screen.findByText("ETABS: edificio.EDB · analizado")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Diseñar edificio" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Pasos" })).toBeNull();
    expect(etabsStatus).toHaveBeenCalledTimes(1);
  });

  it("goes to the wizard from Avanzado and back to the home with its results intact", async () => {
    render(<App />);
    await waitFor(() => expect((screen.getByRole("button", { name: "Diseñar edificio" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Diseñar edificio" }));
    await screen.findByLabelText("Placas diseñadas");

    fireEvent.click(screen.getByRole("button", { name: /Avanzado/ }));
    expect(screen.getByRole("navigation", { name: "Pasos" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "← Inicio" }));
    expect(screen.getByLabelText("Placas diseñadas")).toBeTruthy();
    expect(etabsStatus).toHaveBeenCalledTimes(1); // the home was kept, not read again
  });

  it("opens the footing tab from the Zapatas action", async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Zapatas" }));
    expect(screen.getByRole("navigation", { name: "Programas externos" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Zapatas" })).toBeTruthy();
  });

  it("shows the last design at once, without running etabsDesign", async () => {
    saved = { design: { ...buildingFixture, out_dir: "D:\obra\diseno" }, modified_ms: Date.UTC(2026, 4, 20, 15, 30), diagrams: null, ifc: null, dxf: null };
    render(<App />);
    expect(await screen.findByLabelText("Placas diseñadas")).toBeTruthy();
    expect(screen.getByText(/Último diseño ·/)).toBeTruthy();
    expect(etabsDesign).not.toHaveBeenCalled();
  });
});

describe("Zapatas warm-up at startup", () => {
  it("starts the footing program in the background, without opening its tab, when it is down and its folder is set", async () => {
    zapatasDir = "D:\zapatas";
    render(<App />);
    await waitFor(() => expect(zapatasStart).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("navigation", { name: "Programas externos" })).toBeNull(); // still on the home
    await waitFor(() => expect(document.querySelector("iframe")).not.toBeNull()); // mounted hidden, ready for the tab
    expect(document.querySelector("iframe")?.closest("[hidden]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Zapatas" }).querySelector(".state-dot")?.getAttribute("data-state")).toBe("up");
  });

  it("does not start it when it already answers", async () => {
    zapatasDir = "D:\zapatas";
    zapatasUp = true;
    render(<App />);
    await waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());
    expect(zapatasStart).not.toHaveBeenCalled();
  });
});
