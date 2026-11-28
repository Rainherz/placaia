import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LivePanel } from "./LivePanel";
import { formatTime, initialLive, reduceLive } from "../live";
import type { LiveEvent, LiveState } from "../live";

afterEach(cleanup);

const T = "2026-11-28T10:00:20+00:00";
const designed = (pier: string, over: Partial<Extract<LiveEvent, { event: "pier_designed" }>> = {}): LiveEvent => ({
  event: "pier_designed", ts: T, pier, rev: 2, found: true, complete: true, kg: 812.5, shear_ok: true, hm_m: 24.3, delta_u_cm: 5.1, seismic_case: "SX",
  groups: [{ stories: ["N1", "N2"], found: true, title: "N1-N2", dc: 0.714, dc_biaxial: 1.05, shear_ok: true, kg: 812.5, section: "C:/out/P1/P1_N1-N2.json" }],
  ...over,
});
const run = (events: LiveEvent[], from: LiveState = initialLive) => events.reduce(reduceLive, from);

describe("LivePanel", () => {
  it("shows the status light with its label and the last update", () => {
    render(<LivePanel state={run([{ event: "model_opened", ts: T, model: "edificio.EDB", analysed: true, piers: 1 }])} />);
    const light = screen.getByRole("status");
    expect(light.textContent).toContain("ETABS conectado");
    expect(light.getAttribute("data-status")).toBe("connected");
    expect(document.querySelector(".live-model")?.textContent).toBe("edificio.EDB");
    expect(screen.getByText(/Última actualización: -/)).toBeTruthy();
  });

  it("goes from analysing to up to date as the piers are designed", () => {
    const analysing = run([{ event: "analysis_detected", ts: T, fingerprint: "x", piers: 2, changed: 2 }]);
    const { rerender } = render(<LivePanel state={analysing} />);
    expect(screen.getByRole("status").textContent).toContain("Analizando");
    expect(screen.getByText(/2 placas por diseñar/, { selector: ".live-pending" })).toBeTruthy();
    rerender(<LivePanel state={run([designed("P1"), designed("P2")], analysing)} />);
    expect(screen.getByRole("status").textContent).toContain("Al día");
    expect(screen.getByText(`Última actualización: ${formatTime(T)}`)).toBeTruthy();
  });

  it("lists one row per group with the engine's figures and updates a pier in place", () => {
    const { rerender } = render(<LivePanel state={run([designed("P1")])} />);
    const table = screen.getByRole("table");
    let row = within(table).getByText("P1").closest("tr") as HTMLElement;
    expect(row.textContent).toContain("N1-N2");
    expect(row.textContent).toContain("0.71");
    expect(row.textContent).toContain("1.05");
    expect(row.textContent).toContain("812.5");
    expect(row.textContent).toContain("rev. 2");
    expect(row.querySelector(".bad")).not.toBeNull(); // biaxial D/C above 1 is flagged
    rerender(<LivePanel state={run([designed("P1", { rev: 3, kg: 700, groups: [{ stories: ["N1", "N2"], found: true, title: "N1-N2", dc: 0.5, dc_biaxial: 0.6, shear_ok: true, kg: 700 }] })], run([designed("P1")]))} />);
    expect(within(screen.getByRole("table")).getAllByText("P1")).toHaveLength(1); // same row, not a second one
    row = within(screen.getByRole("table")).getByText("P1").closest("tr") as HTMLElement;
    expect(row.textContent).toContain("rev. 3");
    expect(row.textContent).toContain("700.0");
  });

  it("marks the piers that did not change since the last analysis", () => {
    const s = run([{ event: "pier_unchanged", ts: T, pier: "P2", rev: 1, found: true, complete: true, kg: 300, shear_ok: true,
      groups: [{ stories: ["N1"], found: true, title: "N1", dc: 0.4, dc_biaxial: 0.4, shear_ok: true, kg: 300 }] }]);
    render(<LivePanel state={s} />);
    expect(screen.getByText("P2").closest("tr")?.textContent).toContain("sin cambios");
  });

  it("shows failed and skipped piers with the reason instead of a layout", () => {
    const s = run([
      { event: "error", ts: T, kind: "design", pier: "P3", message: "sección no ortogonal" },
      { event: "error", ts: T, kind: "skipped", pier: "C1", message: "es una columna" },
    ]);
    render(<LivePanel state={s} />);
    expect(screen.getByText("P3").closest("tr")?.textContent).toContain("Falló: sección no ortogonal");
    expect(screen.getByText("C1").closest("tr")?.textContent).toContain("Omitida: es una columna");
  });

  it("flags a group the engine could not lay out", () => {
    const s = run([designed("P1", { found: false, complete: false, groups: [{ stories: ["N1"], found: false, reason: "ningún armado cumple" }] })]);
    render(<LivePanel state={s} />);
    expect(screen.getByText("P1").closest("tr")?.textContent).toContain("Sin armado: ningún armado cumple");
  });

  it("opens a designed group for review with what the watcher knows about it", () => {
    const onOpen = vi.fn();
    render(<LivePanel state={run([designed("P1")])} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: "Abrir N1-N2 (P1)" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0][0]).toMatchObject({ pier: "P1", hm: 24.3, deltaU: 5.1 });
    expect(onOpen.mock.calls[0][1]).toMatchObject({ section: "C:/out/P1/P1_N1-N2.json" });
  });

  it("disables Abrir when the group has no section file", () => {
    const s = run([designed("P1", { groups: [{ stories: ["N1"], found: true, title: "N1", dc: 0.5, dc_biaxial: 0.5, shear_ok: true, kg: 1 }] })]);
    render(<LivePanel state={s} onOpen={vi.fn()} />);
    expect((screen.getByRole("button", { name: /Abrir/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps the unapproved warning and the totals visible", () => {
    render(<LivePanel state={run([designed("P1"), designed("P2", { complete: false, kg: 100 })])} />);
    expect(screen.getByText(/SIN APROBAR/)).toBeTruthy();
    expect(screen.getByText(/2 placas diseñadas/)).toBeTruthy();
    expect(screen.getByText(/912\.5 kg/)).toBeTruthy();
  });

  it("lists the event log newest first", () => {
    const s = run([
      { event: "model_opened", ts: T, model: "a.EDB", analysed: true, piers: 1 },
      { event: "etabs_closed", ts: T, reason: "x" },
    ]);
    render(<LivePanel state={s} />);
    const items = within(screen.getByRole("list", { name: "Registro de eventos" })).getAllByRole("listitem");
    expect(items[0].textContent).toContain("ETABS se cerró");
    expect(items[1].textContent).toContain("Modelo abierto");
    expect(items[0].getAttribute("data-level")).toBe("error");
  });

  it("says so when nothing has been designed yet", () => {
    render(<LivePanel state={{ ...initialLive, status: "starting" }} />);
    expect(screen.getByText(/Esperando un análisis estable/)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
