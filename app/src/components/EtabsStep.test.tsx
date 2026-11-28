import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EtabsStep, Ratios, type EtabsEngine } from "./EtabsStep";
import type { EtabsDesign, EtabsGroup, EtabsPier, EtabsStatus } from "../types";

afterEach(cleanup);

const status: EtabsStatus = {
  model: "C:\\obras\\edificio.EDB", version: "22.1", analysed: true,
  piers: ["P1", "P2"], stories: ["N3", "N2", "N1"], combos: ["Comb1", "Comb2", "Comb3"],
};

const group = (over: Partial<EtabsGroup> = {}): EtabsGroup => ({
  stories: ["N1", "N2"], title: "N1-N2", found: true, reason: null,
  layout: { core_bar: '3/4"', core_spacing: 10, core_length: 60, web_bar: '1/2"', web_spacing: 20 },
  max_demand_capacity: { as_exported: 0.81, inverted: 0.77 },
  biaxial_demand_capacity: { as_exported: 0.9, inverted: 1.05 },
  flexure_ok: true, biaxial_ok: false,
  shear: [{ story: "N1", bar: '3/8"', spacing: 15, ok: true }, { story: "N2", bar: '3/8"', spacing: 20, ok: true }], shear_ok: true,
  boundary_needed_cm: 45, cores_failing_hx: [], steel: { total_kg: 1234.5 },
  section: "C:\\out\\P1\\P1_N1-N2.json", dxf: "C:\\out\\P1\\P1_N1-N2.dxf", memoria: "C:\\out\\P1\\memoria.xlsx",
  ...over,
});

const pier = (over: Partial<EtabsPier> = {}): EtabsPier => ({
  pier: "P1", found: true, complete: true, hm_m: 24.3, delta_u_cm: 5.1, seismic_case: "SX",
  steel_total_kg: 1234.5, infeasible_stories: [], advice: null, groups: [group()], ...over,
});

const outcome = (over: Partial<EtabsDesign> = {}): EtabsDesign => ({
  out_dir: "C:\\out", piers: [pier()], skipped: {}, takeoff: null, steel_total_kg: 1234.5, complete: true, ...over,
});

const engine = (over: Partial<EtabsEngine> = {}): EtabsEngine => ({
  cliInfo: vi.fn(async () => ({ program: "placaia", source: "path" as const })),
  setCli: vi.fn(async (p: string | null) => ({ program: p ?? "placaia", source: p ? ("setting" as const) : ("path" as const) })),
  status: vi.fn(async () => status),
  displacement: vi.fn(async (p: string) => ({ pier: p, hm_m: 24.3, two_stories_m: 6, top_elastic_displacement_cm: 1.2, seismic_case: "SX", per_case: { SX: 1.2, SY: 0.9 } })),
  design: vi.fn(async () => outcome()),
  pickFolder: vi.fn(async () => "C:\\out"),
  ...over,
});

const readModel = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Leer modelo abierto" }));
  await screen.findByText(/edificio\.EDB/);
};

const fill = async ({ r = "4.86", factor = "4.131", combos = ["Comb1", "Comb2"], seismic = "SX, SY", folder = true } = {}) => {
  fireEvent.change(screen.getByLabelText("R"), { target: { value: r } });
  fireEvent.change(screen.getByLabelText("Factor de δu"), { target: { value: factor } });
  for (const c of combos) fireEvent.click(screen.getByRole("checkbox", { name: c }));
  fireEvent.change(screen.getByLabelText("Casos sísmicos"), { target: { value: seismic } });
  if (folder) {
    fireEvent.click(screen.getByRole("button", { name: /Elegir carpeta/ }));
    await screen.findByText("C:\\out");
  }
};

const designButton = () => screen.getByRole("button", { name: /^Diseñ/ }) as HTMLButtonElement;

describe("EtabsStep", () => {
  it("is explained but unavailable outside the desktop app", () => {
    render(<EtabsStep desktop={false} engine={engine()} onOpen={vi.fn()} />);
    expect(screen.getByText(/app de escritorio/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Leer modelo abierto" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("reads the open model and shows its file, analysis state, piers and combinations", async () => {
    const eng = engine();
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
    await readModel();
    expect(eng.status).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Analizado/)).toBeTruthy();
    expect(screen.getByText(/2 placas/)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Comb3" })).toBeTruthy();
    expect((screen.getByLabelText("Placa") as HTMLSelectElement).value).toBe("__all__");
  });

  it("explains why it cannot read ETABS", async () => {
    const eng = engine({ status: vi.fn(async () => { throw "ETABS no está abierto: abre el modelo en ETABS y vuelve a intentarlo."; }) });
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Leer modelo abierto" }));
    expect((await screen.findByRole("alert")).textContent).toContain("ETABS no está abierto");
    expect(screen.queryByRole("button", { name: /^Diseñ/ })).toBeNull();
  });

  it("will not design a model without analysis results", async () => {
    const eng = engine({ status: vi.fn(async () => ({ ...status, analysed: false })) });
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
    await readModel();
    expect(screen.getByText(/Sin analizar/)).toBeTruthy();
    await fill();
    expect(designButton().disabled).toBe(true);
  });

  it("needs R, the δu factor, combinations, seismic cases and an output folder, with no defaults", async () => {
    render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} />);
    await readModel();
    expect((screen.getByLabelText("R") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Factor de δu") as HTMLInputElement).value).toBe("");
    expect(screen.getAllByRole("checkbox").every((c) => !(c as HTMLInputElement).checked)).toBe(true);
    expect(designButton().disabled).toBe(true);
    await fill({ combos: [], folder: false });
    expect(designButton().disabled).toBe(true); // no combinations, no folder
    fireEvent.click(screen.getByRole("checkbox", { name: "Comb1" }));
    expect(designButton().disabled).toBe(true); // no folder yet
    fireEvent.click(screen.getByRole("button", { name: /Elegir carpeta/ }));
    await screen.findByText("C:\\out");
    expect(designButton().disabled).toBe(false);
  });

  it("designs every wall by default, both signs and the base Mua, and shows it running", async () => {
    let finish: (d: EtabsDesign) => void = () => {};
    const eng = engine({ design: vi.fn(() => new Promise<EtabsDesign>((res) => { finish = res; })) });
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
    await readModel();
    await fill();
    fireEvent.click(designButton());
    expect(eng.design).toHaveBeenCalledWith({
      pier: null, r: 4.86, drift_factor: 4.131, combos: ["Comb1", "Comb2"], seismic: ["SX", "SY"],
      signs: [], mua_at: "base", out_dir: "C:\\out",
    });
    expect((await screen.findByRole("status")).textContent).toMatch(/Diseñando/);
    expect(designButton().disabled).toBe(true);
    finish(outcome());
    await screen.findByRole("table");
    expect(screen.queryByText(/Diseñando/)).toBeNull();
  });

  it("sends one pier, one confirmed sign and the critical Mua criterion with its explanation", async () => {
    const eng = engine();
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
    await readModel();
    await fill();
    fireEvent.change(screen.getByLabelText("Placa"), { target: { value: "P2" } });
    fireEvent.click(screen.getByRole("radio", { name: "Invertido" }));
    fireEvent.change(screen.getByLabelText("Criterio de Mua"), { target: { value: "critical_max" } });
    expect(screen.getByText(/doble curvatura/)).toBeTruthy();
    fireEvent.click(designButton());
    await screen.findByRole("table");
    expect(eng.design).toHaveBeenCalledWith(expect.objectContaining({ pier: "P2", signs: ["inverted"], mua_at: "critical_max" }));
  });

  it("lists every group with its layout, D/C per sign, shear, boundary, cores and steel", async () => {
    const eng = engine({
      design: vi.fn(async () => outcome({
        piers: [
          pier({ groups: [group(), group({ stories: ["N3"], title: "N3", shear_ok: false, shear: [{ story: "N3", bar: '3/8"', spacing: 8, ok: false }], cores_failing_hx: [1], steel: { total_kg: 400 } })] }),
          pier({ pier: "P2", found: false, complete: false, steel_total_kg: 0, groups: [group({ stories: ["N1"], title: null, found: false, layout: null, reason: "el elemento de borde requiere 90 cm", steel: null, section: null })] }),
        ],
        skipped: { C1: "el pier C1 no tiene muros" }, takeoff: "C:\\out\\metrado.xlsx", steel_total_kg: 1634.5, complete: false,
      })),
    });
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
    await readModel();
    await fill();
    fireEvent.click(designButton());
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row");
    const first = rows[1].textContent ?? "";
    expect(first).toContain("N1-N2");
    expect(first).toContain('3/4"');
    expect(first).toMatch(/Como ETABS 0[.,]81/);
    expect(first).toMatch(/Invertido 1[.,]05/);
    expect(first).toContain("OK");
    expect(first).toContain("45 cm");
    expect(first).toMatch(/1[.,]?234[.,]5/);
    const second = rows[2].textContent ?? "";
    expect(second).toContain("NO");
    expect(second).toMatch(/no cumplen/i);
    expect(rows[3].textContent).toContain("el elemento de borde requiere 90 cm");
    expect(screen.getByText(/C1/)).toBeTruthy();
    expect(screen.getByText(/no tiene muros/)).toBeTruthy();
    expect(screen.getByText(/SIN APROBAR/)).toBeTruthy();
    expect((within(rows[3]).queryByRole("button", { name: /Abrir/ }))).toBeNull(); // nothing to open
  });

  it("opens a group's section file with the pier and the request that produced it", async () => {
    const onOpen = vi.fn();
    render(<EtabsStep desktop engine={engine()} onOpen={onOpen} />);
    await readModel();
    await fill();
    fireEvent.click(designButton());
    const table = await screen.findByRole("table");
    fireEvent.click(within(table).getByRole("button", { name: /Abrir N1-N2/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    const arg = onOpen.mock.calls[0][0];
    expect(arg.section).toBe("C:\\out\\P1\\P1_N1-N2.json");
    expect(arg.pier.pier).toBe("P1");
    expect(arg.pier.hm_m).toBe(24.3);
    expect(arg.request).toEqual(expect.objectContaining({ r: 4.86, drift_factor: 4.131 }));
  });

  it("keeps the engineer's inputs when the design fails and tells why", async () => {
    const eng = engine({ design: vi.fn(async () => { throw "El modelo abierto no tiene resultados: ejecuta el análisis en ETABS y vuelve a intentarlo."; }) });
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
    await readModel();
    await fill();
    fireEvent.click(designButton());
    expect((await screen.findByRole("alert")).textContent).toContain("no tiene resultados");
    expect((screen.getByLabelText("R") as HTMLInputElement).value).toBe("4.86");
    expect(designButton().disabled).toBe(false);
  });

  it("previews hm and the elastic displacement of the chosen wall for the seismic cases", async () => {
    const eng = engine();
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
    await readModel();
    await fill();
    expect((screen.getByRole("button", { name: "Ver desplazamiento" }) as HTMLButtonElement).disabled).toBe(true); // "todas"
    fireEvent.change(screen.getByLabelText("Placa"), { target: { value: "P1" } });
    fireEvent.click(screen.getByRole("button", { name: "Ver desplazamiento" }));
    await waitFor(() => expect(eng.displacement).toHaveBeenCalledWith("P1", ["SX", "SY"]));
    expect(await screen.findByText(/hm 24[.,]30 m/)).toBeTruthy();
    expect(screen.getByText(/δu = 4[.,]131 × 1[.,]200 = 4[.,]957 cm/)).toBeTruthy();
  });

  it("shows where the command line is looked for and saves another path", async () => {
    const eng = engine();
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
    expect(await screen.findByText(/placaia \(en el PATH\)/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Ruta de placaia"), { target: { value: "C:\\tools\\placaia.exe" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar ruta" }));
    await waitFor(() => expect(eng.setCli).toHaveBeenCalledWith("C:\\tools\\placaia.exe"));
    expect(await screen.findByText(/C:\\tools\\placaia\.exe \(guardada\)/)).toBeTruthy();
  });
});


describe("Ratios", () => {
  it("shows an unbounded ratio as a failing ∞, never as 0", () => {
    const { container } = render(<Ratios values={{ as_exported: 0.8, inverted: null }} />);
    expect(container.textContent).toContain("∞");
    expect(container.textContent).not.toMatch(/Invertido 0\.00|0\.00$/);
    const bad = [...container.querySelectorAll(".bad")].map((e) => e.textContent);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toContain("∞");
  });
});
