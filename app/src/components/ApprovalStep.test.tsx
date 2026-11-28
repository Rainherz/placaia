import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalStep } from "./ApprovalStep";
import type { ApprovalRecord, Project, Summary } from "../types";

afterEach(cleanup);

const project = {
  name: "P1a",
  sources: { cdb: { name: "P1A.CDB", sha256: "a1b2c3d4".padEnd(64, "0") }, etabs: { name: "fuerzas.xlsx", sha256: "e5f6a7b8".padEnd(64, "0") } },
} as unknown as Project;
const summary = (passes: boolean): Summary => ({
  passes, combinations: 90, failures: passes ? 0 : 2, max_demand_capacity: passes ? 0.81 : 1.59, steel_area: 351.9, rho: 0.0174,
});
const record: ApprovalRecord = {
  id: 7, created_at: "2026-11-28T15:04:05Z", engine_version: "0.1.0", pier: "P1a", sign: "inverted",
  passes: true, max_demand_capacity: 0.81, failures: 0, combinations: 90, steel_area: 351.9,
  engineer: "Ing. Ana Quispe", cip: "123456", notes: "", cdb: project.sources.cdb, etabs: project.sources.etabs, hm: 37.25, delta_u: null,
};

const base = { project, sign: "inverted" as const, modelData: { hm: 37.25 }, history: [] as ApprovalRecord[], approved: null, locked: false };

describe("ApprovalStep", () => {
  it("blocks approval when the engine says the wall fails", () => {
    render(<ApprovalStep {...base} sign="as_exported" summary={summary(false)} onApprove={vi.fn()} />);
    expect(screen.getByText(/No se puede aprobar: 2 de 90/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Aprobar y registrar" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("needs the engineer's name and the sign confirmation, then records the approval", async () => {
    const onApprove = vi.fn(async () => record);
    render(<ApprovalStep {...base} summary={summary(true)} onApprove={onApprove} />);
    const go = screen.getByRole("button", { name: "Aprobar y registrar" }) as HTMLButtonElement;
    expect(screen.getByText(/a1b2c3d4/)).toBeTruthy(); // file fingerprint shown before approving
    fireEvent.change(screen.getByLabelText(/Ingeniero responsable/), { target: { value: "Ing. Ana Quispe" } });
    expect(go.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/Revisé la convención de signo/));
    fireEvent.change(screen.getByLabelText(/CIP/), { target: { value: "123456" } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(onApprove).toHaveBeenCalled());
    expect(onApprove).toHaveBeenCalledWith({
      engineer: "Ing. Ana Quispe", cip: "123456", notes: "", sign_confirmed: true, hm: 37.25, delta_u: null,
    });
  });

  it("shows the recorded approval and the history", () => {
    render(<ApprovalStep {...base} summary={summary(true)} approved={record} history={[record]} onApprove={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toMatch(/Registro N° 7/);
    expect(screen.getAllByText(/Ing\. Ana Quispe · CIP 123456/).length).toBeGreaterThan(0);
  });

  it("explains that approvals are recorded in the desktop app", () => {
    render(<ApprovalStep {...base} locked summary={summary(true)} onApprove={vi.fn()} />);
    expect(screen.getByText(/app de escritorio/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Aprobar y registrar" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("names the ETABS model and story group when the section comes from ETABS", () => {
    const section_source = { etabs_model: "Edificio.EDB", pier: "P1", story: "N1", stories: ["N1", "N2"], axis_angle: 90, panels: 2, layout: null };
    render(<ApprovalStep {...base} project={{ ...project, section_source } as Project} summary={summary(true)} onApprove={vi.fn()} />);
    expect(screen.getByText(/Edificio\.EDB · pisos N1, N2/)).toBeTruthy();
  });

  it("has no origin line for CSiCOL sections", () => {
    render(<ApprovalStep {...base} summary={summary(true)} onApprove={vi.fn()} />);
    expect(screen.queryByText(/Modelo ETABS/)).toBeNull();
  });
});
