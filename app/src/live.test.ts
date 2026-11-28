import { describe, expect, it } from "vitest";
import { LOG_LIMIT, initialLive, liveTotals, reduceLive, stampEvent, statusLabel } from "./live";
import type { LiveEvent, LiveState } from "./live";

const T1 = "2026-11-28T10:00:00+00:00";
const T2 = "2026-11-28T10:00:20+00:00";

const designed = (pier: string, over: Partial<Extract<LiveEvent, { event: "pier_designed" }>> = {}): LiveEvent => ({
  event: "pier_designed", ts: T2, pier, rev: 1, found: true, complete: true, kg: 812.5, shear_ok: true, run_id: "r1",
  groups: [{ stories: ["N1", "N2"], found: true, title: "N1-N2", dc: 0.71, dc_biaxial: 0.8, shear_ok: true, kg: 812.5 }],
  files: { result: "C:/out/P1/rev001/resultado_design.json", dxf: ["a.dxf"], memoria: ["m.xlsx"] },
  hm_m: 24.3, delta_u_cm: 5.1, seismic_case: "SX",
  ...over,
});

const run = (events: LiveEvent[], from: LiveState = initialLive): LiveState => events.reduce(reduceLive, from);

describe("live status light", () => {
  it("starts off and follows the watcher's life: starting, connected, analysing, up to date", () => {
    expect(initialLive.status).toBe("off");
    const s1 = run([{ event: "watcher_started", attempt: 1 }]);
    expect(s1.status).toBe("starting");
    const s2 = run([{ event: "model_opened", ts: T1, model: "edificio.EDB", analysed: true, piers: 2 }], s1);
    expect(s2.status).toBe("connected");
    expect(s2.model).toBe("edificio.EDB");
    const s3 = run([{ event: "analysis_detected", ts: T1, fingerprint: "abc", piers: 2, changed: 2 }], s2);
    expect(s3.status).toBe("analyzing");
    expect(s3.pending).toBe(2);
    const s4 = run([designed("P1")], s3);
    expect(s4.status).toBe("analyzing");
    expect(s4.pending).toBe(1);
    const s5 = run([designed("P2")], s4);
    expect(s5.status).toBe("up_to_date");
    expect(s5.pending).toBe(0);
    expect(s5.lastUpdate).toBe(T2);
  });

  it("an analysis where nothing changed is already up to date", () => {
    const s = run([{ event: "analysis_detected", ts: T1, fingerprint: "abc", piers: 2, changed: 0 }]);
    expect(s.status).toBe("up_to_date");
    expect(s.pending).toBe(0);
  });

  it("ETABS closing shows it, keeps the rows and logs it once as an error", () => {
    const s = run([designed("P1"), { event: "etabs_closed", ts: T2, reason: "ETABS no está abierto" }]);
    expect(s.status).toBe("closed");
    expect(Object.keys(s.piers)).toEqual(["P1"]);
    expect(s.log[0]).toMatchObject({ level: "error" });
    expect(statusLabel("closed")).toBe("ETABS cerrado");
  });

  it("a new model replaces the rows of the previous one", () => {
    const s = run([designed("P1"), { event: "model_opened", ts: T2, model: "otro.EDB", analysed: true, piers: 1 }]);
    expect(s.piers).toEqual({});
    expect(s.model).toBe("otro.EDB");
  });

  it("reopening the same model keeps the rows so they refill in place", () => {
    const s = run([
      { event: "model_opened", ts: T1, model: "a.EDB", analysed: true, piers: 1 }, designed("P1"),
      { event: "etabs_closed", ts: T1, reason: "x" }, { event: "model_opened", ts: T2, model: "a.EDB", analysed: true, piers: 1 },
    ]);
    expect(Object.keys(s.piers)).toEqual(["P1"]);
    expect(s.status).toBe("connected");
  });

  it("heartbeats set the light from the watcher's own state", () => {
    const beat = (state: string): LiveEvent => ({ event: "heartbeat", ts: T2, state, model: "a.EDB", designed: 1, last_analysis: null });
    expect(run([beat("up_to_date")]).status).toBe("up_to_date");
    expect(run([beat("designing")]).status).toBe("analyzing");
    expect(run([beat("settling")]).status).toBe("analyzing");
    expect(run([beat("closed")]).status).toBe("closed");
    expect(run([beat("no_results")]).status).toBe("connected");
    expect(run([beat("up_to_date")]).log).toHaveLength(0); // heartbeats never fill the log
  });

  it("a dead watcher shows restarting until it comes back", () => {
    const s = run([{ event: "watcher_exited", code: 1, restart_in_ms: 2000, stderr: "ModuleNotFoundError: placaia" }]);
    expect(s.status).toBe("restarting");
    expect(s.log[0].text).toContain("ModuleNotFoundError");
    expect(run([{ event: "watcher_started", attempt: 2 }], s).status).toBe("starting");
    expect(run([{ event: "watcher_started", attempt: 2 }], s).restarts).toBe(1);
  });
});

describe("per-pier rows update in place", () => {
  it("a designed pier carries the compact summary the table shows", () => {
    const s = run([designed("P1")]);
    expect(s.piers.P1).toMatchObject({
      pier: "P1", state: "designed", complete: true, kg: 812.5, shearOk: true, rev: 1, ts: T2,
      groups: [{ title: "N1-N2", dc: 0.71, dcBiaxial: 0.8, shearOk: true, kg: 812.5 }],
    });
    expect(s.piers.P1.files?.dxf).toEqual(["a.dxf"]);
    expect(s.piers.P1).toMatchObject({ hm: 24.3, deltaU: 5.1, seismicCase: "SX" }); // what Abrir pre-fills the panels with
  });

  it("a newer revision replaces the row without changing its position", () => {
    const s = run([designed("P1"), designed("P2"), designed("P1", { rev: 2, kg: 700 })]);
    expect(Object.keys(s.piers)).toEqual(["P1", "P2"]);
    expect(s.piers.P1).toMatchObject({ rev: 2, kg: 700 });
  });

  it("an unchanged pier fills its row from the cached summary", () => {
    const s = run([{ event: "pier_unchanged", ts: T1, pier: "P1", rev: 3, found: true, complete: false, kg: 500, shear_ok: false, groups: [], files: undefined }]);
    expect(s.piers.P1).toMatchObject({ state: "unchanged", complete: false, kg: 500, rev: 3 });
  });

  it("an unchanged pier that had failed or was skipped keeps showing why", () => {
    const failed = run([{ event: "pier_unchanged", ts: T1, pier: "P1", failed: "sección no ortogonal" }]);
    expect(failed.piers.P1).toMatchObject({ state: "failed", message: "sección no ortogonal" });
    const skipped = run([{ event: "pier_unchanged", ts: T1, pier: "C1", skipped: "es una columna" }]);
    expect(skipped.piers.C1).toMatchObject({ state: "skipped", message: "es una columna" });
  });

  it("a design failure marks only that row and still lets the batch finish", () => {
    const s = run([
      { event: "analysis_detected", ts: T1, fingerprint: "x", piers: 2, changed: 2 },
      { event: "error", ts: T1, kind: "design", pier: "P1", message: "sección no ortogonal" },
      designed("P2"),
    ]);
    expect(s.piers.P1).toMatchObject({ state: "failed", message: "sección no ortogonal" });
    expect(s.piers.P2.state).toBe("designed");
    expect(s.status).toBe("up_to_date");
  });

  it("skipped piers (columns) are shown as skipped, not as failures", () => {
    const s = run([
      { event: "analysis_detected", ts: T1, fingerprint: "x", piers: 1, changed: 1 },
      { event: "error", ts: T1, kind: "skipped", pier: "C1", message: "no es una placa ortogonal" },
    ]);
    expect(s.piers.C1).toMatchObject({ state: "skipped", message: "no es una placa ortogonal" });
    expect(s.status).toBe("up_to_date");
  });

  it("redesigning a failed pier clears the failure", () => {
    const s = run([{ event: "error", ts: T1, kind: "design", pier: "P1", message: "boom" }, designed("P1")]);
    expect(s.piers.P1).toMatchObject({ state: "designed", message: null });
  });

  it("errors without a pier go to the log and leave the rows alone", () => {
    const s = run([designed("P1"), { event: "error", ts: T2, kind: "probe", message: "combinaciones inexistentes" }]);
    expect(s.piers.P1.state).toBe("designed");
    expect(s.log[0]).toMatchObject({ level: "error" });
    expect(s.log[0].text).toContain("combinaciones inexistentes");
  });
});

describe("event log", () => {
  it("lists newest first, in Spanish, and caps its size", () => {
    const s = run([{ event: "model_opened", ts: T1, model: "a.EDB", analysed: true, piers: 1 }, designed("P1")]);
    expect(s.log[0].text).toContain("P1");
    expect(s.log[1].text).toContain("a.EDB");
    const many = run(Array.from({ length: LOG_LIMIT + 30 }, (_, i) => designed(`P${i}`)));
    expect(many.log).toHaveLength(LOG_LIMIT);
    expect(Object.keys(many.piers)).toHaveLength(LOG_LIMIT + 30); // rows are not capped
  });

  it("keeps stray child output visible for diagnosis", () => {
    const s = run([{ event: "output", text: "Traceback (most recent call last):" }]);
    expect(s.log[0].text).toContain("Traceback");
  });

  it("gives every entry a unique id so the list can keep its identity", () => {
    const s = run([designed("P1"), designed("P2"), designed("P3")]);
    expect(new Set(s.log.map((l) => l.id)).size).toBe(3);
  });

  it("stopping resets the panel", () => {
    const s = run([designed("P1")]);
    expect(reduceLive(s, { event: "reset" })).toEqual(initialLive);
  });
});

describe("event stamping", () => {
  const now = () => new Date("2026-11-28T15:00:00Z");
  it("stamps the events the backend makes up, which carry no clock", () => {
    expect(stampEvent({ event: "watcher_started", attempt: 1 }, now)).toEqual({ event: "watcher_started", attempt: 1, ts: "2026-11-28T15:00:00.000Z" });
  });
  it("keeps the watcher's own timestamps", () => {
    const ev: LiveEvent = { event: "etabs_closed", ts: T1, reason: "x" };
    expect(stampEvent(ev, now)).toBe(ev);
  });
});

describe("totals", () => {
  it("sums the steel and counts complete piers among the designed ones", () => {
    const s = run([designed("P1"), designed("P2", { complete: false, kg: 100 }), { event: "error", ts: T1, kind: "design", pier: "P3", message: "x" }]);
    expect(liveTotals(s)).toEqual({ piers: 3, designed: 2, complete: 1, failed: 1, kg: 912.5 });
  });
});
