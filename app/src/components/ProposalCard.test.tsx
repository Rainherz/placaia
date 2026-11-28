import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProposalCard } from "./ProposalCard";
import type { Revision, Zone } from "../types";

afterEach(cleanup);
const NO_SIZES = { min: null, max: null };

const zones: Zone[] = ["low_end", "web", "high_end"];
const revision = (over: Partial<Revision> = {}): Revision => ({
  id: 4, created_at: "2026-11-28T18:00:00Z", engine_version: "0.1.0", pier: "P1a", sign: "as_exported", cdb_sha256: "x",
  before: { steel_area: 351.9, max_demand_capacity: 1.59, failures: 2, passes: false },
  after: { steel_area: 302.1, max_demand_capacity: 0.94, failures: 0, passes: true, zones },
  steps: { locked: [], steps: [
    { action: "upsize", zone: "low_end", changes: [{ from: '3/4"', to: '1"', count: 33 }], reason: "2 combinaciones fuera…", steel_area: 426.5, max_demand_capacity: 0.88, failures: 0 },
    { action: "downsize", zone: "high_end", changes: [{ from: '1"', to: '5/8"', count: 40 }], reason: "tiene margen…", steel_area: 302.1, max_demand_capacity: 0.94, failures: 0 },
  ] },
  section_before: { rects: [], bars: [] }, section_after: { rects: [], bars: [] }, applied: false, ...over,
});

const handlers = () => ({ onPropose: vi.fn(), onAccept: vi.fn(), onReject: vi.fn(), onRevert: vi.fn(), onToggleLock: vi.fn(), onCoreLength: vi.fn(), onSizes: vi.fn() });

describe("ProposalCard (engine proposal inside the assistant)", () => {
  it("offers a proposal without needing the AI key", () => {
    const h = handlers();
    render(<ProposalCard proposal={null} locked={[]} coreLength={null} sizes={NO_SIZES} busy={false} failing {...h} />);
    expect(screen.getByText(/no cumple/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Proponer armado" }));
    expect(h.onPropose).toHaveBeenCalled();
  });

  it("summarises the proposal and lets the engineer accept or reject it", () => {
    const h = handlers();
    const { container } = render(<ProposalCard proposal={revision()} locked={[]} coreLength={null} sizes={NO_SIZES} busy={false} failing {...h} />);
    const metrics = container.querySelector(".proposal-metrics")!.textContent!;
    expect(metrics).toMatch(/351\.9 → 302\.1 cm²/);
    expect(metrics).toMatch(/−14\.2 %/);
    expect(metrics).toMatch(/1\.59 → 0\.94/);
    expect(screen.getByText(/33 Ø3\/4" → Ø1"/)).toBeTruthy();
    expect(screen.getByText(/vista principal muestra la propuesta/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Aceptar" }));
    expect(h.onAccept).toHaveBeenCalledWith(4);
    fireEvent.click(screen.getByRole("button", { name: "Rechazar" }));
    expect(h.onReject).toHaveBeenCalled();
  });

  it("suggests a change by keeping zones as they are, then asks again", () => {
    const h = handlers();
    render(<ProposalCard proposal={revision()} locked={["high_end"]} coreLength={null} sizes={NO_SIZES} busy={false} failing {...h} />);
    fireEvent.click(screen.getByRole("button", { name: "Sugerir cambio" }));
    const keepRight = screen.getByRole("button", { name: /extremo derecho/ });
    expect(keepRight.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /alma/ }));
    expect(h.onToggleLock).toHaveBeenCalledWith("web");
    fireEvent.click(screen.getByRole("button", { name: "Volver a proponer" }));
    expect(h.onPropose).toHaveBeenCalled();
    expect(screen.getByText(/escríbelo al asistente/i)).toBeTruthy();
  });

  it("once accepted, it says so and offers to undo", () => {
    const h = handlers();
    render(<ProposalCard proposal={revision({ applied: true })} locked={[]} coreLength={null} sizes={NO_SIZES} busy={false} failing={false} {...h} />);
    expect(screen.getByText(/Aceptada · rev\. 4/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Deshacer/ }));
    expect(h.onRevert).toHaveBeenCalledWith(4);
  });

  it("cannot accept a proposal that still fails", () => {
    const bad = revision({ after: { steel_area: 400, max_demand_capacity: 1.2, failures: 1, passes: false, zones } });
    render(<ProposalCard proposal={bad} locked={[]} coreLength={null} sizes={NO_SIZES} busy={false} failing {...handlers()} />);
    expect((screen.getByRole("button", { name: "Aceptar" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("asks for equal core lengths and shows the length change in the steps", () => {
    const h = handlers();
    const reshaped = revision({
      steps: { locked: [], core_length_low: 150, core_length_high: 150, steps: [
        { action: "reshape", zone: "low_end", changes: [{ from: '1/2"', to: '3/4"', count: 4 }], reason: "longitud del núcleo del extremo izquierdo: 115 → 150 cm", steel_area: 358, max_demand_capacity: 1.5, failures: 2 },
      ] },
    });
    render(<ProposalCard proposal={reshaped} locked={[]} coreLength={150} sizes={NO_SIZES} busy={false} failing {...h} />);
    expect(screen.getByText(/↔ extremo izquierdo/)).toBeTruthy();
    expect(screen.getByText(/Núcleos de 150 cm/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sugerir cambio" }));
    const input = screen.getByLabelText(/Igualar ambos núcleos/) as HTMLInputElement;
    expect(input.value).toBe("150");
    fireEvent.change(input, { target: { value: "120" } });
    expect(h.onCoreLength).toHaveBeenLastCalledWith(120);
    fireEvent.change(input, { target: { value: "" } });
    expect(h.onCoreLength).toHaveBeenLastCalledWith(null);
  });

  it("asks for a minimum core bar and a maximum bar, and shows them", () => {
    const h = handlers();
    const limited = revision({ steps: { locked: [], core_min_size: '3/4"', max_size: '1"', steps: [] } });
    render(<ProposalCard proposal={limited} locked={[]} coreLength={null} sizes={{ min: '3/4"', max: null }} busy={false} failing {...h} />);
    expect(screen.getByText(/Núcleos con Ø3\/4" como mínimo · Ø1" como máximo/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sugerir cambio" }));
    fireEvent.change(screen.getByLabelText(/Diámetro mínimo en núcleos/), { target: { value: '1"' } });
    expect(h.onSizes).toHaveBeenLastCalledWith({ min: '1"', max: null });
    fireEvent.change(screen.getByLabelText(/Diámetro máximo/), { target: { value: '3/4"' } });
    expect(h.onSizes).toHaveBeenLastCalledWith({ min: '3/4"', max: '3/4"' });
  });
});
