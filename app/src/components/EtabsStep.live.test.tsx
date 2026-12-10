import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EtabsStep, type EtabsEngine, type LiveEngine } from "./EtabsStep";
import type { LiveEvent } from "../live";
import type { EtabsStatus } from "../types";

afterEach(cleanup);

const status: EtabsStatus = {
  model: "C:\\obras\\edificio.EDB", version: "22.1", analysed: true,
  piers: ["P1", "P2"], stories: ["N3", "N2", "N1"], combos: ["Comb1", "Comb2", "Comb3"],
};

const engine = (): EtabsEngine => ({
  cliInfo: vi.fn(async () => ({ program: "placaia", source: "path" as const })),
  setCli: vi.fn(async (p: string | null) => ({ program: p ?? "placaia", source: "path" as const })),
  status: vi.fn(async () => status),
  displacement: vi.fn(),
  design: vi.fn(),
  improve: vi.fn(),
  pickFolder: vi.fn(async () => "C:\\out"),
  lastUsed: vi.fn(async () => null),
  saveLastUsed: vi.fn(async () => {}),
  approveGroups: vi.fn(),
  autocadDraw: vi.fn(),
  autocadDrawDraft: vi.fn(),
});

/** A live backend whose events the test pushes by hand. */
function fakeLive(over: Partial<LiveEngine> = {}) {
  let push: (ev: LiveEvent) => void = () => {};
  const unlisten = vi.fn();
  const live: LiveEngine = {
    listen: vi.fn(async (cb) => { push = cb; return unlisten; }),
    start: vi.fn(async () => ({ out_dir: "C:\\out", config_path: "C:\\out\\watch_config.json" })),
    stop: vi.fn(async () => {}),
    ...over,
  };
  return { live, unlisten, emit: (ev: LiveEvent) => act(() => push(ev)) };
}

const T = "2026-11-28T10:00:20+00:00";
const designed = (pier: string): LiveEvent => ({
  event: "pier_designed", ts: T, pier, rev: 1, found: true, complete: true, kg: 812.5, shear_ok: true, hm_m: 24.3, delta_u_cm: 5.1, seismic_case: "SX",
  groups: [{ stories: ["N1", "N2"], found: true, title: "N1-N2", dc: 0.71, dc_biaxial: 0.8, shear_ok: true, kg: 812.5, section: "C:/out/P1/P1_N1-N2.json" }],
});

const readModel = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Leer modelo abierto" }));
  await screen.findByText(/edificio\.EDB/);
};

const fill = async ({ folder = true, combos = ["Comb1", "Comb2"] } = {}) => {
  fireEvent.change(screen.getByLabelText("R"), { target: { value: "4.86" } });
  fireEvent.change(screen.getByLabelText("Regularidad del edificio"), { target: { value: "irregular" } });
  fireEvent.change(screen.getByLabelText("Sótanos"), { target: { value: "0" } });
  for (const c of combos) fireEvent.click(screen.getByRole("checkbox", { name: c }));
  fireEvent.change(screen.getByLabelText("Casos sísmicos"), { target: { value: "SX, SY" } });
  if (folder) {
    fireEvent.click(screen.getByRole("button", { name: /Elegir carpeta/ }));
    await screen.findByText("C:\\out");
  }
};

const toggle = () => screen.getByRole("switch", { name: /Modo en vivo/ }) as HTMLInputElement;

describe("Modo en vivo in Desde ETABS", () => {
  it("has no toggle when the backend offers no live mode (browser)", async () => {
    render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} />);
    await readModel();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("stays off until the engineer has filled R, regularity, basements, combinations, cases and folder", async () => {
    const { live } = fakeLive();
    render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} live={live} />);
    await readModel();
    expect(toggle().disabled).toBe(true);
    await fill({ folder: false });
    expect(toggle().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Elegir carpeta/ }));
    await screen.findByText("C:\\out");
    expect(toggle().disabled).toBe(false);
  });

  it("starts the watcher with the current form values, listening before it starts", async () => {
    const { live } = fakeLive();
    render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} live={live} />);
    await readModel();
    await fill();
    fireEvent.change(screen.getByLabelText("Placa"), { target: { value: "P2" } });
    fireEvent.click(screen.getByRole("radio", { name: "Invertido" }));
    fireEvent.click(toggle());
    await waitFor(() => expect(live.start).toHaveBeenCalledTimes(1));
    expect(live.start).toHaveBeenCalledWith({
      pier: "P2", r: 4.86, drift_factor: 4.131, combos: ["Comb1", "Comb2"], seismic: ["SX", "SY"],
      signs: ["inverted"], mua_at: "base", criterio: "ingeniero", redundante: false, basements: 0, out_dir: "C:\\out", interval: 10,
    });
    const order = [vi.mocked(live.listen).mock.invocationCallOrder[0], vi.mocked(live.start).mock.invocationCallOrder[0]];
    expect(order[0]).toBeLessThan(order[1]); // no event can be missed
    await waitFor(() => expect(toggle().checked).toBe(true));
    expect(screen.getByRole("region", { name: "Modo en vivo" })).toBeTruthy();
  });

  it("shows the panel following the watcher's events, rows updating in place", async () => {
    const { live, emit } = fakeLive();
    render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} live={live} />);
    await readModel();
    await fill();
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().checked).toBe(true));

    await emit({ event: "model_opened", ts: T, model: "C:\\obras\\edificio.EDB", analysed: true, piers: 1 });
    expect(screen.getByRole("status").textContent).toContain("ETABS conectado");
    await emit({ event: "analysis_detected", ts: T, fingerprint: "x", piers: 1, changed: 1 });
    expect(screen.getByRole("status").textContent).toContain("Analizando");
    await emit(designed("P1"));
    expect(screen.getByRole("status").textContent).toContain("Al día");
    const panel = screen.getByRole("region", { name: "Modo en vivo" });
    expect(within(panel).getByText("P1").closest("tr")?.textContent).toContain("812.5");
    await emit({ ...designed("P1"), rev: 2, kg: 700, groups: [{ stories: ["N1", "N2"], found: true, title: "N1-N2", dc: 0.5, dc_biaxial: 0.6, shear_ok: true, kg: 700 }] } as LiveEvent);
    expect(within(panel).getAllByText("P1")).toHaveLength(1);
    expect(within(panel).getByText("P1").closest("tr")?.textContent).toContain("700.0");
  });

  it("turning it off stops the watcher, unsubscribes and clears the panel", async () => {
    const { live, unlisten, emit } = fakeLive();
    render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} live={live} />);
    await readModel();
    await fill();
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().checked).toBe(true));
    await emit(designed("P1"));
    fireEvent.click(toggle());
    await waitFor(() => expect(live.stop).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toggle().checked).toBe(false));
    expect(unlisten).toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Modo en vivo" })).toBeNull();
  });

  it("changing the form while live offers to apply the new values, which restarts the watcher", async () => {
    const { live } = fakeLive();
    render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} live={live} />);
    await readModel();
    await fill();
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().checked).toBe(true));
    expect(screen.queryByRole("button", { name: /Aplicar los valores actuales/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("R"), { target: { value: "6" } });
    fireEvent.click(await screen.findByRole("button", { name: /Aplicar los valores actuales/ }));
    await waitFor(() => expect(live.start).toHaveBeenCalledTimes(2));
    expect(vi.mocked(live.start).mock.calls[1][0]).toMatchObject({ r: 6, drift_factor: expect.closeTo(5.1, 9) }) // the factor follows R: 0.85 R;
    await waitFor(() => expect(screen.queryByRole("button", { name: /Aplicar los valores actuales/ })).toBeNull());
  });

  it("a failed start shows the error and leaves the toggle off", async () => {
    const { live, unlisten } = fakeLive({ start: vi.fn(async () => { throw new Error("No se encontró el programa «placaia»."); }) });
    render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} live={live} />);
    await readModel();
    await fill();
    fireEvent.click(toggle());
    expect((await screen.findByRole("alert")).textContent).toContain("No se encontró el programa");
    expect(toggle().checked).toBe(false);
    expect(unlisten).toHaveBeenCalled();
  });

  it("opens a live group for review like a one-off design does", async () => {
    const onOpen = vi.fn();
    const { live, emit } = fakeLive();
    render(<EtabsStep desktop engine={engine()} onOpen={onOpen} live={live} />);
    await readModel();
    await fill();
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().checked).toBe(true));
    await emit(designed("P1"));
    fireEvent.click(screen.getByRole("button", { name: "Abrir N1-N2 (P1)" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    const target = onOpen.mock.calls[0][0];
    expect(target.section).toBe("C:/out/P1/P1_N1-N2.json");
    expect(target.pier).toMatchObject({ pier: "P1", hm_m: 24.3, delta_u_cm: 5.1, seismic_case: "SX" });
    expect(target.request).toMatchObject({ r: 4.86, drift_factor: 4.131 });
  });

  it("states that live mode never writes to ETABS or approves anything", async () => {
    const { live } = fakeLive();
    render(<EtabsStep desktop engine={engine()} onOpen={vi.fn()} live={live} />);
    await readModel();
    expect(screen.getByText(/Nunca escribe en ETABS ni aprueba/)).toBeTruthy();
  });

  it("disables the one-off design and displacement while live mode runs, so only one client uses ETABS", async () => {
    const { live } = fakeLive();
    const eng = engine();
    render(<EtabsStep desktop engine={eng} onOpen={vi.fn()} live={live} />);
    await readModel();
    await fill();
    const design = screen.getByRole("button", { name: "Diseñar" }) as HTMLButtonElement;
    expect(design.disabled).toBe(false);
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().checked).toBe(true));
    expect(design.disabled).toBe(true);
    expect(screen.getByText(/Modo en vivo activo: apágalo para diseñar/)).toBeTruthy();
    fireEvent.submit(design.closest("form") as HTMLFormElement); // Enter in a field must not slip past the guard
    expect(eng.design).not.toHaveBeenCalled();
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().checked).toBe(false));
    expect(design.disabled).toBe(false);
  });
});
