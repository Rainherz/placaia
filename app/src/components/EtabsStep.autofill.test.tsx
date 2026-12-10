import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EtabsStep, type EtabsEngine } from "./EtabsStep";
import type { EtabsDesign, EtabsStatus, Suggested } from "../types";

afterEach(cleanup);

const MODEL = "C:\\obras\\edificio.EDB";
const status: EtabsStatus = {
  model: MODEL, version: "22.1", analysed: true,
  piers: ["P1", "P2"], stories: ["N3", "N2", "N1"], combos: ["Comb1", "Comb2", "Comb3"],
};

const suggested: Suggested = {
  combos: [
    { name: "Comb1", selected: true, kind: "gravity", reason: "Gravedad mayorada (factor máximo 1.7)." },
    { name: "Comb2", selected: true, kind: "seismic", reason: "Incluye el caso sísmico SX." },
    { name: "Comb3", selected: false, kind: "envelope", reason: "Envolvente: repite las combinaciones que agrupa." },
  ],
  seismic_cases: [
    { name: "SX", direction: "X", spectrum: { function: "ESPEC", peak: 0.1125, scale_factor: 1.81, plateau_g: 0.0207 } },
    { name: "SY", direction: "Y", spectrum: null },
  ],
  piers: [{ pier: "P1", from_story: "N1", to_story: "N3", stories: 3 }, { pier: "P2", from_story: "N2", to_story: "N3", stories: 2 }],
  out_dir: "C:\\obras\\PlacaIA",
  warnings: [],
};
const detected = (over: Partial<Suggested> = {}): EtabsStatus => ({ ...status, suggested: { ...suggested, ...over } });

const outcome = (): EtabsDesign => ({
  out_dir: "C:\\obras\\PlacaIA", takeoff: null, steel_total_kg: 10, complete: true, skipped: {},
  piers: [{
    pier: "P1", found: true, complete: true, hm_m: 24.3, delta_u_cm: 5.1, seismic_case: "SX", steel_total_kg: 10,
    infeasible_stories: [], advice: null,
    groups: [{
      stories: ["N1"], title: "N1", found: true, reason: null,
      layout: { core_bar: '3/4"', core_spacing: 10, core_length: 60, web_bar: '1/2"', web_spacing: 20 },
      max_demand_capacity: { as_exported: 0.8 }, biaxial_demand_capacity: { as_exported: 0.9 },
      flexure_ok: true, biaxial_ok: true, shear: [], shear_ok: true, boundary_needed_cm: 45, cores_failing_hx: [],
      steel: { total_kg: 10 }, section: "C:\\o\\a.json", dxf: null, memoria: null,
    }],
  }],
});

const engine = (over: Partial<EtabsEngine> = {}): EtabsEngine => ({
  cliInfo: vi.fn(async () => ({ program: "placaia", source: "path" as const })),
  setCli: vi.fn(),
  status: vi.fn(async () => status),
  displacement: vi.fn(),
  design: vi.fn(async () => outcome()),
  improve: vi.fn(),
  pickFolder: vi.fn(async () => "C:\\otra"),
  lastUsed: vi.fn(async () => null),
  saveLastUsed: vi.fn(async () => {}),
  approveGroups: vi.fn(),
  autocadDraw: vi.fn(),
  autocadDrawDraft: vi.fn(),
  ...over,
});

const read = async (eng: EtabsEngine) => {
  render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Leer modelo abierto" }));
  await screen.findByText(/edificio\.EDB/);
};
const reread = async (eng: EtabsEngine, calls: number, text: RegExp) => {
  fireEvent.click(screen.getByRole("button", { name: "Leer modelo abierto" }));
  await waitFor(() => expect(eng.status).toHaveBeenCalledTimes(calls));
  await screen.findByText(text);
};
const checked = (name: string) => (screen.getByRole("checkbox", { name }) as HTMLInputElement).checked;
const designButton = () => screen.getByRole("button", { name: /^Diseñ/ }) as HTMLButtonElement;
const used = { r: 4.86, drift_factor: 4.131, regularity: "irregular" as const, basements: 0 };

describe("EtabsStep pre-filled from the open model", () => {
  it("checks the detected design combinations, with the reason for each one, and leaves the rest unchecked", async () => {
    await read(engine({ status: vi.fn(async () => detected()) }));
    expect([checked("Comb1"), checked("Comb2"), checked("Comb3")]).toEqual([true, true, false]);
    expect(screen.getByText(/Gravedad mayorada \(factor máximo 1[.,]7\)/)).toBeTruthy();
    expect(screen.getByText(/Envolvente: repite/)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Comb2" }).getAttribute("aria-describedby")).toBeTruthy();
    expect(screen.getByText(/Detectado de ETABS: 2 de 3 combinaciones/)).toBeTruthy();
  });

  it("fills the seismic cases from the response-spectrum cases and explains a user-defined spectrum", async () => {
    await read(engine({ status: vi.fn(async () => detected()) }));
    expect((screen.getByLabelText("Casos sísmicos") as HTMLInputElement).value).toBe("SX, SY");
    expect(screen.getByText(/Detectado de ETABS: casos de espectro de respuesta SX \(X\), SY \(Y\)/)).toBeTruthy();
    expect(screen.getByText(/SX: espectro de usuario «ESPEC», meseta 0[.,]0207 g/)).toBeTruthy();
    expect(screen.getByText(/compárala con ZUCS\/R/)).toBeTruthy();
  });

  it("offers the walls with their story range and the output folder next to the model", async () => {
    await read(engine({ status: vi.fn(async () => detected()) }));
    expect(screen.getByRole("option", { name: /P1 · N1-N3/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "C:\\obras\\PlacaIA" })).toBeTruthy();
    expect(screen.getByText(/junto al modelo/)).toBeTruthy();
  });

  it("offers R, the regularity and the basements from the last design with this model, marked to confirm", async () => {
    const eng = engine({ status: vi.fn(async () => detected()), lastUsed: vi.fn(async () => used) });
    await read(eng);
    expect(eng.lastUsed).toHaveBeenCalledWith(MODEL);
    expect((screen.getByLabelText("R") as HTMLInputElement).value).toBe("4.86");
    expect((screen.getByLabelText("Regularidad del edificio") as HTMLSelectElement).value).toBe("irregular");
    expect(screen.getByText("δu = 4.131 × Δe")).toBeTruthy();
    expect((screen.getByLabelText("Sótanos") as HTMLSelectElement).value).toBe("0");
    expect(screen.getByRole("button", { name: "Confirmar R" }).textContent).toBe("confirmar");
    expect(screen.getByRole("button", { name: "Confirmar la regularidad" })).toBeTruthy();
    expect(screen.getAllByText(/Último valor usado en este modelo/).length).toBe(2);
  });

  it("designs only once R and the regularity are confirmed, and remembers them afterwards", async () => {
    const eng = engine({ status: vi.fn(async () => detected()), lastUsed: vi.fn(async () => used) });
    await read(eng);
    expect(designButton().disabled).toBe(true);
    expect(screen.getByText(/falta confirmar R y la regularidad/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar R" }));
    expect(screen.queryByRole("button", { name: "Confirmar R" })).toBeNull();
    expect(designButton().disabled).toBe(true); // the regularity still needs its confirmation
    fireEvent.click(screen.getByRole("button", { name: "Confirmar la regularidad" }));
    expect(designButton().disabled).toBe(false);
    fireEvent.click(designButton());
    await screen.findByRole("table");
    expect(eng.design).toHaveBeenCalledWith(expect.objectContaining({
      r: 4.86, drift_factor: 4.131, combos: ["Comb1", "Comb2"], seismic: ["SX", "SY"], basements: 0, out_dir: "C:\\obras\\PlacaIA",
    }));
    await waitFor(() => expect(eng.saveLastUsed).toHaveBeenCalledWith(MODEL, used));
  });

  it("counts a value the engineer types as confirmed", async () => {
    await read(engine({ status: vi.fn(async () => detected()), lastUsed: vi.fn(async () => used) }));
    fireEvent.change(screen.getByLabelText("R"), { target: { value: "6" } });
    fireEvent.change(screen.getByLabelText("Regularidad del edificio"), { target: { value: "regular" } });
    expect(screen.queryByRole("button", { name: /Confirmar/ })).toBeNull();
    expect(designButton().disabled).toBe(false);
  });

  it("does not remember a design that failed", async () => {
    const eng = engine({
      status: vi.fn(async () => detected()), lastUsed: vi.fn(async () => used),
      design: vi.fn(async () => { throw "no hay resultados"; }),
    });
    await read(eng);
    fireEvent.click(screen.getByRole("button", { name: "Confirmar R" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar la regularidad" }));
    fireEvent.click(designButton());
    await screen.findByRole("alert");
    expect(eng.saveLastUsed).not.toHaveBeenCalled();
  });

  it("leaves R, the regularity and the basements empty, with nothing to confirm, when the model was never designed", async () => {
    await read(engine({ status: vi.fn(async () => detected()) }));
    expect((screen.getByLabelText("R") as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("button", { name: /Confirmar/ })).toBeNull();
    expect(screen.getByText(/R, la regularidad y los sótanos no salen del modelo/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("R"), { target: { value: "4.86" } });
    fireEvent.change(screen.getByLabelText("Regularidad del edificio"), { target: { value: "irregular" } });
    expect(designButton().disabled).toBe(true); // the basements still have to be chosen
    expect(screen.getByText(/indicar el número de sótanos/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Sótanos"), { target: { value: "0" } });
    expect(designButton().disabled).toBe(false);
  });

  it("keeps working when the last values cannot be read", async () => {
    await read(engine({ status: vi.fn(async () => detected()), lastUsed: vi.fn(async () => { throw "sin acceso"; }) }));
    expect((screen.getByLabelText("R") as HTMLInputElement).value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the engineer's own choices when the model is read again", async () => {
    const eng = engine({ status: vi.fn(async () => detected()) });
    await read(eng);
    fireEvent.click(screen.getByRole("checkbox", { name: "Comb1" }));
    fireEvent.change(screen.getByLabelText("Casos sísmicos"), { target: { value: "SDX" } });
    await reread(eng, 2, /edificio\.EDB/);
    expect(checked("Comb1")).toBe(false);
    expect((screen.getByLabelText("Casos sísmicos") as HTMLInputElement).value).toBe("SDX");
  });

  it("starts over when another model is open", async () => {
    const other: EtabsStatus = { ...detected(), model: "C:\\obras\\otro.EDB" };
    const eng = engine({ status: vi.fn().mockResolvedValueOnce(detected()).mockResolvedValueOnce(other) });
    await read(eng);
    fireEvent.click(screen.getByRole("checkbox", { name: "Comb1" }));
    await reread(eng, 2, /otro\.EDB/);
    expect(checked("Comb1")).toBe(true);
  });

  it("ignores suggested combinations that the model no longer has", async () => {
    const ghost = { name: "Fantasma", selected: true, kind: "seismic" as const, reason: "x" };
    await read(engine({ status: vi.fn(async () => detected({ combos: [...suggested.combos, ghost] })) }));
    expect(screen.queryByRole("checkbox", { name: "Fantasma" })).toBeNull();
    expect(screen.getByText(/Detectado de ETABS: 2 de 3 combinaciones/)).toBeTruthy();
  });

  it("says so when the installed placaia does not suggest anything", async () => {
    await read(engine());
    expect(screen.getByText(/no propone valores/)).toBeTruthy();
    expect(screen.getAllByRole("checkbox").every((c) => !(c as HTMLInputElement).checked)).toBe(true);
  });

  it("explains what could not be detected instead of failing", async () => {
    const warning = "No se pudieron leer los casos de carga: escribe los casos sísmicos a mano.";
    await read(engine({
      status: vi.fn(async () => detected({
        combos: [], seismic_cases: [], piers: [], out_dir: null, warnings: [warning],
      })),
    }));
    expect(screen.getByText(warning)).toBeTruthy();
    expect(screen.getByText(/No se detectaron casos de espectro de respuesta/)).toBeTruthy();
    expect(screen.getByText(/No se detectó ninguna combinación de diseño/)).toBeTruthy();
    expect((screen.getByLabelText("Casos sísmicos") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: /Elegir carpeta/ })).toBeTruthy();
  });

  it("tells the engineer when the model has no load combinations at all", async () => {
    await read(engine({ status: vi.fn(async () => ({ ...detected({ combos: [] }), combos: [] })) }));
    expect(screen.getByText(/no tiene combinaciones de carga/i)).toBeTruthy();
  });

  it("lets the engineer change every detected value", async () => {
    const eng = engine({ status: vi.fn(async () => detected()) });
    await read(eng);
    fireEvent.click(screen.getByRole("checkbox", { name: "Comb2" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Comb3" }));
    fireEvent.change(screen.getByLabelText("Casos sísmicos"), { target: { value: "SY" } });
    fireEvent.change(screen.getByLabelText("R"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Regularidad del edificio"), { target: { value: "regular" } });
    fireEvent.change(screen.getByLabelText("Sótanos"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "C:\\obras\\PlacaIA" }));
    await screen.findByRole("button", { name: "C:\\otra" });
    fireEvent.click(designButton());
    await screen.findByRole("table");
    expect(eng.design).toHaveBeenCalledWith(expect.objectContaining({
      combos: ["Comb1", "Comb3"], seismic: ["SY"], r: 5, drift_factor: 3.75, basements: 2, out_dir: "C:\\otra",
    }));
  });
});
