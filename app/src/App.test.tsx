import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Analysis, BiaxialReport, Project, Sign, SignRequest } from "./types";

const project: Project = {
  name: "P1a",
  sources: { cdb: { name: "P1A.CDB", sha256: "0".repeat(64) }, etabs: { name: "f.xlsx", sha256: "1".repeat(64) } },
  pier: "P1a",
  piers: ["P1a"],
  wall: {
    material: { fc: 350, fy: 4200 },
    polygon: [[0, 0], [30, 0], [30, 300], [0, 300]],
    section: { rects: [{ x: 0, y: 0, w: 30, h: 300 }], bars: [{ x: 5, y: 5, area: 5.1, designation: '1"' }] },
  },
  forces: [
    { story: "N1", pier: "P1a", combo: "Comb1", location: "Bottom", p: -500, v2: 1, v3: 1, t: 0, m2: 1, m3: 10 },
    { story: "N2", pier: "P1a", combo: "Comb1", location: "Top", p: -400, v2: 1, v3: 1, t: 0, m2: 1, m3: 10 },
  ],
};

const analysis = (sign: Sign): Analysis => ({
  sign,
  summary: { passes: sign === "inverted", combinations: 2, failures: sign === "inverted" ? 0 : 1, max_demand_capacity: 1.2, steel_area: 5.1, rho: 0.001 },
  strong: { nominal: [[0, -10], [10, 0], [0, 100], [-10, 0]], design: [[0, -9], [9, 0], [0, 80], [-9, 0]], p0: 100, pt: -10, phi_pn_max: 80 },
  weak: { nominal: [[0, -10], [10, 0], [0, 100], [-10, 0]], design: [[0, -9], [9, 0], [0, 80], [-9, 0]], p0: 100, pt: -10, phi_pn_max: 80 },
  checks: [{ story: "N1", combo: "Comb1", location: "Bottom", pu: 500, m3: 10, m2: 1, dc_strong: 1.2, dc_weak: 0.1, passes: sign === "inverted" }],
});

const biaxialRow = { story: "N1", combo: "Comb1", location: "Bottom", pu: 500, mu2: 1, mu3: 10, capacity: 100, demand_capacity: 0.1, inside: true };
const biaxialReport: BiaxialReport = {
  angles: 72,
  signs: [
    { sign: "as_exported", passes: true, combinations: 2, failures: 0, max_demand_capacity: 0.1, governing: [biaxialRow] },
    { sign: "inverted", passes: false, combinations: 2, failures: 1, max_demand_capacity: 1.3, governing: [{ ...biaxialRow, demand_capacity: 1.3, inside: false }] },
  ],
  articles: [{ code: "E060_2009.10.2", description: "Compatibilidad de deformaciones", verified: false, reference: "E.060-2009, art. 10.2 (por contrastar con el texto oficial)" }],
};
const checkBiaxial = vi.fn(async (_sign: SignRequest) => biaxialReport);
const analyze = vi.fn(async (sign: Sign) => analysis(sign));
vi.mock("./api", () => ({
  desktop: false,
  openDemo: vi.fn(async () => project),
  openProject: vi.fn(),
  pickFile: vi.fn(),
  analyze: (sign: Sign) => analyze(sign),
  restoreRevision: async () => null,
  checkBiaxial: (sign: SignRequest) => checkBiaxial(sign),
  exampleInputs: vi.fn(async () => null),
  shear: vi.fn(),
  boundary: vi.fn(),
  exportDxf: vi.fn(),
  alternative: vi.fn(),
  approve: vi.fn(),
  listApprovals: vi.fn(async () => []),
}));

const { default: App } = await import("./App");

beforeEach(() => { analyze.mockClear(); checkBiaxial.mockClear(); });
afterEach(cleanup);

const step = (name: RegExp) => screen.getByRole("button", { name });

describe("biaxial tab", () => {
  it("evaluates both sign conventions side by side once the sign is chosen, and lists the unverified articles", async () => {
    render(<App initialView="files" />);
    fireEvent.click(screen.getByRole("button", { name: /Usar archivos de ejemplo/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Continuar" }));
    fireEvent.click(screen.getByRole("radio", { name: /Invertido/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ver resultados" }));
    await screen.findByText("CUMPLE");
    expect(checkBiaxial).not.toHaveBeenCalled(); // only when the tab is opened

    fireEvent.click(screen.getByRole("tab", { name: "Biaxial" }));
    expect(screen.getByRole("tabpanel", { name: "Biaxial" })).toBeTruthy();
    expect(await screen.findByRole("region", { name: /Biaxial, signo Como ETABS/ })).toBeTruthy();
    expect(screen.getByRole("region", { name: /Biaxial, signo Invertido/ })).toBeTruthy();
    expect(checkBiaxial).toHaveBeenCalledWith("both");
    expect(screen.getByRole("heading", { name: "Artículos aplicados (sin verificar)" })).toBeTruthy();
  });
});

describe("guided flow", () => {
  it("starts at step 1 with nothing loaded and the later steps locked", () => {
    render(<App initialView="files" />);
    expect(step(/Archivos/).getAttribute("aria-current")).toBe("step");
    expect((step(/Signo de M/) as HTMLButtonElement).disabled).toBe(true);
    expect((step(/Resultados/) as HTMLButtonElement).disabled).toBe(true);
    expect((step(/Aprobación/) as HTMLButtonElement).disabled).toBe(true);
  });

  it("unlocks the approval step once there is a verdict", async () => {
    render(<App initialView="files" />);
    fireEvent.click(screen.getByRole("button", { name: /Usar archivos de ejemplo/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Continuar" }));
    fireEvent.click(screen.getByRole("radio", { name: /Invertido/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ver resultados" }));
    await waitFor(() => expect((step(/Aprobación/) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(step(/Aprobación/));
    expect(screen.getByRole("heading", { name: /Aprueba el diseño de la placa P1a/ })).toBeTruthy();
  });

  it("loads the example, summarises what was read, then asks for the sign with no default", async () => {
    render(<App initialView="files" />);
    fireEvent.click(screen.getByRole("button", { name: /Usar archivos de ejemplo/ }));
    expect(await screen.findByText(/2 combinaciones/)).toBeTruthy();
    expect(screen.getByText(/1 barra/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
    const go = screen.getByRole("button", { name: "Ver resultados" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    expect(screen.getAllByRole("radio").every((r) => !(r as HTMLInputElement).checked)).toBe(true);
    expect(analyze).not.toHaveBeenCalled(); // no verdict is computed before the sign is chosen
  });

  it("shows the verdict for the chosen sign and lets the engineer go back to change it", async () => {
    render(<App initialView="files" />);
    fireEvent.click(screen.getByRole("button", { name: /Usar archivos de ejemplo/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Continuar" }));
    fireEvent.click(screen.getByRole("radio", { name: /Invertido/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ver resultados" }));

    await waitFor(() => expect(screen.getByText("CUMPLE")).toBeTruthy());
    expect(analyze).toHaveBeenCalledWith("inverted");
    expect(step(/Resultados/).getAttribute("aria-current")).toBe("step");

    fireEvent.click(screen.getByRole("tab", { name: "Corte" }));
    expect(screen.getByRole("tabpanel", { name: "Corte" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Calcular corte" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Elementos de borde" }));
    expect(screen.getByRole("button", { name: "Verificar bordes" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /Asistente/ })).toBeNull(); // the assistant is a side panel, not a tab
    const toggle = screen.getByRole("button", { name: /Asistente IA/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText(/Clave de API/)).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByLabelText(/Clave de API/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Cambiar signo/ }));
    expect(step(/Signo de M/).getAttribute("aria-current")).toBe("step");
    expect((screen.getByRole("radio", { name: /Invertido/ }) as HTMLInputElement).checked).toBe(true);
  });
});

describe("Zapatas tab", () => {
  it("is a separate program outside the numbered steps, reachable from the start, and leaves the flow untouched", async () => {
    render(<App initialView="files" />);
    const steps = screen.getByRole("navigation", { name: "Pasos" });
    expect(steps.textContent).not.toContain("Zapatas");
    expect(screen.getByRole("navigation", { name: "Programas externos" }).textContent).toContain("Zapatas");

    fireEvent.click(screen.getByRole("button", { name: /Zapatas/ }));
    expect(await screen.findByText(/Disponible en la app de escritorio/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Zapatas/ }).getAttribute("aria-current")).toBe("step");
    expect(steps.querySelector("[aria-current]")).toBeNull(); // no numbered step is current meanwhile

    fireEvent.click(step(/Archivos/));
    expect(screen.getByRole("button", { name: /Usar archivos de ejemplo/ })).toBeTruthy();
  });
});
