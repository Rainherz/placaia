import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Analysis, ApprovalRecord, ApprovalRequest, AutocadItem, Project } from "./types";

const project: Project = {
  name: "P1",
  sources: { cdb: { name: "P1.json", sha256: "0".repeat(64) }, etabs: { name: "forces.csv", sha256: "1".repeat(64) } },
  pier: "P1",
  piers: ["P1"],
  section_source: { etabs_model: "Edificio.EDB", pier: "P1", story: "N1", stories: ["N1", "N2"], axis_angle: 90, panels: 2, layout: null },
  wall: {
    material: { fc: 350, fy: 4200 },
    polygon: [[0, 0], [30, 0], [30, 300], [0, 300]],
    section: { rects: [{ x: 0, y: 0, w: 30, h: 300 }], bars: [{ x: 6, y: 6, area: 1.99, designation: '5/8"' }] },
  },
  forces: [{ story: "N1", pier: "P1", combo: "Comb1", location: "Bottom", p: -50, v2: 5, v3: 0, t: 0, m2: 0, m3: 20 }],
};

const pickFile = vi.fn<(title: string, extensions: string[]) => Promise<string | null>>();
const NO_FORCES = "La sección no trae fuerzas de pier: elige también la tabla Pier Forces exportada de ETABS.";
const withForces = { ...project, forces_in_section: true };
// a section that carries its forces opens alone; any other needs the table
let stored = false;
const openProject = vi.fn(async (_cdb: string, etabs: string | null, _pier?: string): Promise<Project> => {
  if (etabs === null) {
    if (!stored) throw NO_FORCES;
    return withForces;
  }
  return project;
});
const flat = { nominal: [[0, -10], [10, 0], [0, 100], [-10, 0]], design: [[0, -9], [9, 0], [0, 80], [-9, 0]], p0: 100, pt: -10, phi_pn_max: 80 };
const verdict: Analysis = {
  sign: "inverted",
  summary: { passes: true, combinations: 1, failures: 0, max_demand_capacity: 0.4, steel_area: 1.99, rho: 0.001 },
  strong: flat as Analysis["strong"], weak: flat as Analysis["weak"],
  checks: [{ story: "N1", combo: "Comb1", location: "Bottom", pu: 50, m3: 20, m2: 0, dc_strong: 0.4, dc_weak: 0.1, passes: true }],
};
const recorded = (r: ApprovalRequest): ApprovalRecord => ({
  id: 9, created_at: "2026-11-28T15:04:05Z", engine_version: "0.1.0", pier: "P1", sign: "inverted", passes: true,
  max_demand_capacity: 0.4, failures: 0, combinations: 1, steel_area: 1.99, engineer: r.engineer, cip: r.cip, notes: "",
  cdb: project.sources.cdb, etabs: project.sources.etabs, hm: null, delta_u: null,
});
const approve = vi.fn(async (_sign: string, r: ApprovalRequest) => recorded(r));
const autocadDraw = vi.fn(async (items: AutocadItem[]) => ({
  mode: "autocad" as const, drawn: items.length, autocad_open: true, drawing: "e.dwg", dxf: null, warning: null, details: [],
  message: "Dibujado en AutoCAD: 1 detalle.",
}));
const autocadDrawDraft = vi.fn(async (sections: string[]) => ({
  mode: "autocad" as const, draft: true, drawn: sections.length, autocad_open: true, drawing: "e.dwg", dxf: null, warning: null, details: [],
  message: "Borrador dibujado en AutoCAD: 1 detalle (sin aprobar).",
}));
vi.mock("./api", () => ({
  desktop: true,
  isDemo: () => false,
  openDemo: vi.fn(),
  openProject: (cdb: string, etabs: string | null, pier?: string) => openProject(cdb, etabs, pier),
  pickFile: (title: string, extensions: string[]) => pickFile(title, extensions),
  analyze: vi.fn(async () => verdict),
  restoreRevision: async () => null,
  exampleInputs: vi.fn(async () => null),
  shear: vi.fn(),
  boundary: vi.fn(),
  exportDxf: vi.fn(),
  alternative: vi.fn(),
  approve: (sign: string, r: ApprovalRequest) => approve(sign, r),
  autocadDraw: (items: AutocadItem[]) => autocadDraw(items),
  autocadDrawDraft: (sections: string[]) => autocadDrawDraft(sections),
  listApprovals: vi.fn(async () => []),
}));

const { default: App } = await import("./App");

beforeEach(() => { pickFile.mockReset(); openProject.mockClear(); approve.mockClear(); autocadDraw.mockClear(); autocadDrawDraft.mockClear(); stored = false; });
afterEach(cleanup);

describe("opening files in the desktop app", () => {
  it("offers .CDB and .json in the section dialog and loads a PlacaIA section with the forces table", async () => {
    pickFile.mockResolvedValueOnce(String.raw`C:\obra\P1.json`).mockResolvedValueOnce(String.raw`C:\obra\forces.csv`);
    render(<App initialView="files" />);
    fireEvent.click(screen.getByRole("button", { name: "Elegir archivo .CDB o .json" }));
    await screen.findByRole("button", { name: "P1.json" });
    expect(pickFile).toHaveBeenCalledWith("Sección CSiCOL (.CDB) o sección PlacaIA desde ETABS (.json)", expect.arrayContaining(["CDB", "cdb", "json"]));
    // a .json is tried on its own first; this one carries no forces, so the engineer is told to add the table
    expect(openProject).toHaveBeenCalledWith(String.raw`C:\obra\P1.json`, null, undefined);
    expect((await screen.findByRole("alert")).textContent).toContain("elige también la tabla");

    fireEvent.click(screen.getByRole("button", { name: "Elegir .xlsx o .csv" }));
    await waitFor(() => expect(openProject).toHaveBeenLastCalledWith(String.raw`C:\obra\P1.json`, String.raw`C:\obra\forces.csv`, undefined));
    expect(await screen.findByText(/Modelo Edificio\.EDB/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens a section .json that carries its forces from that one file", async () => {
    stored = true;
    pickFile.mockResolvedValueOnce(String.raw`C:\obra\P1.json`);
    render(<App initialView="files" />);
    fireEvent.click(screen.getByRole("button", { name: "Elegir archivo .CDB o .json" }));
    expect(await screen.findByText("Fuerzas · en el archivo de sección")).toBeTruthy();
    expect(openProject).toHaveBeenCalledTimes(1);
    expect(openProject).toHaveBeenCalledWith(String.raw`C:\obra\P1.json`, null, undefined);
    expect(pickFile).toHaveBeenCalledTimes(1); // the forces table was never asked for
    expect((screen.getByRole("button", { name: "Continuar" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("still needs the forces table for a CSiCOL .CDB", async () => {
    pickFile.mockResolvedValueOnce(String.raw`C:\obra\P1A.CDB`).mockResolvedValueOnce(String.raw`C:\obra\forces.xlsx`);
    render(<App initialView="files" />);
    fireEvent.click(screen.getByRole("button", { name: "Elegir archivo .CDB o .json" }));
    await screen.findByRole("button", { name: "P1A.CDB" });
    expect(openProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Elegir .xlsx o .csv" }));
    await waitFor(() => expect(openProject).toHaveBeenCalledWith(String.raw`C:\obra\P1A.CDB`, String.raw`C:\obra\forces.xlsx`, undefined));
  });

  it("refuses a section file of another type without calling the backend", async () => {
    pickFile.mockResolvedValueOnce(String.raw`C:\obra\notas.txt`);
    render(<App initialView="files" />);
    fireEvent.click(screen.getByRole("button", { name: "Elegir archivo .CDB o .json" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/\.CDB.*\.json/);
    expect(screen.getByRole("button", { name: "Elegir archivo .CDB o .json" })).toBeTruthy(); // nothing was kept
    expect(openProject).not.toHaveBeenCalled();
  });

  it("refuses a forces file that is not a spreadsheet or CSV", async () => {
    pickFile.mockResolvedValueOnce(String.raw`C:\obra\P1.json`);
    pickFile.mockResolvedValueOnce(String.raw`C:\obra\forces.json`);
    render(<App initialView="files" />);
    fireEvent.click(screen.getByRole("button", { name: "Elegir archivo .CDB o .json" }));
    await screen.findByRole("button", { name: "P1.json" });
    await screen.findByText(/elige también la tabla/); // the .json alone had no forces
    openProject.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Elegir .xlsx o .csv" }));
    await screen.findByText(/\.xlsx.*\.csv/);
    expect(openProject).not.toHaveBeenCalled(); // the wrong file never reaches the backend
  });
});

describe("drawing the approved design in AutoCAD", () => {
  it("sends the signed approval and the opened section file to AutoCAD right after the engineer signs", async () => {
    stored = true;
    pickFile.mockResolvedValueOnce(String.raw`C:\obra\P1.json`);
    render(<App initialView="files" />);
    fireEvent.click(screen.getByRole("button", { name: "Elegir archivo .CDB o .json" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continuar" }));
    fireEvent.click(screen.getByRole("radio", { name: /Invertido/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ver resultados" }));
    await screen.findByText("CUMPLE");
    fireEvent.click(screen.getByRole("button", { name: /Aprobación/ }));
    fireEvent.change(await screen.findByLabelText(/Ingeniero responsable/), { target: { value: "Ing. Ana Quispe" } });
    fireEvent.change(screen.getByLabelText(/^CIP/), { target: { value: "123456" } });
    fireEvent.click(screen.getByLabelText(/Revisé la convención de signo/));
    expect(autocadDraw).not.toHaveBeenCalled(); // nothing is drawn before the signature
    fireEvent.click(screen.getByRole("button", { name: "Aprobar y dibujar en AutoCAD" }));
    expect(await screen.findByText("Dibujado en AutoCAD: 1 detalle.")).toBeTruthy();
    expect(approve).toHaveBeenCalledTimes(1);
    expect(autocadDraw).toHaveBeenCalledWith([{ approval_id: 9, section: String.raw`C:\obra\P1.json` }]);
  });

  it("draws the opened section as an unsigned draft without recording any approval", async () => {
    stored = true;
    pickFile.mockResolvedValueOnce(String.raw`C:\obra\P1.json`);
    render(<App initialView="files" />);
    fireEvent.click(screen.getByRole("button", { name: "Elegir archivo .CDB o .json" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continuar" }));
    fireEvent.click(screen.getByRole("radio", { name: /Invertido/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ver resultados" }));
    await screen.findByText("CUMPLE");
    fireEvent.click(screen.getByRole("button", { name: /Aprobación/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Dibujar como borrador (sin aprobar)" }));
    expect(await screen.findByText("Borrador dibujado en AutoCAD: 1 detalle (sin aprobar).")).toBeTruthy();
    expect(autocadDrawDraft).toHaveBeenCalledWith([String.raw`C:\obra\P1.json`]);
    expect(approve).not.toHaveBeenCalled();
    expect(autocadDraw).not.toHaveBeenCalled();
  });
});
