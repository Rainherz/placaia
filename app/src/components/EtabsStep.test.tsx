import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EtabsStep, type EtabsEngine } from "./EtabsStep";
import type { ApprovalRecord, AutocadOutcome, EtabsDesign, EtabsGroup, EtabsPier, EtabsStatus } from "../types";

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

const record = (id: number, engineer: string, cip: string | null, section: string): ApprovalRecord => ({
  id, created_at: "2026-11-28T15:04:05Z", engine_version: "0.1.0", pier: "P1", sign: "inverted", passes: true,
  max_demand_capacity: 0.8, failures: 0, combinations: 3, steel_area: 10, engineer, cip, notes: "",
  cdb: { name: section.split("\\").pop() ?? section, sha256: String(id).padEnd(64, "0") }, etabs: { name: "x", sha256: "y" }, hm: 24.3, delta_u: 5.1,
});

const drawn = (over: Partial<AutocadOutcome> = {}): AutocadOutcome => ({
  mode: "autocad", drawn: 1, autocad_open: true, drawing: "C:\\planos\\e.dwg", dxf: null, warning: null, details: [],
  message: "Dibujado en AutoCAD: 1 detalle.", ...over,
});

const engine = (over: Partial<EtabsEngine> = {}): EtabsEngine => ({
  cliInfo: vi.fn(async () => ({ program: "placaia", source: "path" as const })),
  setCli: vi.fn(async (p: string | null) => ({ program: p ?? "placaia", source: p ? ("setting" as const) : ("path" as const) })),
  status: vi.fn(async () => status),
  displacement: vi.fn(async (p: string) => ({ pier: p, hm_m: 24.3, two_stories_m: 6, top_elastic_displacement_cm: 1.2, seismic_case: "SX", per_case: { SX: 1.2, SY: 0.9 } })),
  design: vi.fn(async () => outcome()),
  pickFolder: vi.fn(async () => "C:\\out"),
  lastUsed: vi.fn(async () => null),
  saveLastUsed: vi.fn(async () => {}),
  approveGroups: vi.fn(async (_sign, request, sections: string[]) => sections.map((sec, i) => record(i + 1, request.engineer, request.cip, sec))),
  autocadDraw: vi.fn(async (items) => drawn({ drawn: items.length, message: `Dibujado en AutoCAD: ${items.length} ${items.length === 1 ? "detalle" : "detalles"}.` })),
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

  // ---- one signature for every group of a pier, then straight to AutoCAD ----

  const twoGroups = outcome({
    piers: [pier({ groups: [group(), group({ stories: ["N3", "N4"], title: "N3-N4", section: "C:\\out\\P1\\P1_N3-N4.json" })] })],
  });

  const openSigning = async (eng: EtabsEngine, design = twoGroups) => {
    render(<EtabsStep desktop engine={{ ...eng, design: vi.fn(async () => design) }} onOpen={vi.fn()} />);
    await readModel();
    await fill();
    fireEvent.click(designButton());
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: "Aprobar y dibujar todas las de P1" }));
    return screen.getByRole("form", { name: /Aprobar y dibujar todas las de P1/ });
  };

  const signAll = (form: HTMLElement, { name = "Ing. Ana Quispe", cip = "123456", sign = "Invertido" as string | null, confirm = true } = {}) => {
    const q = within(form);
    fireEvent.change(q.getByLabelText(/Ingeniero responsable/), { target: { value: name } });
    if (cip) fireEvent.change(q.getByLabelText(/^CIP/), { target: { value: cip } });
    if (sign) fireEvent.click(q.getByRole("radio", { name: sign }));
    if (confirm) fireEvent.click(q.getByLabelText(/Revisé la convención de signo/));
    return q.getByRole("button", { name: "Aprobar y dibujar todas" }) as HTMLButtonElement;
  };

  it("lists the groups one signature covers", async () => {
    const form = await openSigning(engine());
    expect(within(form).getByText(/N1-N2/)).toBeTruthy();
    expect(within(form).getByText(/N3-N4/)).toBeTruthy();
    expect(within(form).getByText(/estos 2 grupos/)).toBeTruthy();
  });

  it("has no signing button for a pier whose groups found no layout", async () => {
    const none = outcome({ piers: [pier({ found: false, complete: false, groups: [group({ found: false, layout: null, section: null, reason: "sin armado", steel: null })] })] });
    render(<EtabsStep desktop engine={engine({ design: vi.fn(async () => none) })} onOpen={vi.fn()} />);
    await readModel();
    await fill();
    fireEvent.click(designButton());
    await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: /Aprobar y dibujar todas/ })).toBeNull();
  });

  it("signs once, records every group and draws them all in AutoCAD", async () => {
    const eng = engine();
    const form = await openSigning(eng);
    const go = signAll(form);
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    expect(await screen.findByText("Dibujado en AutoCAD: 2 detalles.")).toBeTruthy();
    expect(eng.approveGroups).toHaveBeenCalledTimes(1);
    expect(eng.approveGroups).toHaveBeenCalledWith(
      "inverted",
      { engineer: "Ing. Ana Quispe", cip: "123456", notes: "", sign_confirmed: true, hm: 24.3, delta_u: 5.1 },
      ["C:\\out\\P1\\P1_N1-N2.json", "C:\\out\\P1\\P1_N3-N4.json"],
    );
    expect(eng.autocadDraw).toHaveBeenCalledWith([
      { approval_id: 1, section: "C:\\out\\P1\\P1_N1-N2.json" },
      { approval_id: 2, section: "C:\\out\\P1\\P1_N3-N4.json" },
    ]);
  });

  it("shows progress while AutoCAD draws", async () => {
    let finish: (o: AutocadOutcome) => void = () => {};
    const eng = engine({ autocadDraw: vi.fn(() => new Promise<AutocadOutcome>((r) => { finish = r; })) });
    const form = await openSigning(eng);
    fireEvent.click(signAll(form));
    expect((await within(form).findByText(/Dibujando 2 detalles en AutoCAD/)).getAttribute("role")).toBe("status");
    finish(drawn({ drawn: 2, message: "Dibujado en AutoCAD: 2 detalles." }));
    expect(await screen.findByText("Dibujado en AutoCAD: 2 detalles.")).toBeTruthy();
  });

  it("reports the DXF written when AutoCAD is closed", async () => {
    const msg = "AutoCAD no está abierto: se generó DXF en C:\\o\\detalles_1-2.dxf (2 detalles).";
    const eng = engine({ autocadDraw: vi.fn(async () => drawn({ mode: "dxf", autocad_open: false, drawing: null, dxf: "C:\\o\\detalles_1-2.dxf", drawn: 2, message: msg })) });
    const form = await openSigning(eng);
    fireEvent.click(signAll(form));
    expect(await screen.findByText(msg)).toBeTruthy();
  });

  it("will not sign without name, CIP, a sign choice and the sign confirmation", async () => {
    const form = await openSigning(engine());
    const q = within(form);
    const go = () => q.getByRole("button", { name: "Aprobar y dibujar todas" }) as HTMLButtonElement;
    expect(go().disabled).toBe(true);
    fireEvent.change(q.getByLabelText(/Ingeniero responsable/), { target: { value: "Ing. Ana Quispe" } });
    fireEvent.change(q.getByLabelText(/^CIP/), { target: { value: "  " } });
    fireEvent.click(q.getByRole("radio", { name: "Invertido" }));
    fireEvent.click(q.getByLabelText(/Revisé la convención de signo/));
    expect(go().disabled).toBe(true); // a blank CIP
    fireEvent.change(q.getByLabelText(/^CIP/), { target: { value: "123456" } });
    expect(go().disabled).toBe(false);
    fireEvent.click(q.getByLabelText(/Revisé la convención de signo/));
    expect(go().disabled).toBe(true); // sign not confirmed
  });

  it("draws nothing when the backend refuses to record the approvals", async () => {
    const eng = engine({ approveGroups: vi.fn(async () => { throw "P1_N3-N4.json: No se puede aprobar: 2 de 3 combinaciones quedan fuera del diagrama."; }) });
    const form = await openSigning(eng);
    fireEvent.click(signAll(form));
    expect((await within(form).findByRole("alert")).textContent).toMatch(/No se puede aprobar/);
    expect(eng.autocadDraw).not.toHaveBeenCalled();
  });

  it("keeps the signatures when drawing fails and retries only the drawing", async () => {
    const eng = engine({
      autocadDraw: vi.fn()
        .mockRejectedValueOnce("AutoCAD: aprobación no válida. la sección cambió")
        .mockResolvedValueOnce(drawn({ drawn: 2, message: "Dibujado en AutoCAD: 2 detalles." })),
    });
    const form = await openSigning(eng);
    fireEvent.click(signAll(form));
    expect((await within(form).findByRole("alert")).textContent).toMatch(/Aprobado y registrado, pero no se dibujó/);
    fireEvent.click(within(form).getByRole("button", { name: "Reintentar" }));
    expect(await screen.findByText("Dibujado en AutoCAD: 2 detalles.")).toBeTruthy();
    expect(eng.approveGroups).toHaveBeenCalledTimes(1);
    expect(eng.autocadDraw).toHaveBeenCalledTimes(2);
  });

  it("offers only the sign the design was run for", async () => {
    const eng = engine();
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
    await readModel();
    await fill();
    fireEvent.click(screen.getByRole("radio", { name: "Invertido" }));
    fireEvent.click(designButton());
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: "Aprobar y dibujar todas las de P1" }));
    const form = screen.getByRole("form", { name: /Aprobar y dibujar todas las de P1/ });
    expect(within(form).queryByRole("radio", { name: "Como ETABS" })).toBeNull();
    expect((within(form).getByRole("radio", { name: "Invertido" }) as HTMLInputElement).checked).toBe(true);
  });
});
