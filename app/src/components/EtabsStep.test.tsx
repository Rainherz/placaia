import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EtabsStep, Ratios, type EtabsBridge, type EtabsEngine } from "./EtabsStep";
import type { ApprovalRecord, AutocadOutcome, CriterioBlock, EtabsAlternative, EtabsDesign, EtabsGroup, EtabsImprovement, EtabsPier, EtabsStatus } from "../types";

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

const alt = (over: Partial<EtabsAlternative> = {}): EtabsAlternative => ({
  id: "actual", label: "Diseño actual", kind: "baseline", changes: [], requires_engineer_decision: false, decision: null, note: null,
  mua_at: "base", found: true, complete: true, shear_ok: true, steel_total_kg: 1234.5, max_demand_capacity: 1.05,
  delta_steel_kg: 0, delta_max_demand_capacity: 0, rank: 2,
  files: { sections: ["C:\\out\\P1\\P1_N1-N2.json"], dxf: [], memoria: [] }, run_id: "r0", design: null,
  design_file: "C:\\out\\P1\\resultado_design.json", ...over,
});

const improvedPier = pier({
  steel_total_kg: 1100, groups: [
    group({ stories: ["N1"], title: "N1", section: "C:\\out\\mejoras_P1\\groups_3\\P1_N1.json", steel: { total_kg: 700 }, layout: { core_bar: '1"', core_spacing: 10, core_length: 90, web_bar: '3/8"', web_spacing: 20 } }),
    group({ stories: ["N2"], title: "N2", section: "C:\\out\\mejoras_P1\\groups_3\\P1_N2.json", steel: { total_kg: 400 } }),
  ],
});

const improvement = (over: Partial<EtabsImprovement> = {}): EtabsImprovement => ({
  pier: "P1", mua_at: "base", baseline: alt(), ranking: ["groups_3", "actual", "mua_critical_max"], suggested: "groups_3", notes: ["La grilla ya estaba extendida"],
  alternatives: [
    alt({ id: "groups_3", label: "3 grupos de pisos", kind: "groups", changes: ["De 1 a 2 grupos de pisos"], steel_total_kg: 1100, delta_steel_kg: -134.5,
      max_demand_capacity: 0.97, delta_max_demand_capacity: -0.08, rank: 1, design: improvedPier, design_file: "C:\\out\\mejoras_P1\\groups_3\\resultado_design.json" }),
    alt({ id: "mua_critical_max", label: "Mua: máximo en el piso base", kind: "mua", mua_at: "critical_max", changes: ["Criterio de Mua: base (lectura literal) → máximo en el piso base"],
      requires_engineer_decision: true, decision: "mua_criterion", note: "El criterio de Mua es decisión del ingeniero: PlacaIA muestra ambos y no elige.",
      steel_total_kg: 1300, delta_steel_kg: 65.5, shear_ok: false, complete: false, rank: 3, design: pier({ steel_total_kg: 1300 }),
      design_file: "C:\\out\\mejoras_P1\\mua_critical_max\\resultado_design.json" }),
  ],
  section_change: {
    found: true, step_cm: 5, max_extra_cm: 50, requires_engineer_decision: true, applied: false,
    note: "Cambio estructural a considerar por el ingeniero: PlacaIA no lo aplica ni escribe nada en ETABS.",
    groups: [{ stories: ["N1", "N2"], failing_stories: ["N1"], current_thickness_cm: 25, needed_thickness_cm: 30, found: true }],
  },
  ...over,
});

const engine = (over: Partial<EtabsEngine> = {}): EtabsEngine => ({
  cliInfo: vi.fn(async () => ({ program: "placaia", source: "path" as const })),
  setCli: vi.fn(async (p: string | null) => ({ program: p ?? "placaia", source: p ? ("setting" as const) : ("path" as const) })),
  status: vi.fn(async () => status),
  displacement: vi.fn(async (p: string) => ({ pier: p, hm_m: 24.3, two_stories_m: 6, top_elastic_displacement_cm: 1.2, seismic_case: "SX", per_case: { SX: 1.2, SY: 0.9 } })),
  design: vi.fn(async () => outcome()),
  improve: vi.fn(async () => improvement()),
  pickFolder: vi.fn(async () => "C:\\out"),
  lastUsed: vi.fn(async () => null),
  saveLastUsed: vi.fn(async () => {}),
  approveGroups: vi.fn(async (_sign, request, sections: string[]) => sections.map((sec, i) => record(i + 1, request.engineer, request.cip, sec))),
  autocadDraw: vi.fn(async (items) => drawn({ drawn: items.length, message: `Dibujado en AutoCAD: ${items.length} ${items.length === 1 ? "detalle" : "detalles"}.` })),
  autocadDrawDraft: vi.fn(async (sections) => drawn({ draft: true, drawn: sections.length, message: `Borrador dibujado en AutoCAD: ${sections.length} ${sections.length === 1 ? "detalle" : "detalles"} (sin aprobar).` })),
  ...over,
});

const readModel = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Leer modelo abierto" }));
  await screen.findByText(/edificio\.EDB/);
};

const fill = async ({ r = "4.86", regularity = "irregular", combos = ["Comb1", "Comb2"], seismic = "SX, SY", folder = true } = {}) => {
  fireEvent.change(screen.getByLabelText("R"), { target: { value: r } });
  fireEvent.change(screen.getByLabelText("Regularidad del edificio"), { target: { value: regularity } });
  fireEvent.change(screen.getByLabelText("Sótanos"), { target: { value: "0" } });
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

  it("needs R, the regularity, the basements, combinations, seismic cases and an output folder, with no defaults", async () => {
    render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} />);
    await readModel();
    expect((screen.getByLabelText("R") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Regularidad del edificio") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Sótanos") as HTMLSelectElement).value).toBe("");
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
      signs: [], mua_at: "base", criterio: "ingeniero", redundante: false, basements: 0, out_dir: "C:\\out",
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

  describe("design criterion", () => {
    const block = (over: Partial<CriterioBlock> = {}): CriterioBlock => ({
      perfil: "ingeniero", etiqueta: "Criterio del ingeniero (Proyecto_BIM)", redundante: false,
      criterios: [{
        id: "CRIT-03-§1.2-2", descripcion: "Diseño por cortante en el plano del muro", fuente: "03_acero_transversal.md §1",
        estado: "pendiente_de_confirmar", implementado: true, verificado: false,
        referencia: "Proyecto_BIM HACKATHON/criterios/03_acero_transversal.md §1 — pendiente de confirmar por el ingeniero",
      }],
      pendientes: [],
      advertencias: [
        { criterio: "CRIT-03-§1.no-verifica", tipo: "e060", articulo: "E060_2009.11.10.10", mensaje: "ρh queda bajo el mínimo de E.060" },
        { criterio: "CRIT-01-§4.leb-adoptada", tipo: "pendiente", articulo: null, mensaje: "se propone Leb redondeada a 5 cm" },
      ],
      ...over,
    });

    it("offers the engineer's criterion by default and E.060 beside it, with what each means", async () => {
      render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} />);
      await readModel();
      const select = screen.getByLabelText("Criterio de diseño") as HTMLSelectElement;
      expect(select.value).toBe("ingeniero");
      expect(Array.from(select.options).map((o) => [o.value, o.textContent])).toEqual([
        ["ingeniero", "Ingeniero (Proyecto_BIM)"], ["e060", "E.060"],
      ]);
      expect(screen.getByText(/pendientes de que el ingeniero los confirme/)).toBeTruthy();
      fireEvent.change(select, { target: { value: "e060" } });
      expect(screen.getByText(/comportamiento anterior del motor/)).toBeTruthy();
      expect((screen.getByRole("checkbox", { name: /Placa redundante/ }) as HTMLInputElement).checked).toBe(false);
    });

    it("sends the chosen criterion and the redundant flag with the design", async () => {
      const eng = engine();
      render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
      await readModel();
      await fill();
      fireEvent.change(screen.getByLabelText("Criterio de diseño"), { target: { value: "e060" } });
      fireEvent.click(screen.getByRole("checkbox", { name: /Placa redundante/ }));
      fireEvent.click(designButton());
      await screen.findByRole("table");
      expect(eng.design).toHaveBeenCalledWith(expect.objectContaining({ criterio: "e060", redundante: true }));
    });

    it("shows the criterion of the result with its warnings, naming the E.060 article and the pending points", async () => {
      const eng = engine({ design: vi.fn(async () => outcome({ criterio: block({ redundante: true }) })) });
      render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
      await readModel();
      await fill();
      fireEvent.click(designButton());
      const note = await screen.findByRole("region", { name: "Criterio de diseño" });
      expect(within(note).getByText(/Criterio del ingeniero \(Proyecto_BIM\)/)).toBeTruthy();
      expect(within(note).getByText(/placa redundante/)).toBeTruthy();
      const warnings = within(note).getByRole("list", { name: "Advertencias del criterio" });
      const items = within(warnings).getAllByRole("listitem");
      expect(items).toHaveLength(2);
      expect(items[0].textContent).toMatch(/Menos estricto que E\.060.*CRIT-03-§1\.no-verifica.*E060_2009\.11\.10\.10/);
      expect(items[1].textContent).toMatch(/Pendiente.*CRIT-01-§4\.leb-adoptada/);
      fireEvent.click(within(note).getByText("Criterios aplicados"));
      expect(within(note).getByText(/CRIT-03-§1\.2-2/)).toBeTruthy();
    });

    it("shows no criterion block for a result that has none", async () => {
      render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} />);
      await readModel();
      await fill();
      fireEvent.click(designButton());
      await screen.findByRole("table");
      expect(screen.queryByRole("region", { name: "Criterio de diseño" })).toBeNull();
    });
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
    expect(first).toMatch(/5[.,]10 cm/); // δu of the wall (delta_u_cm of the engine)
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

  it("has a δu column and says which stories are basements where shear is not checked", async () => {
    const basement = { story: "N1", bar: "", spacing: 0, ok: true, basement: true, status: "no se revisa corte: sótano" };
    const eng = engine({
      design: vi.fn(async () => outcome({ piers: [pier({ groups: [group({ shear: [basement, { story: "N2", bar: '3/8"', spacing: 20, ok: true }] })] })] })),
    });
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
    await readModel();
    await fill();
    fireEvent.click(designButton());
    const table = await screen.findByRole("table");
    expect(within(table).getByRole("columnheader", { name: "δu" })).toBeTruthy();
    const cell = within(table).getByText("OK").closest("td");
    expect(cell?.getAttribute("title")).toContain("N1: no se revisa corte: sótano");
    expect(cell?.getAttribute("title")).toContain('N2: 3/8" @ 20 cm');
  });

  it("offers 0 up to one less than the stories as basements, and sends the number chosen", async () => {
    const eng = engine();
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
    await readModel();
    const select = screen.getByLabelText("Sótanos") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["", "0", "1", "2"]); // the model has 3 stories
    await fill();
    fireEvent.change(select, { target: { value: "2" } });
    fireEvent.click(designButton());
    await screen.findByRole("table");
    expect(eng.design).toHaveBeenCalledWith(expect.objectContaining({ basements: 2 }));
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

  // ---- the draft: one button, no name, no CIP, no approval ----

  const openDesign = async (eng: EtabsEngine, design = twoGroups) => {
    render(<EtabsStep desktop engine={{ ...eng, design: vi.fn(async () => design) }} onOpen={vi.fn()} />);
    await readModel();
    await fill();
    fireEvent.click(designButton());
    await screen.findByRole("table");
  };

  it("draws the pier's groups as a draft straight away, without approving anything", async () => {
    const eng = engine();
    await openDesign(eng);
    expect(screen.getByText(/Borrador sin aprobar: no válido para construcción/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dibujar borrador en AutoCAD de P1" }));
    expect(await screen.findByText("Borrador dibujado en AutoCAD: 2 detalles (sin aprobar).")).toBeTruthy();
    expect(eng.autocadDrawDraft).toHaveBeenCalledTimes(1);
    expect(eng.autocadDrawDraft).toHaveBeenCalledWith([String.raw`C:\out\P1\P1_N1-N2.json`, String.raw`C:\out\P1\P1_N3-N4.json`]);
    expect(eng.approveGroups).not.toHaveBeenCalled();
    expect(eng.autocadDraw).not.toHaveBeenCalled();
  });

  it("shows progress while the draft is drawn and offers a retry when it fails", async () => {
    let finish: (o: AutocadOutcome) => void = () => {};
    const eng = engine({
      autocadDrawDraft: vi.fn()
        .mockRejectedValueOnce("AutoCAD no responde")
        .mockImplementationOnce(() => new Promise<AutocadOutcome>((r) => { finish = r; })),
    });
    await openDesign(eng);
    fireEvent.click(screen.getByRole("button", { name: "Dibujar borrador en AutoCAD de P1" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/AutoCAD no responde/);
    fireEvent.click(screen.getByRole("button", { name: "Reintentar el borrador de P1" }));
    expect((await screen.findByText(/Dibujando el borrador de P1 en AutoCAD/)).getAttribute("role")).toBe("status");
    finish(drawn({ draft: true, drawn: 2, message: "Borrador dibujado en AutoCAD: 2 detalles (sin aprobar)." }));
    expect(await screen.findByText("Borrador dibujado en AutoCAD: 2 detalles (sin aprobar).")).toBeTruthy();
    expect(eng.approveGroups).not.toHaveBeenCalled();
  });

  it("has no draft button for a pier without any section file", async () => {
    const none = outcome({ piers: [pier({ found: false, complete: false, groups: [group({ found: false, layout: null, section: null, reason: "sin armado", steel: null })] })] });
    await openDesign(engine(), none);
    expect(screen.queryByRole("button", { name: /Dibujar borrador/ })).toBeNull();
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

  describe("Mejorar", () => {
    const designed = async (eng = engine(), extra: { bridge?: { current: EtabsBridge | null }; onOpen?: () => void } = {}) => {
      render(<EtabsStep desktop engine={eng} onOpen={extra.onOpen ?? vi.fn()} bridge={extra.bridge} />);
      await readModel();
      await fill();
      fireEvent.click(designButton());
      await screen.findByRole("table");
      return eng;
    };
    const improve = async (name = "Mejorar P1") => {
      fireEvent.click(screen.getByRole("button", { name }));
      return screen.findByRole("region", { name: /Mejoras de P1/ });
    };

    it("asks the engine for alternatives of that wall with the engineer's own parameters and the earlier result as baseline", async () => {
      const eng = await designed();
      await improve();
      expect(eng.improve).toHaveBeenCalledWith({
        pier: "P1", r: 4.86, drift_factor: 4.131, combos: ["Comb1", "Comb2"], seismic: ["SX", "SY"],
        signs: [], mua_at: "base", criterio: "ingeniero", redundante: false, basements: 0, out_dir: "C:\\out", baseline: "C:\\out/P1/resultado_design.json",
      });
    });

    it("a single-wall design keeps its resultado_design.json in the output folder itself", async () => {
      const eng = engine();
      render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} />);
      await readModel();
      await fill();
      fireEvent.change(screen.getByLabelText("Placa"), { target: { value: "P1" } });
      fireEvent.click(designButton());
      await screen.findByRole("table");
      await improve();
      expect(eng.improve).toHaveBeenCalledWith(expect.objectContaining({ pier: "P1", baseline: "C:\\out/resultado_design.json" }));
    });

    it("shows it running and blocks other work meanwhile", async () => {
      let finish: (i: EtabsImprovement) => void = () => {};
      await designed(engine({ improve: vi.fn(() => new Promise<EtabsImprovement>((res) => { finish = res; })) }));
      fireEvent.click(screen.getByRole("button", { name: "Mejorar P1" }));
      expect((await screen.findByRole("status")).textContent).toMatch(/Buscando mejoras de P1/);
      expect((screen.getByRole("button", { name: "Mejorar P1" }) as HTMLButtonElement).disabled).toBe(true);
      finish(improvement());
      await screen.findByRole("region", { name: /Mejoras de P1/ });
      expect(screen.queryByText(/Buscando mejoras/)).toBeNull();
    });

    it("compares the current design with every alternative: steel, deltas, D/C, shear, completeness and what changed", async () => {
      await designed();
      const card = await improve();
      const rows = within(card).getAllByRole("row");
      expect(rows).toHaveLength(4); // header + best + current + Mua
      const best = rows[1].textContent ?? "";
      expect(best).toContain("3 grupos de pisos");
      expect(best).toMatch(/1[.,]?100/);
      expect(best).toMatch(/[−-]134[.,]5/);
      expect(best).toMatch(/0[.,]97/);
      expect(best).toMatch(/[−-]0[.,]08/);
      expect(best).toContain("De 1 a 2 grupos de pisos");
      expect(best).toContain("Sugerida");
      expect(rows[2].textContent).toContain("Diseño actual");
      expect(rows[3].textContent).toMatch(/corte no cumple/i);
      expect(within(card).getByText(/La grilla ya estaba extendida/)).toBeTruthy();
    });

    it("flags the Mua criterion as the engineer's decision and never suggests it", async () => {
      await designed();
      const card = await improve();
      expect(within(card).getAllByText("requiere decisión del ingeniero").length).toBe(2); // Mua row + structural change
      const rows = within(card).getAllByRole("row");
      expect(within(rows[3]).getByText("requiere decisión del ingeniero")).toBeTruthy();
      expect(within(rows[3]).queryByText("Sugerida")).toBeNull();
      expect(within(rows[1]).queryByText("requiere decisión del ingeniero")).toBeNull();
    });

    it("shows the thickness the engine needs as a structural suggestion that cannot be applied", async () => {
      await designed();
      const card = await improve();
      const box = within(card).getByRole("note", { name: "Cambio estructural sugerido" });
      expect(box.textContent).toMatch(/N1-N2/);
      expect(box.textContent).toMatch(/25 cm/);
      expect(box.textContent).toMatch(/30 cm/);
      expect(box.textContent).toMatch(/no lo aplica/i);
      expect(within(box).queryByRole("button")).toBeNull();
    });

    it("says so when even the largest thickness tried does not carry the shear", async () => {
      const sc = { ...improvement().section_change!, found: false, groups: [{ stories: ["N1"], failing_stories: ["N1"], current_thickness_cm: 25, needed_thickness_cm: null, found: false }] };
      await designed(engine({ improve: vi.fn(async () => improvement({ section_change: sc })) }));
      const card = await improve();
      expect(within(card).getByRole("note", { name: "Cambio estructural sugerido" }).textContent).toMatch(/más de 75 cm/);
    });

    it("omits the structural suggestion when shear is within its maximum strength", async () => {
      await designed(engine({ improve: vi.fn(async () => improvement({ section_change: null })) }));
      const card = await improve();
      expect(within(card).queryByRole("note", { name: "Cambio estructural sugerido" })).toBeNull();
    });

    it("uses an alternative: it replaces the row, its files open for review and the design stays unapproved", async () => {
      const onOpen = vi.fn();
      await designed(engine(), { onOpen });
      const card = await improve();
      expect(within(within(card).getAllByRole("row")[2]).queryByRole("button", { name: /Usar esta alternativa/ })).toBeNull(); // the current design
      fireEvent.click(within(card).getByRole("button", { name: "Usar esta alternativa: 3 grupos de pisos" }));
      const table = screen.getByRole("table", { name: /Resultados/ });
      const body = within(table).getAllByRole("row").slice(1).map((r) => r.textContent ?? "");
      expect(body).toHaveLength(2);
      expect(body[0]).toContain('1"');
      expect(body[0]).toMatch(/700/);
      expect(screen.getByText(/acero total/).textContent).toMatch(/1[.,]?100/);
      expect(screen.getByText(/SIN APROBAR/)).toBeTruthy();
      expect(screen.getByText(/Alternativa en uso en P1: 3 grupos de pisos/)).toBeTruthy();
      fireEvent.click(within(table).getByRole("button", { name: /Abrir N1 \(P1\)/ }));
      expect(onOpen.mock.calls[0][0].section).toBe("C:\\out\\mejoras_P1\\groups_3\\P1_N1.json");
    });

    it("a Mua alternative needs an explicit click like any other, and the next improvement starts from what is in use", async () => {
      const eng = engine();
      await designed(eng);
      const card = await improve();
      fireEvent.click(within(card).getByRole("button", { name: "Usar esta alternativa: Mua: máximo en el piso base" }));
      expect(eng.improve).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: "Mejorar P1" }));
      await waitFor(() => expect(eng.improve).toHaveBeenCalledTimes(2));
      expect(eng.improve).toHaveBeenLastCalledWith(expect.objectContaining({ mua_at: "critical_max", baseline: "C:\\out\\mejoras_P1\\mua_critical_max\\resultado_design.json" }));
    });

    it("an alternative the engine could not design cannot be used", async () => {
      const bad = alt({ id: "grid", label: "Grilla extendida", kind: "grid", found: false, complete: false, rank: 3, design: null });
      await designed(engine({ improve: vi.fn(async () => improvement({ alternatives: [bad], ranking: ["actual", "grid"], suggested: null })) }));
      const card = await improve();
      expect(within(card).queryByRole("button", { name: /Usar esta alternativa/ })).toBeNull();
    });

    it("reports a failed search and keeps the design", async () => {
      await designed(engine({ improve: vi.fn(async () => { throw "ETABS no está abierto: abre el modelo en ETABS y vuelve a intentarlo."; }) }));
      fireEvent.click(screen.getByRole("button", { name: "Mejorar P1" }));
      expect((await screen.findByRole("alert")).textContent).toContain("ETABS no está abierto");
      expect(screen.getByRole("table", { name: /Resultados/ })).toBeTruthy();
    });

    it("can be closed", async () => {
      await designed();
      const card = await improve();
      fireEvent.click(within(card).getByRole("button", { name: "Cerrar comparación" }));
      expect(screen.queryByRole("region", { name: /Mejoras de P1/ })).toBeNull();
    });

    it("lets the assistant ask for the same improvement and shows its card", async () => {
      const bridge: { current: EtabsBridge | null } = { current: null };
      const eng = await designed(engine(), { bridge });
      expect(bridge.current?.piers()).toEqual(["P1"]);
      const result = await bridge.current!.improve("P1");
      expect(result.suggested).toBe("groups_3");
      expect(eng.improve).toHaveBeenCalledWith(expect.objectContaining({ pier: "P1" }));
      expect(await screen.findByRole("region", { name: /Mejoras de P1/ })).toBeTruthy();
      await expect(bridge.current!.improve("P9")).rejects.toThrow(/P9/);
    });

    it("has nothing to improve before a design exists", async () => {
      const bridge: { current: EtabsBridge | null } = { current: null };
      render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} bridge={bridge} />);
      expect(bridge.current?.piers()).toEqual([]);
      await expect(bridge.current!.improve("P1")).rejects.toThrow(/diseño desde ETABS/);
    });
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
