import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildingModel, ContextModel, ModelGroup } from "../model3d/types";
import { Model3DStep, type Model3DEngine } from "./Model3DStep";

beforeEach(() => {
  // jsdom has no canvas: a recording stub is enough, the painting itself is covered by draw.test.ts
  const ctx = new Proxy({}, { get: () => () => undefined, set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const group = (over: Partial<ModelGroup> = {}): ModelGroup => ({
  id: "P1:N1-N2", pier: "P1", title: "N1-N2", stories: ["N1", "N2"], found: true, reason: null, status: "complete", approval: null,
  layout: { core_bar: '3/4"', core_spacing: 15, core_length: 60, web_bar: '3/8"', web_spacing: 20 },
  layout_label: 'núcleos 3/4" @ 15 en 60 cm · alma 3/8" @ 20',
  ties: { bar: '3/8"', core_spacings_cm: [10, 12], min_spacing_cm: 10 },
  shear: [{ story: "N1", bar: '3/8"', spacing: 15, ok: true }], max_dc: 0.83, steel_kg: 1500, boundary_needed_cm: 40, hm_m: 6, delta_u_cm: 3,
  section: "C:\\out\\P1\\P1_N1-N2.json",
  polygon: [[0, 0], [0.25, 0], [0.25, 3], [0, 3]], cores: [], bars: [{ x: 0.06, y: 0.06, z0: 0, z1: 6, diameter: 0.019, area: 2.8e-4, designation: '3/4"' }],
  story_levels: [{ name: "N1", z_bottom: 0, z_top: 3 }, { name: "N2", z_bottom: 3, z_top: 6 }], z_bottom: 0, z_top: 6, ...over,
});

const model = (): BuildingModel => ({
  format: "placaia-model3d/1", model: "e.EDB", source_dir: "C:\\out",
  stories: [{ name: "N1", z_bottom: 0, z_top: 3 }, { name: "N2", z_bottom: 3, z_top: 6 }, { name: "N3", z_bottom: 6, z_top: 9 }],
  piers: [
    { pier: "P1", status: "revisar", hm_m: 9, delta_u_cm: 5, seismic_case: "SX", base_m: 0, groups: [group(), group({ id: "P1:N3", title: "N3", stories: ["N3"], status: "revisar", max_dc: 1.2 })] },
    { pier: "P2", status: "aprobado", hm_m: 6, delta_u_cm: 3, seismic_case: "SX", base_m: 3, groups: [group({ id: "P2:N2-N3", pier: "P2", title: "N2-N3", status: "aprobado", approval: { id: 1, engineer: "Ing. Perez", cip: "12345", created_at: "2026-01-01" } })] },
    { pier: "P3", status: "revisar", hm_m: null, delta_u_cm: null, seismic_case: null, base_m: 0, groups: [group({ id: "P3:N1", pier: "P3", title: "N1", stories: ["N1"], found: false, reason: "ningún armado cumple", status: "revisar", section: null, polygon: null, bars: [], layout: null, layout_label: null, ties: null, z_bottom: null, z_top: null })] },
  ],
  skipped: { C1: "no es un muro" }, warnings: ["P2: aviso de prueba"],
  bounds: { min: [0, 0, 0], max: [3, 3, 9] }, summary: { groups: 4, complete: 1, revisar: 2, aprobado: 1 },
});

const context = (): ContextModel => ({
  format: "placaia-context/1", model: "e.EDB",
  stories: [{ name: "N1", z_bottom: 0, z_top: 3 }, { name: "N2", z_bottom: 3, z_top: 6 }, { name: "N3", z_bottom: 6, z_top: 9 }, { name: "AZ", z_bottom: 9, z_top: 12 }],
  columns: [{ name: "C1", section: "C30x50", x: 5, y: 0, z0: 0, z1: 3, b: 0.3, h: 0.5, angle_deg: 0, nominal: false }],
  beams: [{ name: "B1", section: "V25x50", p1: [5, 0, 3], p2: [9, 0, 3], b: 0.25, h: 0.5, nominal: false }],
  slabs: [{ name: "F1", story: "N1", polygon: [[0, 0], [9, 0], [9, 4], [0, 4]], z: 3, thickness: 0.2, nominal: false }],
  walls: [{ name: "W9", pier: null, story: "N1", a: [9, 0], b: [9, 3], z0: 0, z1: 3, thickness: 0.2, nominal: false }],
  bounds: { min: [0, 0, 0], max: [9, 4, 12] }, warnings: ["1 columnas sin sección rectangular: se dibujan de 0,3 × 0,3 m (tamaño nominal)"],
});
const withContext = (): BuildingModel => ({ ...model(), context: context() });

const engine = (over: Partial<Model3DEngine> = {}): Model3DEngine => ({
  load: vi.fn(async () => model()),
  exportIfc: vi.fn(async (_d: string, out: string) => ({ path: out, storeys: 3, walls: 5, bars: 224 })),
  pickFolder: vi.fn(async () => "C:\\otra"),
  pickIfcPath: vi.fn(async () => "C:\\out\\edificio.ifc"),
  loadContext: vi.fn(async () => ({ path: "C:\\out\\modelo_etabs.json", counts: { columns: 1 }, warnings: [] })),
  ...over,
});

const mount = (e: Model3DEngine, over: { folder?: string | null; desktop?: boolean; onOpen?: () => void } = {}) =>
  render(<Model3DStep desktop={over.desktop ?? true} engine={e} folder={over.folder === undefined ? "C:\\out" : over.folder} onOpen={over.onOpen ?? vi.fn()} />);

describe("Model3DStep", () => {
  it("loads the folder of the last design and lists every wall group with the status counts", async () => {
    const e = engine();
    mount(e);
    await screen.findByRole("list", { name: "Placas" });
    expect(e.load).toHaveBeenCalledWith("C:\\out");
    const legend = screen.getByLabelText("Estados");
    expect((legend).textContent).toMatch(/Completo\s*1/);
    expect((legend).textContent).toMatch(/Revisar\s*2/);
    expect((legend).textContent).toMatch(/Aprobado\s*1/);
    expect(within(screen.getByRole("list", { name: "Placas" })).getAllByRole("button")).toHaveLength(4);
    expect(screen.getByText("C1: no es un muro")).toBeTruthy();
    expect(screen.getByText("P2: aviso de prueba")).toBeTruthy();
  });

  it("asks for a folder when none is known and loads the one chosen", async () => {
    const e = engine();
    mount(e, { folder: null });
    expect(screen.getByText(/Elige la carpeta de salida/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Elegir carpeta/ }));
    await screen.findByRole("list", { name: "Placas" });
    expect(e.load).toHaveBeenCalledWith("C:\\otra");
  });

  it("shows the summary of the selected group and opens its section", async () => {
    const onOpen = vi.fn();
    mount(engine(), { onOpen });
    fireEvent.click(await screen.findByRole("button", { name: /P1 N1-N2/ }));
    const summary = screen.getByRole("complementary", { name: /Resumen de P1 N1-N2/ });
    expect((summary).textContent).toContain('núcleos 3/4" @ 15 en 60 cm');
    expect((summary).textContent).toContain('3/8" @ 10 cm');
    expect((summary).textContent).toContain("SIN APROBAR");
    expect((summary).textContent).toContain("0.83");
    fireEvent.click(within(summary).getByRole("button", { name: "Abrir P1 N1-N2" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0]).toMatchObject({ section: "C:\\out\\P1\\P1_N1-N2.json", pier: { pier: "P1" }, group: { id: "P1:N1-N2" } });
  });

  it("names the engineer of an approved group", async () => {
    mount(engine());
    fireEvent.click(await screen.findByRole("button", { name: /P2 N2-N3/ }));
    const summary = screen.getByRole("complementary", { name: /Resumen de P2/ });
    expect((summary).textContent).toContain("Ing. Perez");
    expect((summary).textContent).toContain("CIP 12345");
    expect(summary.textContent).not.toContain("SIN APROBAR");
  });

  it("explains a group without armado and cannot open it", async () => {
    mount(engine());
    fireEvent.click(await screen.findByRole("button", { name: /P3 N1/ }));
    const summary = screen.getByRole("complementary", { name: /Resumen de P3/ });
    expect((summary).textContent).toContain("ningún armado cumple");
    expect((within(summary).getByRole("button", { name: /Abrir/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("moves the section cut with the story slider", async () => {
    mount(engine());
    const slider = await screen.findByLabelText("Corte por piso");
    expect(screen.getByText("Todos los pisos (hasta N3)")).toBeTruthy();
    fireEvent.change(slider, { target: { value: "0" } });
    expect(screen.getByText("Hasta N1 · z = 3.00 m")).toBeTruthy();
  });

  it("exports the IFC where the engineer chooses and says what was written", async () => {
    const e = engine();
    mount(e);
    fireEvent.click(await screen.findByRole("button", { name: "Exportar IFC (Revit)" }));
    await waitFor(() => expect(e.exportIfc).toHaveBeenCalledWith("C:\\out", "C:\\out\\edificio.ifc"));
    expect((await screen.findByRole("status")).textContent).toContain("5 muros y 224 barras");
  });

  it("does nothing when the engineer cancels the save dialog", async () => {
    const e = engine({ pickIfcPath: vi.fn(async () => null) });
    mount(e);
    fireEvent.click(await screen.findByRole("button", { name: "Exportar IFC (Revit)" }));
    await waitFor(() => expect(e.pickIfcPath).toHaveBeenCalled());
    expect(e.exportIfc).not.toHaveBeenCalled();
  });

  it("reports a folder that cannot be read", async () => {
    mount(engine({ load: vi.fn(async () => { throw new Error("placaia: no hay archivos resultado_*.json"); }) }));
    expect((await screen.findByRole("alert")).textContent).toContain("resultado_*.json");
  });

  it("needs the desktop app", () => {
    mount(engine(), { desktop: false, folder: null });
    expect(screen.getByText(/Disponible en la app de escritorio/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Elegir carpeta/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  describe("views of the whole building", () => {
    const view = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
    const counts = () => screen.getByLabelText("Elementos de ETABS").textContent ?? "";
    const open = async (e: Model3DEngine, over: Parameters<typeof mount>[1] = {}) => { mount(e, over); await screen.findByRole("list", { name: "Placas" }); };
    const withGeometry = () => engine({ load: vi.fn(async () => withContext()) });

    it("opens on the whole building when the ETABS geometry is there and draws it in grey", async () => {
      await open(withGeometry());
      expect(view("Edificio completo").getAttribute("aria-pressed")).toBe("true");
      expect(counts()).toMatch(/1 columna/);
      expect(counts()).toMatch(/1 viga/);
      expect(counts()).toMatch(/1 losa/);
      expect(counts()).toMatch(/1 muro/);
    });

    it("the plates-only view hides the context and the structure view hides the slabs", async () => {
      await open(withGeometry());
      fireEvent.click(view("Estructura"));
      expect(view("Estructura").getAttribute("aria-pressed")).toBe("true");
      expect(counts()).not.toMatch(/losa/);
      expect(counts()).toMatch(/1 columna/);
      fireEvent.click(view("Solo placas"));
      expect(screen.queryByLabelText("Elementos de ETABS")).toBeNull();
    });

    it("the slab toggle hides the slabs and only applies to the whole-building view", async () => {
      await open(withGeometry());
      const slabs = screen.getByLabelText("Mostrar losas") as HTMLInputElement;
      expect(slabs.checked).toBe(true);
      fireEvent.click(slabs);
      expect(counts()).not.toMatch(/losa/);
      fireEvent.click(view("Solo placas"));
      expect(slabs.disabled).toBe(true);
    });

    it("the rebar toggle is there in every view", async () => {
      await open(withGeometry());
      const rebar = screen.getByLabelText("Mostrar armado") as HTMLInputElement;
      expect(rebar.checked).toBe(true);
      fireEvent.click(rebar);
      expect(rebar.checked).toBe(false);
      fireEvent.click(view("Solo placas"));
      expect(rebar.disabled).toBe(false);
      expect(rebar.checked).toBe(false);
    });

    it("the section cut walks through every story of the building, not only the designed ones", async () => {
      await open(withGeometry());
      const slider = screen.getByLabelText("Corte por piso") as HTMLInputElement;
      expect(slider.max).toBe("3");
      expect(screen.getByText("Todos los pisos (hasta AZ)")).toBeTruthy();
      fireEvent.change(slider, { target: { value: "0" } });
      expect(screen.getByText("Hasta N1 · z = 3.00 m")).toBeTruthy();
      expect(counts()).toMatch(/1 losa/); // the slab sits at the top of N1: still under the cut
      fireEvent.click(view("Solo placas"));
      expect((screen.getByLabelText("Corte por piso") as HTMLInputElement).max).toBe("2");
    });

    it("picking a designed wall still gives its summary and Abrir", async () => {
      const onOpen = vi.fn();
      await open(withGeometry(), { onOpen });
      fireEvent.click(screen.getByRole("button", { name: /P1 N1-N2/ }));
      fireEvent.click(within(screen.getByRole("complementary", { name: /Resumen de P1 N1-N2/ })).getByRole("button", { name: "Abrir P1 N1-N2" }));
      expect(onOpen).toHaveBeenCalledTimes(1);
    });

    it("without the geometry only the plates view works and a button loads it from ETABS", async () => {
      const e = engine({ load: vi.fn().mockResolvedValueOnce(model()).mockResolvedValueOnce(withContext()) });
      await open(e);
      expect(view("Solo placas").getAttribute("aria-pressed")).toBe("true");
      expect(view("Edificio completo").disabled).toBe(true);
      expect(view("Estructura").disabled).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Cargar geometría de ETABS" }));
      await waitFor(() => expect(e.loadContext).toHaveBeenCalledWith("C:\\out"));
      await waitFor(() => expect(view("Edificio completo").getAttribute("aria-pressed")).toBe("true"));
      expect(e.load).toHaveBeenCalledTimes(2); // the model is read again with the geometry merged in
      expect(screen.queryByRole("button", { name: "Cargar geometría de ETABS" })).toBeNull();
    });

    it("says why the geometry could not be loaded (ETABS closed) and keeps the plates view", async () => {
      await open(engine({ loadContext: vi.fn(async () => { throw new Error("ETABS no está abierto"); }) }));
      fireEvent.click(screen.getByRole("button", { name: "Cargar geometría de ETABS" }));
      expect((await screen.findByRole("alert")).textContent).toContain("ETABS no está abierto");
      expect(view("Solo placas").getAttribute("aria-pressed")).toBe("true");
    });

    it("has no geometry button outside the desktop app", () => {
      mount(engine(), { desktop: false, folder: null });
      expect(screen.queryByRole("button", { name: "Cargar geometría de ETABS" })).toBeNull();
    });

    it("lists what ETABS could not give exactly", async () => {
      await open(withGeometry());
      expect(screen.getByText(/1 columnas sin sección rectangular/)).toBeTruthy();
    });

    it("can include the ETABS geometry in the IFC only when it is there", async () => {
      const e = withGeometry();
      await open(e);
      fireEvent.click(screen.getByLabelText("Incluir columnas, vigas y losas en el IFC"));
      fireEvent.click(screen.getByRole("button", { name: "Exportar IFC (Revit)" }));
      await waitFor(() => expect(e.exportIfc).toHaveBeenCalledWith("C:\\out", "C:\\out\\edificio.ifc", true));
      cleanup();
      await open(engine());
      expect(screen.queryByLabelText("Incluir columnas, vigas y losas en el IFC")).toBeNull();
    });

    it("starts the folder picker where the last design was written", async () => {
      const e = engine();
      await open(e);
      fireEvent.click(screen.getByRole("button", { name: /Elegir carpeta/ }));
      await waitFor(() => expect(e.pickFolder).toHaveBeenCalledWith("C:\\out"));
    });
  });
});
