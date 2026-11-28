import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalStep } from "./ApprovalStep";
import type { ApprovalRecord, AutocadOutcome, Project, Summary } from "../types";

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

  // ---- sending the signed approval to AutoCAD ----

  const drawn = (over: Partial<AutocadOutcome> = {}): AutocadOutcome => ({
    mode: "autocad", drawn: 1, autocad_open: true, drawing: "C:\planos\e.dwg", dxf: null, warning: null, details: [],
    message: "Dibujado en AutoCAD: 1 detalle.", ...over,
  });

  const sign = (name = "Ing. Ana Quispe", cip = "123456") => {
    fireEvent.change(screen.getByLabelText(/Ingeniero responsable/), { target: { value: name } });
    fireEvent.click(screen.getByLabelText(/Revisé la convención de signo/));
    if (cip) fireEvent.change(screen.getByLabelText(/^CIP/), { target: { value: cip } });
  };
  const submit = () => screen.getByRole("button", { name: /^Aprobar y/ }) as HTMLButtonElement;

  it("draws in AutoCAD right after the engineer signs, with the recorded approval", async () => {
    const calls: string[] = [];
    const onApprove = vi.fn(async () => { calls.push("approve"); return record; });
    const onDraw = vi.fn(async () => { calls.push("draw"); return drawn(); });
    render(<ApprovalStep {...base} summary={summary(true)} onApprove={onApprove} onDraw={onDraw} />);
    expect(submit().textContent).toBe("Aprobar y dibujar en AutoCAD");
    sign();
    fireEvent.click(submit());
    expect(await screen.findByText("Dibujado en AutoCAD: 1 detalle.")).toBeTruthy();
    expect(calls).toEqual(["approve", "draw"]);
    expect(onDraw).toHaveBeenCalledWith(record);
  });

  it("offers a draft of the loaded section that needs no name, CIP or approval", async () => {
    const onApprove = vi.fn(async () => record);
    const onDrawDraft = vi.fn(async () => drawn({ draft: true, message: "Borrador dibujado en AutoCAD: 1 detalle (sin aprobar)." }));
    render(<ApprovalStep {...base} summary={summary(true)} onApprove={onApprove} onDraw={vi.fn()} onDrawDraft={onDrawDraft} />);
    expect(screen.getByText(/Borrador sin aprobar: no válido para construcción/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dibujar como borrador (sin aprobar)" }));
    expect(await screen.findByText("Borrador dibujado en AutoCAD: 1 detalle (sin aprobar).")).toBeTruthy();
    expect(onDrawDraft).toHaveBeenCalledTimes(1);
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("has no draft link without a section file to draw", () => {
    render(<ApprovalStep {...base} summary={summary(true)} onApprove={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /borrador/ })).toBeNull();
  });

  it("shows progress while AutoCAD draws", async () => {
    let finish: (o: AutocadOutcome) => void = () => {};
    const onDraw = vi.fn(() => new Promise<AutocadOutcome>((r) => { finish = r; }));
    render(<ApprovalStep {...base} summary={summary(true)} onApprove={vi.fn(async () => record)} onDraw={onDraw} />);
    sign();
    fireEvent.click(submit());
    expect((await screen.findByRole("status")).textContent).toMatch(/Dibujando el detalle en AutoCAD/);
    finish(drawn());
    expect(await screen.findByText("Dibujado en AutoCAD: 1 detalle.")).toBeTruthy();
  });

  it("reports the DXF fallback when AutoCAD is not open", async () => {
    const msg = "AutoCAD no está abierto: se generó DXF en C:\o\detalles_7.dxf (1 detalle).";
    const onDraw = vi.fn(async () => drawn({ mode: "dxf", autocad_open: false, drawing: null, dxf: "C:\o\detalles_7.dxf", message: msg }));
    render(<ApprovalStep {...base} summary={summary(true)} onApprove={vi.fn(async () => record)} onDraw={onDraw} />);
    sign();
    fireEvent.click(submit());
    expect(await screen.findByText(msg)).toBeTruthy();
  });

  it("will not sign-and-draw without the CIP, since the drawing needs it", () => {
    const onDraw = vi.fn(async () => drawn());
    render(<ApprovalStep {...base} summary={summary(true)} onApprove={vi.fn(async () => record)} onDraw={onDraw} />);
    sign("Ing. Ana Quispe", "");
    expect(screen.getByLabelText(/^CIP$/)).toBeTruthy();
    expect(submit().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/^CIP/), { target: { value: "   " } });
    expect(submit().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/^CIP/), { target: { value: "123456" } });
    expect(submit().disabled).toBe(false);
  });

  it("can approve without drawing, and then the CIP is optional again", async () => {
    const onApprove = vi.fn(async () => record);
    const onDraw = vi.fn(async () => drawn());
    render(<ApprovalStep {...base} summary={summary(true)} onApprove={onApprove} onDraw={onDraw} />);
    fireEvent.click(screen.getByLabelText(/Dibujar el detalle en AutoCAD al aprobar/));
    sign("Ing. Ana Quispe", "");
    expect(submit().textContent).toBe("Aprobar y registrar");
    fireEvent.click(submit());
    await waitFor(() => expect(onApprove).toHaveBeenCalled());
    expect(onDraw).not.toHaveBeenCalled();
  });

  it("never draws when the approval was not recorded", async () => {
    const onApprove = vi.fn(async () => { throw new Error("No se puede aprobar: 2 de 90 combinaciones quedan fuera del diagrama."); });
    const onDraw = vi.fn(async () => drawn());
    render(<ApprovalStep {...base} summary={summary(true)} onApprove={onApprove} onDraw={onDraw} />);
    sign();
    fireEvent.click(submit());
    expect((await screen.findByRole("alert")).textContent).toMatch(/No se puede aprobar/);
    expect(onDraw).not.toHaveBeenCalled();
  });

  it("keeps the approval and offers a retry when drawing fails", async () => {
    const onDraw = vi.fn()
      .mockRejectedValueOnce(new Error("AutoCAD: aprobación no válida. la sección cambió"))
      .mockResolvedValueOnce(drawn());
    render(<ApprovalStep {...base} summary={summary(true)} approved={record} onApprove={vi.fn()} onDraw={onDraw} />);
    fireEvent.click(screen.getByRole("button", { name: "Dibujar en AutoCAD" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/aprobación no válida/);
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(await screen.findByText("Dibujado en AutoCAD: 1 detalle.")).toBeTruthy();
    expect(onDraw).toHaveBeenCalledTimes(2);
    expect(onDraw).toHaveBeenLastCalledWith(record);
  });

  it("does not offer to draw an approval that has no CIP", () => {
    const onDraw = vi.fn(async () => drawn());
    render(<ApprovalStep {...base} summary={summary(true)} approved={{ ...record, cip: null }} onApprove={vi.fn()} onDraw={onDraw} />);
    expect((screen.getByRole("button", { name: "Dibujar en AutoCAD" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
