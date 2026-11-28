import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EtabsStatus } from "./types";
import { buildingFixture } from "./components/buildingFixture";

const status: EtabsStatus = {
  model: "C:\\obra\\edificio.EDB", version: "22.1", analysed: true, piers: ["PX-A"], stories: ["N1"], combos: ["C1"],
  suggested: { combos: [{ name: "C1", selected: true, kind: "seismic", reason: "" }], seismic_cases: [{ name: "SDX", direction: null, spectrum: null }], piers: [], out_dir: "C:\\obra\\diseno", warnings: [] },
};

const etabsStatus = vi.fn(async () => status);
const etabsDesign = vi.fn(async () => buildingFixture);
vi.mock("./api", () => ({
  desktop: true,
  etabsStatus: () => etabsStatus(),
  etabsLastUsed: async () => ({ r: 8, drift_factor: 6.8 }),
  etabsSaveLastUsed: async () => {},
  etabsDesign: () => etabsDesign(),
  etabsCliInfo: async () => ({ program: "placaia", source: "path" }),
  pickFolder: async () => null,
  exampleInputs: async () => null,
  zapatasConfig: async () => ({ url: "http://127.0.0.1:8000", dir: "" }),
  zapatasStatus: async () => false,
}));

import App from "./App";

afterEach(() => { cleanup(); etabsStatus.mockClear(); etabsDesign.mockClear(); localStorage.clear(); });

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
});
