import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Analysis, AutocadOutcome, EtabsDesign, EtabsStatus, Wall } from "../types";
import { buildingFixture } from "./buildingFixture";
import { avisosOf, HomeStep, layoutLine, maxDc, pierOk, type HomeEngine } from "./HomeStep";

afterEach(cleanup);

const status: EtabsStatus = {
  model: "C:\\obra\\modelo 1 aligerado.EDB", version: "22.1", analysed: true, piers: ["PX-A", "PY-C", "PU-E"], stories: ["N1", "N2"], combos: ["C1", "C2", "ENV"],
  suggested: {
    combos: [
      { name: "C1", selected: true, kind: "seismic", reason: "con sismo" },
      { name: "C2", selected: true, kind: "gravity", reason: "gravedad" },
      { name: "ENV", selected: false, kind: "envelope", reason: "envolvente" },
    ],
    seismic_cases: [{ name: "SDX", direction: "X", spectrum: null }, { name: "SDY", direction: "Y", spectrum: null }],
    piers: [], out_dir: "C:\\obra\\diseno", warnings: [],
  },
};

const analysis: Analysis = {
  sign: "as_exported",
  summary: { passes: true, combinations: 1, failures: 0, max_demand_capacity: 0.5, steel_area: 5.1, rho: 0.001 },
  strong: { nominal: [[0, -10], [10, 0], [0, 100], [-10, 0]], design: [[0, -9], [9, 0], [0, 80], [-9, 0]], p0: 100, pt: -10, phi_pn_max: 80 },
  weak: { nominal: [[0, -10], [10, 0], [0, 100], [-10, 0]], design: [[0, -9], [9, 0], [0, 80], [-9, 0]], p0: 100, pt: -10, phi_pn_max: 80 },
  checks: [{ story: "N1", combo: "C1", location: "Bottom", pu: 50, m3: 20, m2: 0, dc_strong: 0.5, dc_weak: 0.1, passes: true }],
};

const wall: Wall = { material: { fc: 350, fy: 4200 }, polygon: [[0, 0], [30, 0], [30, 300], [0, 300]], section: { rects: [{ x: 0, y: 0, w: 30, h: 300 }], bars: [] } };

const outcome: AutocadOutcome = { mode: "autocad", drawn: 6, autocad_open: true, drawing: "plano.dwg", dxf: null, warning: null, details: [], message: "6 grupos dibujados en AutoCAD (borrador)." };

function engineWith(over: Partial<HomeEngine> = {}): HomeEngine {
  return {
    status: vi.fn(async () => status),
    lastUsed: vi.fn(async () => ({ r: 8, drift_factor: 6.8 })),
    saveLastUsed: vi.fn(async () => {}),
    design: vi.fn(async () => buildingFixture),
    pickFolder: vi.fn(async () => "C:\\otra"),
    autocadDrawDraft: vi.fn(async () => outcome),
    exportIfc: vi.fn(async (_d, out) => ({ path: out, storeys: 5, walls: 7, bars: 900, columns: 10, beams: 20, slabs: 5 })),
    pickIfcPath: vi.fn(async () => "C:\\out\\edificio.ifc"),
    diagrams: vi.fn(async () => "C:\\out\\diagramas_interaccion.html"),
    openPage: vi.fn(async () => {}),
    loadWall: vi.fn(async () => ({ wall, analysis })),
    ...over,
  };
}

function mount(engine: HomeEngine, over: Partial<Parameters<typeof HomeStep>[0]> = {}) {
  const props = { desktop: true, engine, onDesigned: vi.fn(), onOpen: vi.fn(), onShow3D: vi.fn(), onZapatas: vi.fn(), onAdvanced: vi.fn(), ...over };
  render(<HomeStep {...props} />);
  return props;
}

const designButton = () => screen.getByRole("button", { name: /Diseñar edificio|Diseñando/ });
async function designed(engine = engineWith(), over: Partial<Parameters<typeof HomeStep>[0]> = {}) {
  const props = mount(engine, over);
  await waitFor(() => expect(designButton().hasAttribute("disabled")).toBe(false));
  fireEvent.click(designButton());
  await screen.findByLabelText("Placas diseñadas");
  return props;
}

describe("ETABS status pill", () => {
  it("reads ETABS on open and shows the model file name when it is analysed", async () => {
    const engine = engineWith();
    mount(engine);
    expect(await screen.findByText("ETABS: modelo 1 aligerado.EDB · analizado")).toBeTruthy();
    expect(engine.status).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status", { name: "" }).getAttribute("data-kind")).toBe("ok");
  });

  it("says ETABS is not open, and Reintentar reads it again", async () => {
    const status1 = vi.fn().mockRejectedValueOnce(new Error("ETABS no está abierto")).mockResolvedValue(status);
    mount(engineWith({ status: status1 }));
    const pill = await screen.findByText("ETABS no abierto");
    expect(pill.closest("[data-kind]")?.getAttribute("data-kind")).toBe("off");
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(await screen.findByText(/analizado/)).toBeTruthy();
    expect(status1).toHaveBeenCalledTimes(2);
  });

  it("flags a model without analysis", async () => {
    mount(engineWith({ status: vi.fn(async () => ({ ...status, analysed: false })) }));
    expect(await screen.findByText(/sin analizar/)).toBeTruthy();
  });
});

describe("design button", () => {
  it("is off with a one-line reason while ETABS is not open", async () => {
    mount(engineWith({ status: vi.fn(async () => { throw new Error("x"); }) }));
    await screen.findByText("ETABS no abierto");
    expect(designButton().hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Abre un modelo en ETABS")).toBeTruthy();
  });

  it("is off when the model was not analysed", async () => {
    mount(engineWith({ status: vi.fn(async () => ({ ...status, analysed: false })) }));
    expect(await screen.findByText("Ejecuta el análisis en ETABS")).toBeTruthy();
    expect(designButton().hasAttribute("disabled")).toBe(true);
  });

  it("asks for R and δu when nothing was remembered, and turns on once they are typed", async () => {
    mount(engineWith({ lastUsed: vi.fn(async () => null) }));
    expect(await screen.findByText("Falta R")).toBeTruthy();
    expect(designButton().hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("R"), { target: { value: "6" } });
    expect(screen.getByText("Falta el factor de δu")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Factor de δu"), { target: { value: "5.5" } });
    expect(designButton().hasAttribute("disabled")).toBe(false);
    expect(screen.queryByText(/Falta/)).toBeNull();
  });

  it("starts filled from the model: remembered R and δu as chips, suggested combos, cases and folder", async () => {
    const engine = engineWith();
    const props = mount(engine);
    await waitFor(() => expect((screen.getByLabelText("R") as HTMLInputElement).value).toBe("8"));
    expect((screen.getByLabelText("Factor de δu") as HTMLInputElement).value).toBe("6.8");
    expect((screen.getByLabelText("Criterio de diseño") as HTMLSelectElement).value).toBe("ingeniero");
    await waitFor(() => expect(designButton().hasAttribute("disabled")).toBe(false));
    fireEvent.click(designButton());
    await screen.findByLabelText("Placas diseñadas");
    expect(engine.design).toHaveBeenCalledWith({
      pier: null, r: 8, drift_factor: 6.8, combos: ["C1", "C2"], seismic: ["SDX", "SDY"], signs: [], mua_at: "base",
      criterio: "ingeniero", redundante: false, out_dir: "C:\\obra\\diseno",
    });
    expect(engine.saveLastUsed).toHaveBeenCalledWith(status.model, { r: 8, drift_factor: 6.8 });
    expect(props.onDesigned).toHaveBeenCalledWith("C:\\obra\\diseno");
  });

  it("designs with the values the engineer edits in the chips", async () => {
    const engine = engineWith();
    await waitFor(() => undefined);
    mount(engine);
    await waitFor(() => expect((screen.getByLabelText("R") as HTMLInputElement).value).toBe("8"));
    fireEvent.change(screen.getByLabelText("R"), { target: { value: "6" } });
    fireEvent.change(screen.getByLabelText("Criterio de diseño"), { target: { value: "e060" } });
    fireEvent.click(designButton());
    await screen.findByLabelText("Placas diseñadas");
    expect(engine.design).toHaveBeenCalledWith(expect.objectContaining({ r: 6, drift_factor: 6.8, criterio: "e060" }));
  });

  it("shows the seconds that pass while it designs, then the engine's error as one line", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let fail!: (e: Error) => void;
      mount(engineWith({ design: vi.fn(() => new Promise<EtabsDesign>((_, reject) => { fail = reject; })) }));
      await waitFor(() => expect(designButton().hasAttribute("disabled")).toBe(false));
      fireEvent.click(designButton());
      expect(designButton().textContent).toBe("Diseñando… 0 s");
      await vi.advanceTimersByTimeAsync(3100);
      expect(designButton().textContent).toBe("Diseñando… 3 s");
      fail(new Error("placaia: sin resultados"));
      expect((await screen.findByRole("alert")).textContent).toBe("placaia: sin resultados");
      expect(designButton().textContent).toBe("Diseñar edificio");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("results", () => {
  it("renders one card per wall with status, steel, layout line and a D/C bar", async () => {
    await designed();
    const grid = screen.getByLabelText("Placas diseñadas");
    const cards = within(grid).getAllByRole("button");
    expect(cards).toHaveLength(buildingFixture.piers.length);
    const first = within(cards[0]);
    expect(first.getByText("PX-A")).toBeTruthy();
    expect(first.getByText("✓ Cumple")).toBeTruthy();
    expect(first.getByText(layoutLine(buildingFixture.piers[0]))).toBeTruthy();
    expect(first.getByText(Math.round(buildingFixture.piers[0].steel_total_kg).toLocaleString("es-PE"))).toBeTruthy();
    expect(cards[0].querySelector(".dc-fill")).not.toBeNull();
    expect(layoutLine(buildingFixture.piers[0])).toMatch(/^núcleos .+@\d+ · alma .+@\d+/);
  });

  it("marks a wall that does not pass as Revisar", async () => {
    const failing: EtabsDesign = {
      ...buildingFixture,
      complete: false,
      piers: buildingFixture.piers.map((p, i) => i === 1 ? { ...p, complete: false, groups: p.groups.map((g) => ({ ...g, shear_ok: false, max_demand_capacity: { as_exported: 1.2 } })) } : p),
    };
    await designed(engineWith({ design: vi.fn(async () => failing) }));
    const cards = within(screen.getByLabelText("Placas diseñadas")).getAllByRole("button");
    expect(within(cards[1]).getByText("✕ Revisar")).toBeTruthy();
    expect(cards[1].getAttribute("data-state")).toBe("fail");
    expect(cards[1].querySelector(".dc-fill.over")).not.toBeNull();
    expect(screen.getByText("2/3").closest("span")?.textContent).toMatch(/placas cumplen/);
  });

  it("summarises total steel, walls OK and time in one strip", async () => {
    await designed();
    const strip = screen.getByLabelText("Resumen");
    expect(strip.textContent).toContain("kg de acero");
    expect(strip.textContent).toContain(`${buildingFixture.piers.length}/${buildingFixture.piers.length}`);
    expect(strip.textContent).toMatch(/\d+ s/);
  });

  it("folds every warning into one badge that opens a short grouped list", async () => {
    await designed();
    const n = buildingFixture.criterio!.advertencias.length;
    expect(n).toBeGreaterThan(1);
    const badge = screen.getByRole("button", { name: `${n} avisos` });
    expect(badge.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByLabelText("Avisos")).toBeNull();
    fireEvent.click(badge);
    const list = screen.getByLabelText("Avisos");
    expect(within(list).getAllByRole("listitem")).toHaveLength(n);
    expect(within(list).getByText("CRIT-01-§1.combinacion-critica")).toBeTruthy();
    fireEvent.click(badge);
    expect(screen.queryByLabelText("Avisos")).toBeNull();
  });

  it("counts a wall the engine left out as a warning, and has none without warnings", () => {
    const withSkip = { ...buildingFixture, skipped: { Col01: "no es una placa" } };
    expect(avisosOf(withSkip)).toHaveLength(buildingFixture.criterio!.advertencias.length + 1);
    expect(avisosOf({ ...buildingFixture, criterio: null })).toHaveLength(0);
  });

  it("reads the engine's numbers without recomputing them", () => {
    const pier = buildingFixture.piers[0];
    const worst = Math.max(...pier.groups.flatMap((g) => [...Object.values(g.max_demand_capacity), ...Object.values(g.biaxial_demand_capacity)]) as number[]);
    expect(maxDc(pier)).toBe(worst);
    expect(pierOk(pier)).toBe(true);
    expect(maxDc({ ...pier, groups: [] })).toBeNull();
    expect(maxDc({ ...pier, groups: [{ ...pier.groups[0], max_demand_capacity: { as_exported: null } }] })).toBe(Infinity);
  });
});

describe("side drawer", () => {
  it("opens a wall's groups with its section and diagram and leads to the review flow", async () => {
    const engine = engineWith();
    const props = await designed(engine);
    fireEvent.click(screen.getByRole("button", { name: /Placa PX-A/ }));
    const drawer = await screen.findByRole("dialog", { name: "Placa PX-A" });
    const group = buildingFixture.piers[0].groups[0];
    await waitFor(() => expect(engine.loadWall).toHaveBeenCalledWith(group.section, "as_exported"));
    expect(await within(drawer).findByRole("img", { name: /interacci/i })).toBeTruthy();
    expect(within(drawer).getAllByRole("button", { pressed: false }).length + within(drawer).getAllByRole("button", { pressed: true }).length).toBeGreaterThan(2);
    fireEvent.click(within(drawer).getByRole("button", { name: "Abrir en detalle" }));
    expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ section: group.section, pier: expect.objectContaining({ pier: "PX-A" }) }));
    fireEvent.click(within(drawer).getByRole("button", { name: "Cerrar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("loads another group of the wall when it is picked", async () => {
    const engine = engineWith();
    await designed(engine);
    fireEvent.click(screen.getByRole("button", { name: /Placa PX-A/ }));
    const drawer = await screen.findByRole("dialog");
    const [, second] = buildingFixture.piers[0].groups;
    fireEvent.click(within(within(drawer).getByLabelText("Grupos de pisos")).getAllByRole("button")[1]);
    await waitFor(() => expect(engine.loadWall).toHaveBeenLastCalledWith(second.section, "as_exported"));
  });

  it("shows a one-line error when the wall cannot be loaded", async () => {
    await designed(engineWith({ loadWall: vi.fn(async () => { throw new Error("sin archivo"); }) }));
    fireEvent.click(screen.getByRole("button", { name: /Placa PX-A/ }));
    expect((await within(await screen.findByRole("dialog")).findByRole("alert")).textContent).toBe("sin archivo");
  });
});

describe("action buttons", () => {
  it("keeps the design actions off until there is a design, but Zapatas is always there", async () => {
    const props = mount(engineWith());
    for (const name of ["Ver edificio 3D", "Dibujar en AutoCAD", "Exportar Revit (IFC)", "Diagramas"]) {
      expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
    }
    fireEvent.click(screen.getByRole("button", { name: "Zapatas" }));
    expect(props.onZapatas).toHaveBeenCalledTimes(1);
  });

  it("opens the 3D building on the folder just designed", async () => {
    const props = await designed();
    fireEvent.click(screen.getByRole("button", { name: "Ver edificio 3D" }));
    expect(props.onShow3D).toHaveBeenCalledWith("C:\\obra\\diseno");
  });

  it("draws every designed group as a draft in AutoCAD and tells the result in a toast", async () => {
    const engine = engineWith();
    await designed(engine);
    fireEvent.click(screen.getByRole("button", { name: "Dibujar en AutoCAD" }));
    expect((await screen.findByText(outcome.message)).closest("[role=status]")).not.toBeNull();
    const sections = [...new Set(buildingFixture.piers.flatMap((p) => p.groups.filter((g) => g.found && g.section).map((g) => g.section)))];
    expect(engine.autocadDrawDraft).toHaveBeenCalledWith(sections);
    expect(sections.length).toBe(6);
  });

  it("shows a failed drawing as an error toast", async () => {
    await designed(engineWith({ autocadDrawDraft: vi.fn(async () => { throw new Error("AutoCAD no responde"); }) }));
    fireEvent.click(screen.getByRole("button", { name: "Dibujar en AutoCAD" }));
    expect((await screen.findByRole("alert")).textContent).toContain("AutoCAD no responde");
  });

  it("exports the IFC with the ETABS context, asking where to save it", async () => {
    const engine = engineWith();
    await designed(engine);
    fireEvent.click(screen.getByRole("button", { name: "Exportar Revit (IFC)" }));
    expect(await screen.findByText(/IFC guardado en C:\\out\\edificio\.ifc/)).toBeTruthy();
    expect(engine.pickIfcPath).toHaveBeenCalled();
    expect(engine.exportIfc).toHaveBeenCalledWith("C:\\obra\\diseno", "C:\\out\\edificio.ifc", true);
  });

  it("falls back to the walls alone when there is no ETABS geometry next to the design", async () => {
    const exportIfc = vi.fn(async (_d: string, out: string, withContext?: boolean) => {
      if (withContext) throw new Error("sin modelo_etabs.json");
      return { path: out, storeys: 5, walls: 7, bars: 900 };
    });
    await designed(engineWith({ exportIfc }));
    fireEvent.click(screen.getByRole("button", { name: "Exportar Revit (IFC)" }));
    expect(await screen.findByText(/7 muros, 900 barras\./)).toBeTruthy();
    expect(exportIfc).toHaveBeenLastCalledWith("C:\\obra\\diseno", "C:\\out\\edificio.ifc");
  });

  it("does nothing when the engineer cancels the IFC dialog", async () => {
    const engine = engineWith({ pickIfcPath: vi.fn(async () => null) });
    await designed(engine);
    fireEvent.click(screen.getByRole("button", { name: "Exportar Revit (IFC)" }));
    await waitFor(() => expect(engine.pickIfcPath).toHaveBeenCalled());
    expect(engine.exportIfc).not.toHaveBeenCalled();
  });

  it("writes the diagrams of the design folder and opens the page", async () => {
    const engine = engineWith();
    await designed(engine);
    fireEvent.click(screen.getByRole("button", { name: "Diagramas" }));
    await waitFor(() => expect(engine.openPage).toHaveBeenCalledWith("C:\\out\\diagramas_interaccion.html"));
    expect(engine.diagrams).toHaveBeenCalledWith("C:\\obra\\diseno");
  });

  it("sends the engineer to the step-by-step flow from Avanzado", async () => {
    const props = mount(engineWith());
    fireEvent.click(screen.getByRole("button", { name: /Avanzado/ }));
    expect(props.onAdvanced).toHaveBeenCalled();
  });
});
