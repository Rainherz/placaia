import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { DesignOutcome, DesignOverrides, HomeAgentBridge } from "../buildingAgent";
import type { IfcExport } from "../model3d/types";
import type {
  Analysis, AutocadOutcome, Criterio, CriterioAdvertencia, EtabsDesign, EtabsDesignRequest, EtabsGroup, EtabsPier, EtabsStatus,
  LastUsed, Sign, Wall,
} from "../types";
import { dcOf } from "../types";
import { CRITERIO_LABEL } from "./CriterioNote";
import type { OpenTarget } from "./EtabsStep";
import { InteractionChart } from "./InteractionChart";
import { Wall3D } from "./Wall3D";

/** What the home screen needs from the backend; the app wires it to the Rust commands. */
export interface HomeEngine {
  status: () => Promise<EtabsStatus>;
  lastUsed: (model: string) => Promise<LastUsed | null>;
  saveLastUsed: (model: string, used: LastUsed) => Promise<void>;
  design: (request: EtabsDesignRequest) => Promise<EtabsDesign>;
  pickFolder: () => Promise<string | null>;
  /** Unsigned draft of these section files in AutoCAD (DXF when it is closed). */
  autocadDrawDraft: (sections: string[]) => Promise<AutocadOutcome>;
  exportIfc: (dir: string, out: string, withContext?: boolean) => Promise<IfcExport>;
  pickIfcPath: (defaultName: string) => Promise<string | null>;
  /** Write the interaction diagrams of the design folder; resolves to the index page. */
  diagrams: (dir: string) => Promise<string>;
  openPage: (path: string) => Promise<void>;
  /** Section and verdict of one group, for the side drawer. */
  loadWall: (section: string, sign: Sign) => Promise<{ wall: Wall; analysis: Analysis }>;
}

const asText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const num = (v: number, digits: number) => v.toLocaleString("es-PE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const toNum = (text: string) => (text.trim() === "" ? NaN : Number(text));

// ---- reading the results (display only: every number comes from the engine) ----

const groupOk = (g: EtabsGroup) => g.found && g.flexure_ok && g.biaxial_ok && g.shear_ok && g.cores_failing_hx.length === 0;
export const pierOk = (p: EtabsPier) => p.found && p.complete && p.groups.length > 0 && p.groups.every(groupOk);

/** Largest demand/capacity of a wall over its groups, uniaxial and biaxial, both signs. null capacity counts as Infinity. */
export function maxDc(p: EtabsPier): number | null {
  const values = p.groups.flatMap((g) => g.found ? [...Object.values(g.max_demand_capacity), ...Object.values(g.biaxial_demand_capacity)] : []);
  if (values.length === 0) return null;
  return Math.max(...values.map((v) => (v === null ? Infinity : v)));
}

/** "núcleos 3/4"@10 · alma 3/8"@20" for the first designed group; "(+n)" when other groups differ. */
export function layoutLine(p: EtabsPier): string {
  const found = p.groups.filter((g) => g.found && g.layout);
  const l = found[0]?.layout;
  if (!l) return "sin armado";
  const same = (o: NonNullable<EtabsGroup["layout"]>) => o.core_bar === l.core_bar && o.core_spacing === l.core_spacing && o.web_bar === l.web_bar && o.web_spacing === l.web_spacing;
  const others = found.filter((g) => g.layout && !same(g.layout)).length;
  return `núcleos ${l.core_bar}@${l.core_spacing} · alma ${l.web_bar}@${l.web_spacing}${others > 0 ? ` (+${others})` : ""}`;
}

const groupName = (g: EtabsGroup) => g.title ?? (g.stories.length > 1 ? `${g.stories[0]}-${g.stories[g.stories.length - 1]}` : (g.stories[0] ?? "-"));
const sectionsOf = (d: EtabsDesign) => [...new Set(d.piers.flatMap((p) => p.groups.filter((g) => g.found && g.section).map((g) => g.section as string)))];

export interface Aviso { key: string; tipo: CriterioAdvertencia["tipo"] | "omitida"; titulo: string; mensaje: string; casos?: number }

/** Warnings of the design, one line per rule (the engine already groups them), then the walls it left out. */
export function avisosOf(d: EtabsDesign): Aviso[] {
  const rules: Aviso[] = (d.criterio?.advertencias ?? []).map((a, i) => ({
    key: `${a.criterio}-${i}`, tipo: a.tipo, titulo: a.criterio, mensaje: a.mensaje, casos: a.casos,
  }));
  const skipped: Aviso[] = Object.entries(d.skipped).map(([pier, why]) => ({ key: `skip-${pier}`, tipo: "omitida", titulo: pier, mensaje: why }));
  return [...rules, ...skipped];
}

const TIPO_LABEL: Record<Aviso["tipo"], string> = { pendiente: "Pendiente", e060: "vs E.060", info: "Nota", omitida: "Omitida" };

// ---- small pieces ----

type Icon = "retry" | "cube" | "cad" | "ifc" | "chart" | "footing" | "close" | "warn" | "advanced";
const PATHS: Record<Icon, ReactNode> = {
  retry: <path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5" />,
  cube: <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Zm0 9 8-4.5M12 12 4 7.5M12 12v9" />,
  cad: <path d="M4 20 20 4M4 20l1-5 4 4-5 1Zm9-12 3 3M15 6l3 3" />,
  ifc: <path d="M5 4h9l5 5v11H5V4Zm9 0v5h5M9 14h6M9 17h4" />,
  chart: <path d="M4 4v16h16M7 15c2-1 3-5 5-5s3 4 6 3" />,
  footing: <path d="M12 3v9M6 12h12M4 16h16v4H4v-4Z" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  warn: <path d="M12 4 3 20h18L12 4Zm0 6v5m0 2.5v.01" />,
  advanced: <path d="M5 8h9M18 8h1M5 16h1M10 16h9M14 6v4M8 14v4" />,
};
export function Ico({ name }: { name: Icon }) {
  return <svg className="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{PATHS[name]}</svg>;
}

function DcBar({ dc }: { dc: number | null }) {
  if (dc === null) return <span className="muted">-</span>;
  const pct = Number.isFinite(dc) ? Math.min(dc, 1) * 100 : 100;
  return (
    <span className="dc" title={`D/C máximo ${Number.isFinite(dc) ? num(dc, 2) : "∞"}`}>
      <span className="dc-track"><span className={`dc-fill${dc > 1 ? " over" : dc > 0.9 ? " near" : ""}`} style={{ width: `${pct}%` }} /></span>
      <span className="dc-num mono">{Number.isFinite(dc) ? num(dc, 2) : "∞"}</span>
    </span>
  );
}

function WallCard({ pier, onPick }: { pier: EtabsPier; onPick: () => void }) {
  const ok = pierOk(pier);
  return (
    <button type="button" className="home-card" data-state={ok ? "pass" : "fail"} onClick={onPick} aria-label={`Placa ${pier.pier}: ${ok ? "cumple" : "revisar"}`}
      title={pier.advice ?? `Ver ${pier.pier}`}>
      <span className="home-card-head">
        <b className="home-card-name">{pier.pier}</b>
        <span className="home-card-status">{ok ? "✓ Cumple" : "✕ Revisar"}</span>
      </span>
      <span className="home-card-kg"><b>{num(pier.steel_total_kg, 0)}</b> kg</span>
      <span className="home-card-layout">{layoutLine(pier)}</span>
      <DcBar dc={maxDc(pier)} />
    </button>
  );
}

/** Side drawer of one wall: its groups, the wall in 3D, the interaction diagram and the way into the review flow. */
function WallDrawer({ pier, request, engine, onOpen, onClose }: {
  pier: EtabsPier; request: EtabsDesignRequest; engine: HomeEngine; onOpen: (t: OpenTarget) => void; onClose: () => void;
}) {
  const groups = pier.groups;
  const firstFound = Math.max(0, groups.findIndex((g) => g.found && g.section));
  const [index, setIndex] = useState(firstFound);
  const [axis, setAxis] = useState<"strong" | "weak">("strong");
  const [loaded, setLoaded] = useState<{ wall: Wall; analysis: Analysis } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const group = groups[index] as EtabsGroup | undefined;

  useEffect(() => {
    setLoaded(null);
    setFailed(null);
    if (!group?.found || !group.section) return;
    let live = true;
    const sign: Sign = (Object.keys(group.max_demand_capacity)[0] as Sign | undefined) ?? "as_exported";
    engine.loadWall(group.section, sign).then(
      (r) => { if (live) setLoaded(r); },
      (e) => { if (live) setFailed(asText(e)); },
    );
    return () => { live = false; };
  }, [engine, group]);

  const rows = loaded?.analysis.checks ?? [];
  const governing = rows.length ? rows.reduce((best, c, i, all) => (dcOf(c) > dcOf(all[best]) ? i : best), 0) : null;

  return (
    <aside className="home-drawer" role="dialog" aria-label={`Placa ${pier.pier}`}>
      <header className="home-drawer-head">
        <h2>{pier.pier}</h2>
        <span className={pierOk(pier) ? "ok" : "bad"}>{pierOk(pier) ? "✓ Cumple" : "✕ Revisar"}</span>
        <button type="button" className="icon-btn" aria-label="Cerrar" onClick={onClose}><Ico name="close" /></button>
      </header>

      <ul className="home-groups" aria-label="Grupos de pisos">
        {groups.map((g, i) => (
          <li key={g.stories.join("+")}>
            <button type="button" aria-pressed={i === index} data-state={groupOk(g) ? "pass" : "fail"} onClick={() => setIndex(i)}
              title={g.found ? undefined : (g.reason ?? "ningún armado cumple")}>
              <span>{groupName(g)}</span>
              <span className="mono">{g.found ? `${num(g.steel?.total_kg ?? 0, 0)} kg` : "sin armado"}</span>
            </button>
          </li>
        ))}
      </ul>

      {group && (
        <p className="home-drawer-line">
          {group.layout ? `núcleos ${group.layout.core_bar}@${group.layout.core_spacing} · alma ${group.layout.web_bar}@${group.layout.web_spacing}` : (group.reason ?? "sin armado")}
        </p>
      )}

      <div className="home-drawer-view">
        {failed && <p className="error" role="alert">{failed}</p>}
        {!failed && group?.found && !loaded && <p className="muted" role="status">Cargando…</p>}
        {loaded && (
          <>
            <Wall3D wall={loaded.wall} state={governing !== null ? rows[governing].state ?? null : null} height={220} />
            <div className="segmented small" role="group" aria-label="Eje">
              <button type="button" aria-pressed={axis === "strong"} onClick={() => setAxis("strong")}>M3</button>
              <button type="button" aria-pressed={axis === "weak"} onClick={() => setAxis("weak")}>M2</button>
            </div>
            <InteractionChart diagram={loaded.analysis[axis]} rows={rows} axis={axis} selected={governing} />
          </>
        )}
      </div>

      <footer className="home-drawer-foot">
        <button type="button" className="primary" disabled={!group?.section}
          onClick={() => group?.section && onOpen({ section: group.section, pier, group, request })}>Abrir en detalle</button>
      </footer>
    </aside>
  );
}

// ---- the home screen ----

/** Home: ETABS status, the few values that matter, one button to design the building, and its results as cards.
 * The numbers come from the engine through the `placaia` command line; this screen only asks and shows. */
export function HomeStep({ desktop, engine, onDesigned, onOpen, onShow3D, onZapatas, onAdvanced, agent }: {
  desktop: boolean;
  /** Filled with what the chat agent may do on this screen (read ETABS, design with these values, the design shown). */
  agent?: { current: HomeAgentBridge | null };
  engine: HomeEngine;
  /** Called with the output folder after a design finishes, so the 3D model can read it. */
  onDesigned: (outDir: string) => void;
  /** A group opened in the review flow. */
  onOpen: (target: OpenTarget) => void;
  /** Open the 3D model on the folder just designed. */
  onShow3D: (outDir: string) => void;
  onZapatas: () => void;
  onAdvanced: () => void;
}) {
  const [model, setModel] = useState<EtabsStatus | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [r, setR] = useState("");
  const [factor, setFactor] = useState("");
  const [criterio, setCriterio] = useState<Criterio>("ingeniero");
  const [combos, setCombos] = useState<string[]>([]);
  const [seismic, setSeismic] = useState<string[]>([]);
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<{ design: EtabsDesign; request: EtabsDesignRequest; secs: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [avisosOpen, setAvisosOpen] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const loadedModel = useRef<string | null>(null);
  const modelRef = useRef<EtabsStatus | null>(null);
  const resultRef = useRef<{ design: EtabsDesign; request: EtabsDesignRequest } | null>(null); // the design on screen, for the chat agent
  const touched = useRef(new Set<string>());
  const touch = (f: string) => touched.current.add(f);

  const read = useCallback(async () => {
    setReading(true);
    setReadError(null);
    try {
      const s = await engine.status();
      let last: LastUsed | null = null;
      try { last = s.model ? await engine.lastUsed(s.model) : null; } catch { last = null; }
      const fresh = loadedModel.current !== s.model;
      if (fresh) {
        loadedModel.current = s.model;
        touched.current = new Set();
        setResult(null); setPicked(null); setAvisosOpen(false);
      }
      const sg = s.suggested ?? null;
      const known = new Set(s.combos);
      if (!touched.current.has("combos")) setCombos(sg ? sg.combos.filter((c) => c.selected && known.has(c.name)).map((c) => c.name) : []);
      if (!touched.current.has("seismic")) setSeismic(sg ? sg.seismic_cases.map((c) => c.name) : []);
      if (!touched.current.has("folder")) setFolder(sg?.out_dir ?? null);
      if (!touched.current.has("r")) setR(last?.r ? String(last.r) : "");
      if (!touched.current.has("factor")) setFactor(last?.drift_factor ? String(last.drift_factor) : "");
      modelRef.current = s;
      setModel(s);
    } catch (e) {
      modelRef.current = null;
      setModel(null);
      setReadError(asText(e));
    } finally {
      setReading(false);
    }
  }, [engine]);

  useEffect(() => { void read(); }, [read]); // ETABS is read as soon as the app opens
  useEffect(() => { resultRef.current = result ? { design: result.design, request: result.request } : null; }, [result]);
  useEffect(() => { // refreshed on every render so the agent always sees the current values
    if (!agent) return;
    agent.current = {
      read: async () => { await read(); await new Promise((done) => setTimeout(done, 0)); return modelRef.current; }, // lets React commit the new values first
      status: () => modelRef.current,
      values: () => ({ r: rNum >= 1 ? rNum : null, driftFactor: factorNum > 0 ? factorNum : null, criterio, combos, seismic, folder, blocker }),
      current: () => resultRef.current,
      run: (over) => run(over),
    };
    return () => { agent.current = null; };
  });

  useEffect(() => {
    if (!busy) return;
    const t0 = Date.now();
    setElapsed(0);
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, [busy]);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 9000);
    return () => clearTimeout(id);
  }, [toast]);

  const rNum = toNum(r);
  const factorNum = toNum(factor);
  const blockerFor = (rv: number, fv: number): string | null => !desktop ? "Disponible en la app de escritorio"
    : !model ? "Abre un modelo en ETABS"
    : !model.analysed ? "Ejecuta el análisis en ETABS"
    : !(rv >= 1) ? "Falta R"
    : !(fv > 0) ? "Falta el factor de δu"
    : combos.length === 0 ? "Sin combinaciones: elígelas en Avanzado"
    : seismic.length === 0 ? "Sin casos sísmicos: indícalos en Avanzado"
    : !folder ? "Elige la carpeta de salida"
    : null;
  const blocker = blockerFor(rNum, factorNum);

  /** `over`: values the chat agent was given by the engineer; they also fill the fields so the screen shows what ran. */
  const run = async (over?: DesignOverrides): Promise<DesignOutcome> => {
    const rUse = over?.r ?? rNum;
    const factorUse = over?.drift_factor ?? factorNum;
    const criterioUse = over?.criterio ?? criterio;
    const why = blockerFor(rUse, factorUse);
    if (why || busy || !model) return { ok: false, error: why ?? (busy ? "Ya hay un diseño en curso." : "Abre un modelo en ETABS") };
    if (over?.r !== undefined) { touch("r"); setR(String(over.r)); }
    if (over?.drift_factor !== undefined) { touch("factor"); setFactor(String(over.drift_factor)); }
    if (over?.criterio !== undefined) setCriterio(over.criterio);
    const request: EtabsDesignRequest = {
      pier: null, r: rUse, drift_factor: factorUse,
      combos: model.combos.filter((c) => combos.includes(c)), seismic, signs: [], mua_at: "base", criterio: criterioUse, redundante: false,
      out_dir: folder ?? "",
    };
    setBusy(true);
    setError(null);
    setResult(null);
    setPicked(null);
    setAvisosOpen(false);
    const t0 = Date.now();
    try {
      const design = await engine.design(request);
      resultRef.current = { design, request };
      setResult({ design, request, secs: Math.max(1, Math.round((Date.now() - t0) / 1000)) });
      if (model.model) engine.saveLastUsed(model.model, { r: request.r, drift_factor: request.drift_factor }).catch(() => {});
      onDesigned(request.out_dir);
      return { ok: true, design, request };
    } catch (e) {
      setError(asText(e));
      return { ok: false, error: asText(e) };
    } finally {
      setBusy(false);
    }
  };

  const chooseFolder = async () => {
    try {
      const path = await engine.pickFolder();
      if (path) { touch("folder"); setFolder(path); }
    } catch (e) {
      setError(asText(e));
    }
  };

  // ---- actions on the design ----
  const say = (kind: "ok" | "error", text: string) => setToast({ kind, text });
  const act = async (name: string, work: () => Promise<void>) => {
    setWorking(name);
    try { await work(); } catch (e) { say("error", asText(e)); } finally { setWorking(null); }
  };
  const outDir = result?.request.out_dir ?? "";

  const drawCad = () => act("cad", async () => {
    const sections = sectionsOf(result!.design);
    if (sections.length === 0) throw new Error("No hay grupos con armado para dibujar.");
    const o = await engine.autocadDrawDraft(sections);
    say("ok", `${o.message}${o.warning ? ` ${o.warning}` : ""}`);
  });

  const exportIfc = () => act("ifc", async () => {
    const out = await engine.pickIfcPath("edificio.ifc");
    if (!out) return;
    let withContext = true;
    let r: IfcExport;
    try {
      r = await engine.exportIfc(outDir, out, true);
    } catch {
      withContext = false; // no ETABS geometry saved next to the design: only the walls
      r = await engine.exportIfc(outDir, out);
    }
    const extra = withContext && (r.columns || r.beams || r.slabs) ? ` + ${r.columns ?? 0} columnas, ${r.beams ?? 0} vigas, ${r.slabs ?? 0} losas` : "";
    say("ok", `IFC guardado en ${r.path}: ${r.walls} muros, ${r.bars} barras${extra}.`);
  });

  const showDiagrams = () => act("diagrams", async () => {
    await engine.openPage(await engine.diagrams(outDir));
  });

  const piers = result?.design.piers ?? [];
  const okCount = piers.filter(pierOk).length;
  const avisos = useMemo(() => (result ? avisosOf(result.design) : []), [result]);
  const pickedPier = piers.find((p) => p.pier === picked) ?? null;
  const designed = result !== null;
  const needsDesign = "Diseña el edificio primero";

  const pill = reading ? { kind: "wait", text: "Leyendo ETABS…" }
    : model ? { kind: model.analysed ? "ok" : "warn", text: `ETABS: ${baseName(model.model)} · ${model.analysed ? "analizado" : "sin analizar"}` }
    : { kind: "off", text: "ETABS no abierto" };

  return (
    <section className="home" aria-label="Inicio">
      <header className="home-bar">
        <div className="brand">Placa<span>IA</span></div>
        <span className="home-pill" data-kind={pill.kind} role="status" title={readError ?? undefined}>
          <span className="home-pill-dot" />{pill.text}
          <button type="button" className="icon-btn" aria-label="Reintentar" title="Reintentar" disabled={reading} onClick={() => void read()}><Ico name="retry" /></button>
        </span>
        <button type="button" className="home-advanced" onClick={onAdvanced} title="Flujo paso a paso: archivos, signo, verificación, aprobación"><Ico name="advanced" />Avanzado</button>
      </header>

      <div className="home-params" aria-label="Valores del diseño">
        <label className="chip" data-missing={!(rNum >= 1)} title="R: coeficiente de reducción sísmica (recordado de este modelo)">
          R
          <input type="number" min="1" step="any" inputMode="decimal" aria-label="R" value={r} placeholder="-" onChange={(e) => { touch("r"); setR(e.target.value); }} />
        </label>
        <label className="chip" data-missing={!(factorNum > 0)} title="Factor de δu: δu = factor × desplazamiento elástico (recordado de este modelo)">
          δu ×
          <input type="number" min="0" step="any" inputMode="decimal" aria-label="Factor de δu" value={factor} placeholder="-" onChange={(e) => { touch("factor"); setFactor(e.target.value); }} />
        </label>
        <label className="chip" title="Criterio de diseño">
          <select aria-label="Criterio de diseño" value={criterio} onChange={(e) => setCriterio(e.target.value as Criterio)}>
            {(Object.keys(CRITERIO_LABEL) as Criterio[]).map((c) => <option key={c} value={c}>{CRITERIO_LABEL[c]}</option>)}
          </select>
        </label>
        {model && (
          <>
            <span className="chip chip-static" title={`Combinaciones: ${combos.join(", ") || "ninguna"}`}>{combos.length} comb.</span>
            <span className="chip chip-static" title={`Casos sísmicos: ${seismic.join(", ") || "ninguno"}`}>{seismic.length ? seismic.join(", ") : "sin sismo"}</span>
            <button type="button" className="chip chip-btn" data-missing={!folder} title={folder ?? "Elegir carpeta de salida"} onClick={chooseFolder}>
              {folder ? baseName(folder) : "carpeta…"}
            </button>
          </>
        )}
      </div>

      <div className="home-run">
        <button type="button" className="home-go" disabled={blocker !== null || busy} onClick={() => void run()}>
          {busy ? `Diseñando… ${elapsed} s` : "Diseñar edificio"}
        </button>
        {!busy && blocker && <span className="home-reason">{blocker}</span>}
        {busy && <span className="home-reason" role="status">Puede tardar unos minutos</span>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}

      {result && (
        <>
          <div className="home-summary" aria-label="Resumen">
            <span><b>{num(result.design.steel_total_kg, 0)}</b> kg de acero</span>
            <span className={okCount === piers.length ? "ok" : "bad"}><b>{okCount}/{piers.length}</b> placas cumplen</span>
            <span><b>{result.secs}</b> s</span>
            {avisos.length > 0 && (
              <button type="button" className="home-avisos-btn" aria-expanded={avisosOpen} onClick={() => setAvisosOpen((o) => !o)}>
                <Ico name="warn" />{avisos.length} {avisos.length === 1 ? "aviso" : "avisos"}
              </button>
            )}
          </div>
          {avisosOpen && (
            <ul className="home-avisos" aria-label="Avisos">
              {avisos.map((a) => (
                <li key={a.key}>
                  <span className="aviso-tipo" data-tipo={a.tipo}>{TIPO_LABEL[a.tipo]}</span>
                  <b className="mono">{a.titulo}</b>
                  <span>{a.mensaje}{a.casos && a.casos > 1 ? ` · ${a.casos} casos` : ""}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="home-grid" aria-label="Placas diseñadas">
            {piers.map((p) => <WallCard key={p.pier} pier={p} onPick={() => setPicked(p.pier)} />)}
          </div>
        </>
      )}

      <div className="home-actions" role="group" aria-label="Acciones">
        <button type="button" disabled={!designed} title={designed ? "Edificio completo en 3D" : needsDesign} onClick={() => onShow3D(outDir)}><Ico name="cube" />Ver edificio 3D</button>
        <button type="button" disabled={!designed || working !== null} title={designed ? "Borrador sin aprobar de todos los grupos" : needsDesign} onClick={() => void drawCad()}>
          <Ico name="cad" />{working === "cad" ? "Dibujando…" : "Dibujar en AutoCAD"}
        </button>
        <button type="button" disabled={!designed || working !== null} title={designed ? "Edificio completo en IFC4 para Revit" : needsDesign} onClick={() => void exportIfc()}>
          <Ico name="ifc" />{working === "ifc" ? "Exportando…" : "Exportar Revit (IFC)"}
        </button>
        <button type="button" disabled={!designed || working !== null} title={designed ? "Diagramas de interacción de cada grupo" : needsDesign} onClick={() => void showDiagrams()}>
          <Ico name="chart" />{working === "diagrams" ? "Generando…" : "Diagramas"}
        </button>
        <button type="button" onClick={onZapatas} title="Programa de zapatas"><Ico name="footing" />Zapatas</button>
      </div>

      {toast && (
        <div className="home-toast" data-kind={toast.kind} role={toast.kind === "error" ? "alert" : "status"}>
          <span>{toast.text}</span>
          <button type="button" className="icon-btn" aria-label="Cerrar aviso" onClick={() => setToast(null)}><Ico name="close" /></button>
        </div>
      )}

      {pickedPier && result && (
        <WallDrawer key={pickedPier.pier} pier={pickedPier} request={result.request} engine={engine} onOpen={onOpen} onClose={() => setPicked(null)} />
      )}
    </section>
  );
}
