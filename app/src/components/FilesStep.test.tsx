import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FilesStep } from "./FilesStep";
import type { Project } from "../types";

afterEach(cleanup);

const project = (over: Partial<Project> = {}): Project => ({
  name: "P1",
  sources: { cdb: { name: "P1.json", sha256: "0".repeat(64) }, etabs: { name: "forces.csv", sha256: "1".repeat(64) } },
  pier: "P1",
  piers: ["P1"],
  wall: {
    material: { fc: 350, fy: 4200 },
    polygon: [[0, 0], [30, 0], [30, 300], [0, 300]],
    section: { rects: [{ x: 0, y: 0, w: 30, h: 300 }], bars: [{ x: 6, y: 6, area: 1.99, designation: '5/8"' }] },
  },
  forces: [
    { story: "N1", pier: "P1", combo: "Comb1", location: "Bottom", p: -50, v2: 5, v3: 0, t: 0, m2: 0, m3: 20 },
    { story: "N2", pier: "P1", combo: "Comb1", location: "Bottom", p: -40, v2: 4, v3: 0, t: 0, m2: 0, m3: 15 },
  ],
  ...over,
});

const props = { desktop: true, files: { cdb: null, etabs: null }, onPick: vi.fn(), onExample: vi.fn(), onPier: vi.fn(), onContinue: vi.fn() };

describe("FilesStep", () => {
  it("tells the engineer both kinds of section are accepted", () => {
    render(<FilesStep {...props} project={null} />);
    expect(screen.getByText(".CDB", { selector: "b" })).toBeTruthy();
    expect(screen.getByText(".json", { selector: "b" })).toBeTruthy();
    expect(screen.getByText(/sección PlacaIA generado desde ETABS/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Elegir archivo .CDB o .json" })).toBeTruthy();
  });

  it("shows the chosen section file by name and asks for the section on click", () => {
    const onPick = vi.fn();
    render(<FilesStep {...props} onPick={onPick} files={{ cdb: String.raw`C:\obra\P1.json`, etabs: null }} project={null} />);
    fireEvent.click(screen.getByRole("button", { name: "P1.json" }));
    expect(onPick).toHaveBeenCalledWith("cdb");
  });

  it("shows the ETABS model and story group of a PlacaIA section", () => {
    const section_source = { etabs_model: "Edificio.EDB", pier: "P1", story: "N1", stories: ["N1", "N2"], axis_angle: 90, panels: 2, layout: null };
    render(<FilesStep {...props} project={project({ section_source })} />);
    expect(screen.getByText(/Modelo Edificio\.EDB/)).toBeTruthy();
    expect(screen.getByText(/pisos de la sección N1, N2/)).toBeTruthy();
  });

  it("shows nothing about a model for CSiCOL sections", () => {
    render(<FilesStep {...props} project={project()} />);
    expect(screen.queryByText(/Modelo /)).toBeNull();
  });

  it("says the forces come from the section file and keeps the table optional", () => {
    const onPick = vi.fn();
    render(<FilesStep {...props} onPick={onPick} files={{ cdb: String.raw`C:\obra\P1.json`, etabs: null }} project={project({ forces_in_section: true })} />);
    expect(screen.getByText("Fuerzas · en el archivo de sección")).toBeTruthy();
    expect(screen.getByText(/2 combinaciones/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Elegir .xlsx o .csv" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Usar otra tabla .xlsx o .csv (opcional)" }));
    expect(onPick).toHaveBeenCalledWith("etabs");
    expect((screen.getByRole("button", { name: "Continuar" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("explains that a .json with forces needs no table, and keeps asking for it otherwise", () => {
    render(<FilesStep {...props} project={null} />);
    expect(screen.getByText(/ya trae las fuerzas/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Elegir .xlsx o .csv" })).toBeTruthy();
    expect(screen.getByText("Fuerzas · ETABS Pier Forces")).toBeTruthy();
  });
});
