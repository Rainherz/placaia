import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArmadoDrawing, labels } from "./ArmadoDrawing";
import { RedesignPanel } from "./RedesignPanel";
import type { Revision, Wall, Zone } from "../types";

afterEach(cleanup);

// 30 x 300 cm wall: 4 bars 3/4" at the low end, a 1/2" web on two faces @ 15 cm, 4 bars 1" at the high end
const bars = [
  ...[5, 25].flatMap((x) => [5, 15].map((y) => ({ x, y, area: 2.84, designation: '3/4"' }))),
  ...[5, 25].flatMap((x) => [60, 75, 90, 105].map((y) => ({ x, y, area: 1.29, designation: '1/2"' }))),
  ...[5, 25].flatMap((x) => [285, 295].map((y) => ({ x, y, area: 5.1, designation: '1"' }))),
];
const zones: Zone[] = bars.map((b) => (b.y < 30 ? "low_end" : b.y > 270 ? "high_end" : "web"));
const wall: Wall = { material: { fc: 210, fy: 4200 }, polygon: [[0, 0], [30, 0], [30, 300], [0, 300]], section: { rects: [{ x: 0, y: 0, w: 30, h: 300 }], bars } };

describe("labels in the office format", () => {
  it("counts core bars and gives the web bar with its spacing in metres", () => {
    const l = labels(wall.section, zones);
    expect(l.low).toEqual(['4Ø3/4"']);
    expect(l.high).toEqual(['4Ø1"']);
    expect(l.web).toBe('1Ø1/2"@.15');
  });

  it("draws the labels, zone lengths and the title", () => {
    render(<ArmadoDrawing wall={wall} section={wall.section} zones={zones} title="Placa P1a" subtitle="(N1 @ N5 Nivel)" />);
    for (const t of ['4Ø3/4"', '4Ø1"', '1Ø1/2"@.15 (2 caras)', "Placa P1a", "(N1 @ N5 Nivel)"]) expect(screen.getByText(t)).toBeTruthy();
    expect(screen.getAllByText(/^\.\d+$|^\d\.\d\d$/).length).toBeGreaterThanOrEqual(3); // .38, 2.25, .38 style dims
  });
});

const revision = (applied = false): Revision => ({
  id: 4, created_at: "2026-11-28T18:00:00Z", engine_version: "0.1.0", pier: "P1a", sign: "as_exported", cdb_sha256: "x",
  before: { steel_area: 351.9, max_demand_capacity: 1.59, failures: 2, passes: false },
  after: { steel_area: 302.1, max_demand_capacity: 0.94, failures: 0, passes: true, zones },
  steps: [
    { action: "upsize", zone: "low_end", changes: [{ from: '3/4"', to: '1"', count: 4 }], reason: "2 combinaciones fuera…", steel_area: 426.5, max_demand_capacity: 0.88, failures: 0 },
    { action: "downsize", zone: "high_end", changes: [{ from: '1"', to: '3/4"', count: 4 }], reason: "el extremo derecho tiene margen…", steel_area: 336.1, max_demand_capacity: 0.92, failures: 0 },
  ],
  section_before: wall.section, section_after: wall.section, applied,
});

describe("RedesignPanel", () => {
  it("compares both versions and lists each step with its reason", () => {
    render(<RedesignPanel wall={wall} title="Placa P1a" subtitle="(N1 @ N5 Nivel)" proposal={revision()} busy={false} onPropose={vi.fn()} onApply={vi.fn()} onRevert={vi.fn()} />);
    expect(screen.getByText("351.9 cm²")).toBeTruthy();
    expect(screen.getByText("302.1 cm²")).toBeTruthy();
    expect(screen.getByText(/−14\.2 %/)).toBeTruthy();
    expect(screen.getByText(/Sube/)).toBeTruthy();
    expect(screen.getByText(/Baja/)).toBeTruthy();
    expect(screen.getByText(/4 Ø3\/4" → Ø1"/)).toBeTruthy();
    expect(screen.getByText("Versión actual")).toBeTruthy();
    expect(screen.getByText("Propuesta PlacaIA · rev. 4")).toBeTruthy();
  });

  it("applies the proposal, then offers to go back to the original", () => {
    const onApply = vi.fn();
    const { rerender } = render(<RedesignPanel wall={wall} title="P" subtitle="" proposal={revision()} busy={false} onPropose={vi.fn()} onApply={onApply} onRevert={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Aplicar propuesta" }));
    expect(onApply).toHaveBeenCalledWith(4);
    const onRevert = vi.fn();
    rerender(<RedesignPanel wall={wall} title="P" subtitle="" proposal={revision(true)} busy={false} onPropose={vi.fn()} onApply={onApply} onRevert={onRevert} />);
    fireEvent.click(screen.getByRole("button", { name: "Volver al armado original" }));
    expect(onRevert).toHaveBeenCalledWith(4);
  });

  it("starts with a single action when there is no proposal yet", () => {
    const onPropose = vi.fn();
    render(<RedesignPanel wall={wall} title="P" subtitle="" proposal={null} busy={false} onPropose={onPropose} onApply={vi.fn()} onRevert={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Corregir y optimizar armado" }));
    expect(onPropose).toHaveBeenCalled();
  });
});
