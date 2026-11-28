// "Modo en vivo": events printed by `placaia watch --jsonl` (relayed by the backend as "live-event")
// and the pure reducer that turns them into what the live panel shows. No numbers are computed
// here: every figure in a row is one the engine returned for that pier.

import type { EtabsDesignRequest } from "./types";

/** What the engineer chose in the form (same values as the one-off design) plus the polling interval in seconds. */
export interface LiveRequest extends EtabsDesignRequest { interval?: number }

export interface LaunchInfo { out_dir: string; config_path: string }

export interface LiveGroup {
  stories: string[]; found: boolean; title?: string | null;
  /** Largest flexure demand/capacity over the confirmed signs. */
  dc?: number | null; dc_biaxial?: number | null; shear_ok?: boolean; kg?: number; reason?: string | null;
  /** PlacaIA section file of the group: what "Abrir" loads. */
  section?: string | null;
}

export interface LiveFiles { result: string; dxf: string[]; memoria: string[] }

interface PierSummary {
  pier: string; rev: number; found: boolean; complete: boolean; kg: number; shear_ok: boolean;
  groups: LiveGroup[]; run_id?: string | null; files?: LiveFiles; seconds?: number;
  hm_m?: number; delta_u_cm?: number; seismic_case?: string;
}

type Stamp = { ts?: string };

export type LiveEvent =
  | (Stamp & { event: "watcher_started"; attempt: number })
  | (Stamp & { event: "watcher_exited"; code: number | null; restart_in_ms: number; stderr: string })
  | (Stamp & { event: "model_opened"; model: string; analysed: boolean; piers: number })
  | (Stamp & { event: "analysis_detected"; fingerprint: string; piers: number; changed: number })
  | (Stamp & { event: "pier_designed" } & PierSummary)
  // From the watcher's cache: the last summary of the pier, or why it has none.
  | (Stamp & { event: "pier_unchanged"; pier: string; failed?: string; skipped?: string } & Partial<PierSummary>)
  | (Stamp & { event: "error"; kind: string; message: string; pier?: string })
  | (Stamp & { event: "etabs_closed"; reason: string })
  | (Stamp & { event: "heartbeat"; state: string; model: string; designed: number; last_analysis: string | null })
  | (Stamp & { event: "output"; text: string })
  | { event: "reset" };

/** Events the backend synthesises (watcher_started/exited, output) carry no clock: stamp them on arrival. */
export function stampEvent(ev: LiveEvent, now: () => Date = () => new Date()): LiveEvent {
  return "ts" in ev || ev.event === "reset" ? ev : { ...ev, ts: now().toISOString() };
}

export type LiveStatus = "off" | "starting" | "closed" | "connected" | "analyzing" | "up_to_date" | "restarting";

const LABEL: Record<LiveStatus, string> = {
  off: "Apagado",
  starting: "Iniciando",
  closed: "ETABS cerrado",
  connected: "ETABS conectado",
  analyzing: "Analizando",
  up_to_date: "Al día",
  restarting: "Reiniciando",
};
/** Clock time of an event, in the engineer's locale. */
export function formatTime(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export const statusLabel = (s: LiveStatus) => LABEL[s];

export type PierRowState = "designed" | "unchanged" | "failed" | "skipped";

export interface LivePierGroup { stories: string[]; found: boolean; title: string | null; dc: number | null; dcBiaxial: number | null; shearOk: boolean; kg: number; reason: string | null; section: string | null }

export interface LivePier {
  pier: string; state: PierRowState; found: boolean; complete: boolean; kg: number | null; shearOk: boolean;
  rev: number | null; ts: string | null; groups: LivePierGroup[]; files: LiveFiles | null; message: string | null;
  hm: number | null; deltaU: number | null; seismicCase: string | null;
}

export interface LiveLogEntry { id: number; ts: string | null; level: "info" | "error"; text: string }

export interface LiveState {
  status: LiveStatus;
  model: string | null;
  /** Insertion order is the order the piers first appeared: rows update in place. */
  piers: Record<string, LivePier>;
  /** Piers the last analysis still has to design. */
  pending: number;
  lastUpdate: string | null;
  restarts: number;
  log: LiveLogEntry[];
  seq: number;
}

export const LOG_LIMIT = 100;

export const initialLive: LiveState = { status: "off", model: null, piers: {}, pending: 0, lastUpdate: null, restarts: 0, log: [], seq: 0 };

const HEARTBEAT_STATUS: Record<string, LiveStatus> = {
  closed: "closed", designing: "analyzing", settling: "analyzing", up_to_date: "up_to_date", no_results: "connected", no_model: "connected",
};

const groupOf = (g: LiveGroup): LivePierGroup => ({
  stories: g.stories, found: g.found, title: g.title ?? null, dc: g.dc ?? null, dcBiaxial: g.dc_biaxial ?? null,
  shearOk: g.shear_ok ?? false, kg: g.kg ?? 0, reason: g.reason ?? null, section: g.section ?? null,
});

function row(pier: string, over: Partial<LivePier>): LivePier {
  return {
    pier, state: "designed", found: false, complete: false, kg: null, shearOk: false, rev: null, ts: null,
    groups: [], files: null, message: null, hm: null, deltaU: null, seismicCase: null, ...over,
  };
}

const design = (ev: Partial<PierSummary>) => ({ hm: ev.hm_m ?? null, deltaU: ev.delta_u_cm ?? null, seismicCase: ev.seismic_case ?? null });

function withLog(s: LiveState, level: "info" | "error", ts: string | null, text: string): LiveState {
  const entry: LiveLogEntry = { id: s.seq + 1, ts, level, text };
  return { ...s, seq: s.seq + 1, log: [entry, ...s.log].slice(0, LOG_LIMIT) };
}

/** One pier of the pending batch is done (designed, failed or skipped). */
function settle(s: LiveState): LiveState {
  const pending = Math.max(0, s.pending - 1);
  return { ...s, pending, status: pending === 0 && s.status === "analyzing" ? "up_to_date" : s.status };
}

export function reduceLive(s: LiveState, ev: LiveEvent): LiveState {
  const ts = "ts" in ev && ev.ts ? ev.ts : null;
  switch (ev.event) {
    case "reset":
      return initialLive;
    case "watcher_started":
      return { ...s, status: "starting", restarts: ev.attempt > 1 ? s.restarts + 1 : s.restarts };
    case "watcher_exited": {
      const why = ev.stderr ? ` ${ev.stderr}` : "";
      return withLog({ ...s, status: "restarting" }, "error", ts, `El modo en vivo se detuvo (código ${ev.code ?? "?"}); se reinicia en ${Math.round(ev.restart_in_ms / 1000)} s.${why}`);
    }
    case "model_opened": {
      const same = s.model === ev.model;
      return withLog({ ...s, status: "connected", model: ev.model, piers: same ? s.piers : {}, pending: 0 }, "info", ts,
        `Modelo abierto: ${ev.model}${ev.analysed ? "" : " (sin análisis)"}`);
    }
    case "analysis_detected": {
      const next: LiveState = { ...s, pending: ev.changed, status: ev.changed > 0 ? "analyzing" : "up_to_date" };
      return withLog(next, "info", ts, ev.changed > 0
        ? `Análisis nuevo: ${ev.changed} de ${ev.piers} placas por diseñar`
        : `Análisis revisado: ${ev.piers} placas sin cambios`);
    }
    case "pier_designed": {
      const piers = {
        ...s.piers,
        [ev.pier]: row(ev.pier, {
          state: "designed", found: ev.found, complete: ev.complete, kg: ev.kg, shearOk: ev.shear_ok, rev: ev.rev, ts,
          groups: ev.groups.map(groupOf), files: ev.files ?? null, ...design(ev),
        }),
      };
      const done = settle({ ...s, piers, lastUpdate: ts ?? s.lastUpdate });
      return withLog(done, "info", ts, `Placa ${ev.pier} diseñada (rev. ${ev.rev}): ${Math.round(ev.kg)} kg · ${ev.complete ? "completa" : "revisar"} · sin aprobar`);
    }
    case "pier_unchanged": {
      const base = { rev: ev.rev ?? null, ts };
      const piers = { ...s.piers };
      if (ev.failed !== undefined) piers[ev.pier] = row(ev.pier, { ...base, state: "failed", message: ev.failed });
      else if (ev.skipped !== undefined) piers[ev.pier] = row(ev.pier, { ...base, state: "skipped", message: ev.skipped });
      else {
        piers[ev.pier] = row(ev.pier, {
          ...base, state: "unchanged", found: ev.found ?? false, complete: ev.complete ?? false, kg: ev.kg ?? null,
          shearOk: ev.shear_ok ?? false, groups: (ev.groups ?? []).map(groupOf), files: ev.files ?? null, ...design(ev),
        });
      }
      return { ...s, piers, lastUpdate: ts ?? s.lastUpdate };
    }
    case "error": {
      const text = `${ev.pier ? `Placa ${ev.pier}: ` : ""}${ev.message}`;
      if (ev.pier && (ev.kind === "design" || ev.kind === "skipped")) {
        const state: PierRowState = ev.kind === "skipped" ? "skipped" : "failed";
        const piers = { ...s.piers, [ev.pier]: row(ev.pier, { state, message: ev.message, ts }) };
        return withLog(settle({ ...s, piers }), ev.kind === "skipped" ? "info" : "error", ts, ev.kind === "skipped" ? `${text} (omitida)` : text);
      }
      return withLog(ev.kind === "spawn" ? { ...s, status: "restarting" } : s, "error", ts, text);
    }
    case "etabs_closed":
      return withLog({ ...s, status: "closed", pending: 0 }, "error", ts, "ETABS se cerró o no responde; se reintenta solo.");
    case "heartbeat": {
      const status = HEARTBEAT_STATUS[ev.state];
      return status ? { ...s, status } : s;
    }
    case "output":
      return withLog(s, "info", ts, ev.text);
  }
}

export interface LiveTotals { piers: number; designed: number; complete: number; failed: number; kg: number }

export function liveTotals(s: LiveState): LiveTotals {
  const rows = Object.values(s.piers);
  const designed = rows.filter((r) => r.state === "designed" || r.state === "unchanged");
  return {
    piers: rows.length,
    designed: designed.length,
    complete: designed.filter((r) => r.complete).length,
    failed: rows.filter((r) => r.state === "failed").length,
    kg: designed.reduce((sum, r) => sum + (r.kg ?? 0), 0),
  };
}
