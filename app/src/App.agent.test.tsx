import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EtabsStatus } from "./types";
import { buildingFixture } from "./components/buildingFixture";

const status: EtabsStatus = {
  model: "C:\obra\edificio.EDB", version: "22.1", analysed: true, piers: ["PX-A"], stories: ["N1"], combos: ["C1"],
  suggested: { combos: [{ name: "C1", selected: true, kind: "seismic", reason: "" }], seismic_cases: [{ name: "SDX", direction: null, spectrum: null }], piers: [], out_dir: "C:\obra\diseno", warnings: [] },
};

const etabsDesign = vi.fn(async () => buildingFixture);
const autocadDrawDraft = vi.fn(async () => ({ mode: "dxf", drawn: 5, autocad_open: false, drawing: null, dxf: "C:/out/x.dxf", warning: null, draft: true, details: [], message: "Escribí un DXF borrador." }));
vi.mock("./api", () => ({
  desktop: true,
  etabsStatus: async () => status,
  etabsLastUsed: async () => ({ r: 8, drift_factor: 6.8, basements: 0 }),
  etabsSaveLastUsed: async () => {},
  etabsDesign: () => etabsDesign(),
  etabsImprove: async () => { throw new Error("no improve here"); },
  etabsCliInfo: async () => ({ program: "placaia", source: "path" }),
  autocadDrawDraft: () => autocadDrawDraft(),
  pickFolder: async () => null,
  exampleInputs: async () => null,
  zapatasConfig: async () => ({ url: "http://127.0.0.1:8000", dir: "" }),
  zapatasStatus: async () => false,
}));

import App from "./App";

afterEach(() => { cleanup(); etabsDesign.mockClear(); autocadDrawDraft.mockClear(); localStorage.clear(); });

const openChat = async () => {
  await waitFor(() => expect((screen.getByRole("button", { name: "Diseñar edificio" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: /Asistente/ }));
  return screen.findByRole("dialog", { name: "Asistente del edificio" });
};

describe("building agent on the Inicio", () => {
  it("opens from a prominent Asistente button with the six quick actions above the input", async () => {
    render(<App />);
    const chat = await openChat();
    const chips = within(within(chat).getByRole("group", { name: "Acciones rápidas" })).getAllByRole("button").map((b) => b.textContent);
    expect(chips).toEqual(["Diseñá el edificio", "¿Qué placa está más exigida?", "Mejorá la placa más cargada", "Presupuesto", "Dibujalo en AutoCAD", "Mostrame el 3D"]);
    fireEvent.click(within(chat).getByRole("button", { name: "Cerrar asistente" }));
    expect(screen.queryByRole("dialog", { name: "Asistente del edificio" })).toBeNull();
  });

  it("without a key the chips still run: design on the Inicio, then budget and a draft in AutoCAD", async () => {
    render(<App />);
    const chat = await openChat();
    fireEvent.click(within(chat).getByRole("button", { name: "Diseñá el edificio" }));
    expect(await within(chat).findByText(/Diseño listo/)).toBeTruthy();
    expect(etabsDesign).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Placas diseñadas")).toBeTruthy(); // the Inicio shows the same design

    fireEvent.click(within(chat).getByRole("button", { name: "Presupuesto" }));
    expect(await within(chat).findByText(/Acero: .* kg/)).toBeTruthy();
    expect(etabsDesign).toHaveBeenCalledTimes(1); // no second design

    fireEvent.click(within(chat).getByRole("button", { name: "Dibujalo en AutoCAD" }));
    expect((await within(chat).findAllByText(/BORRADOR - SIN APROBAR/)).length).toBeGreaterThan(0);
    expect(autocadDrawDraft).toHaveBeenCalledTimes(1);
  });

  it("free text without a key says what still works instead of calling the network", async () => {
    render(<App />);
    const chat = await openChat();
    fireEvent.change(within(chat).getByLabelText("Pregunta"), { target: { value: "hola" } });
    fireEvent.click(within(chat).getByRole("button", { name: "Preguntar" }));
    expect(await within(chat).findByText(/botones rápidos/)).toBeTruthy();
  });
});
