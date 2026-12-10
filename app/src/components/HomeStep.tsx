import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { DesignOutcome, DesignOverrides, HomeAgentBridge } from "../buildingAgent";
import { budgetOf, DEFAULT_PRECIOS, PRECIO_FUENTES, quantitiesOf, soles } from "../budget";
import type { IfcExport } from "../model3d/types";
import type {
  Analysis, AutocadOutcome, Criterio, CriterioAdvertencia, EtabsDesign, EtabsDesignRequest, EtabsGroup, EtabsPier, EtabsStatus,
  LastUsed, Precios, SavedDesign, Sign, Wall,
} from "../types";
import { AboutModal } from "./AboutModal";
import { dcOf } from "../types";
import { basementOptions, driftFactorOf, factorLabel, isRegularity, REGULARITY_LABEL, regularityOfFactor, type Regularity } from "../designInputs";
import { CRITERIO_LABEL } from "./CriterioNote";
import type { OpenTarget } from "./EtabsStep";
import { InteractionChart } from "./InteractionChart";
import { Wall3D } from "./Wall3D";
import type { ZapatasPhase } from "./ZapatasStep";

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
  /** Write the interaction diagrams of the design folder; resolves to the index page. */
  diagrams: (dir: string) => Promise<string>;
  /** The last design read back from its folder, without running anything (null: there is none). */
  savedDesign: () => Promise<SavedDesign | null>;
  /** Open a file of the design folder with the system's program, or show it in the file manager. */
  openFile: (dir: string, path: string, reveal?: boolean) => Promise<void>;
  /** Unit prices of the budget card, remembered between sessions. */
  precios: () => Promise<Precios>;
  savePrecios: (precios: Precios) => Promise<void>;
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

type Icon = "retry" | "info" | "cube" | "cad" | "ifc" | "chart" | "footing" | "close" | "warn" | "advanced";
const PATHS: Record<Icon, ReactNode> = {
  info: <path d="M12 11v6m0-9.5v.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z" />,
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
      <span className="home-card-kg"><b>{num(pier.steel_total_kg, 0)}</b> kg{pier.delta_u_cm !== null && <span className="muted"> · δu {num(pier.delta_u_cm, 2)} cm</span>}</span>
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
        {(pier.hm_m !== null || pier.delta_u_cm !== null) && (
          <span className="muted mono" title="Altura desde la base del muro y desplazamiento de diseño">
            {pier.hm_m !== null && `hm ${num(pier.hm_m, 2)} m`}{pier.hm_m !== null && pier.delta_u_cm !== null && " · "}{pier.delta_u_cm !== null && `δu ${num(pier.delta_u_cm, 2)} cm`}
          </span>
        )}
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

// ---- budget ----

/** Budget of the design from its quantities and editable unit prices (remembered). Only multiplies what the engine reported. */
function BudgetCard({ design, engine }: { design: EtabsDesign; engine: HomeEngine }) {
  const [prices, setPrices] = useState<Precios>(DEFAULT_PRECIOS);
  const [text, setText] = useState({ acero: String(DEFAULT_PRECIOS.acero), concreto: String(DEFAULT_PRECIOS.concreto), bombeo: String(DEFAULT_PRECIOS.bombeo) });

  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => engine.precios()).then(
      (p) => { if (live) { setPrices(p); setText({ acero: String(p.acero), concreto: String(p.concreto), bombeo: String(p.bombeo) }); } },
      () => {},
    );
    return () => { live = false; };
  }, [engine]);

  const change = (next: Precios) => {
    setPrices(next);
    Promise.resolve().then(() => engine.savePrecios(next)).catch(() => {});
  };
  const edit = (key: "acero" | "concreto" | "bombeo", value: string) => {
    setText((t) => ({ ...t, [key]: value }));
    const n = toNum(value);
    if (Number.isFinite(n) && n >= 0) change({ ...prices, [key]: n });
  };

  const q = useMemo(() => quantitiesOf(design), [design]);
  const b = budgetOf(q, prices);
  const price = (key: "acero" | "concreto" | "bombeo", label: string, unit: string, disabled = false) => (
    <label className="chip budget-price" title={PRECIO_FUENTES[key]}>
      S/
      <input type="number" min="0" step="any" inputMode="decimal" aria-label={label} value={text[key]} disabled={disabled} onChange={(e) => edit(key, e.target.value)} />
      <span className="muted">{unit}</span>
    </label>
  );
  const volume = q.concreteM3 === null ? "-" : `${num(q.concreteM3, 1)} m³`;

  return (
    <section className="home-budget" aria-label="Presupuesto">
      <h2>Presupuesto</h2>
      <div className="budget-lines">
        <div className="budget-line">
          <span className="budget-what">Acero</span>
          <span className="mono budget-qty">{num(q.steelKg, 0)} kg</span>
          {price("acero", "Precio del acero (S/ por kg)", "/ kg")}
          <b className="mono budget-sub" aria-label="Subtotal acero">{soles(b.steel)}</b>
        </div>
        <div className="budget-line">
          <span className="budget-what">Concreto f'c 280</span>
          <span className="mono budget-qty">{volume}</span>
          {price("concreto", "Precio del concreto (S/ por m³)", "/ m³")}
          <b className="mono budget-sub" aria-label="Subtotal concreto">{b.concrete === null ? "-" : soles(b.concrete)}</b>
        </div>
        <div className="budget-line">
          <label className="budget-what budget-toggle" title={PRECIO_FUENTES.bombeo}>
            <input type="checkbox" aria-label="Incluir bombeo" checked={prices.bombeo_on} onChange={(e) => change({ ...prices, bombeo_on: e.target.checked })} /> Bombeo
          </label>
          <span className="mono budget-qty">{volume}</span>
          {price("bombeo", "Precio del bombeo (S/ por m³)", "/ m³", !prices.bombeo_on)}
          <b className="mono budget-sub" aria-label="Subtotal bombeo">{prices.bombeo_on ? soles(b.pump) : "-"}</b>
        </div>
      </div>
      <div className="budget-total"><span>Total</span><b className="mono" aria-label="Total del presupuesto">{soles(b.total)}</b></div>
      <p className="budget-note" title={`${PRECIO_FUENTES.acero}\n${PRECIO_FUENTES.concreto}`}>Precios referenciales 2026 (material, con IGV); edítalos</p>
    </section>
  );
}

// ---- the home screen ----

interface Shown {
  design: EtabsDesign;
  outDir: string;
  /** null when read from disk: built from the form when a wall is opened. */
  request: EtabsDesignRequest | null;
  secs: number | null;
  /** Modification time of the file it was read from (null: designed in this session). */
  savedAt: number | null;
  /** Files already in the folder; null: not generated for this design yet. */
  files: { diagrams: string | null; ifc: string | null; dxf: string | null };
}

const IFC_NAME = "edificio_completo.ifc";
const joinPath = (dir: string, name: string) => `${dir.replace(/[\\/]+$/, "")}${dir.includes("\\") ? "\\" : "/"}${name}`;
const timeOf = (ms: number) => new Date(ms).toLocaleString("es-PE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const ZAPATAS_TITLE: Record<ZapatasPhase, string> = { up: "Zapatas listo", starting: "Zapatas iniciando…", checking: "Zapatas iniciando…", down: "Zapatas sin iniciar" };

/** Home: ETABS status, the few values that matter, one button to design the building, and its results as cards.
 * The last design is read from its folder as soon as the app opens; every action reuses the files already there.
 * The numbers come from the engine through the `placaia` command line; this screen only asks and shows. */
export function HomeStep({ desktop, engine, zapatas = "checking", onDesigned, onOpen, onShow3D, onZapatas, onAdvanced, agent, onModel }: {
  desktop: boolean;
  /** Filled with what the chat agent may do on this screen (read ETABS, design with these values, the design shown). */
  agent?: { current: HomeAgentBridge | null };
  /** The ETABS model file read at startup, so other views (zapatas) can open it too. */
  onModel?: (model: string) => void;
  engine: HomeEngine;
  /** State of the footing program, started in the background at app start. */
  zapatas?: ZapatasPhase;
  /** Called with the output folder after a design finishes (or is read back), so the 3D model can read it. */
  onDesigned: (outDir: string) => void;
  /** A group opened in the review flow. */
  onOpen: (target: OpenTarget) => void;
  /** Open the 3D model on the design folder. */
  onShow3D: (outDir: string) => void;
  onZapatas: () => void;
  onAdvanced: () => void;
}) {
  const [model, setModel] = useState<EtabsStatus | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [r, setR] = useState("");
  const [regularity, setRegularity] = useState<Regularity | "">("");
  const [basements, setBasements] = useState(""); // "": not chosen yet
  const [criterio, setCriterio] = useState<Criterio>("ingeniero");
  const [combos, setCombos] = useState<string[]>([]);
  const [seismic, setSeismic] = useState<string[]>([]);
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<Shown | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [avisosOpen, setAvisosOpen] = useState(false);
  const [about, setAbout] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "error"; text: string; action?: { label: string; run: () => void } } | null>(null);
  const loadedModel = useRef<string | null | undefined>(undefined); // undefined: ETABS not read yet
  const modelRef = useRef<EtabsStatus | null>(null);
  const shownRef = useRef<Shown | null>(null); // the design on screen, for the chat agent
  const touched = useRef(new Set<string>());
  const touch = (f: string) => touched.current.add(f);

  const read = useCallback(async () => {
    setReading(true);
    setReadError(null);
    try {
      const s = await engine.status();
      if (s.model) onModel?.(s.model);
      let last: LastUsed | null = null;
      try { last = s.model ? await engine.lastUsed(s.model) : null; } catch { last = null; }
      const fresh = loadedModel.current !== s.model;
      if (fresh) {
        const another = loadedModel.current !== undefined; // a different model than the one read before: its results no longer apply
        loadedModel.current = s.model;
        touched.current = new Set();
        if (another) { setResult(null); setPicked(null); setAvisosOpen(false); }
      }
      const sg = s.suggested ?? null;
      const known = new Set(s.combos);
      if (!touched.current.has("combos")) setCombos(sg ? sg.combos.filter((c) => c.selected && known.has(c.name)).map((c) => c.name) : []);
      if (!touched.current.has("seismic")) setSeismic(sg ? sg.seismic_cases.map((c) => c.name) : []);
      if (!touched.current.has("folder")) setFolder(sg?.out_dir ?? null);
      if (!touched.current.has("r")) setR(last?.r ? String(last.r) : "");
      if (!touched.current.has("regularity")) {
        // files saved before the selector only have the factor: it says which regularity it was
        const known = isRegularity(last?.regularity) ? last.regularity : last?.r && last.drift_factor ? regularityOfFactor(last.r, last.drift_factor) : null;
        setRegularity(known ?? "");
      }
      if (!touched.current.has("basements")) {
        const n = last?.basements;
        setBasements(typeof n === "number" && Number.isInteger(n) && n >= 0 && n < Math.max(1, s.stories.length) ? String(n) : "");
      }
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
  useEffect(() => { shownRef.current = result; }, [result]);
  useEffect(() => { // refreshed on every render so the agent always sees the current values
    if (!agent) return;
    agent.current = {
      read: async () => { await read(); await new Promise((done) => setTimeout(done, 0)); return modelRef.current; }, // lets React commit the new values first
      status: () => modelRef.current,
      values: () => ({ r: rNum >= 1 ? rNum : null, driftFactor: factorNum, regularity, basements: basementsNum, criterio, combos, seismic, folder, blocker }),
      current: () => (shownRef.current ? { design: shownRef.current.design, request: requestFor(shownRef.current) } : null),
      run: (over) => run(over),
      files: () => shownRef.current?.files ?? { diagrams: null, ifc: null, dxf: null },
      setFiles: (patch) => { if (shownRef.current) shownRef.current = { ...shownRef.current, files: { ...shownRef.current.files, ...patch } }; setFiles(patch); },
    };
    return () => { agent.current = null; };
  });

  // The last design is shown at once, read from its folder: no ETABS and no design run needed.
  useEffect(() => {
    if (!desktop) return;
    let live = true;
    Promise.resolve().then(() => engine.savedDesign()).then(
      (s) => {
        if (!live || !s) return;
        const outDir = s.design.out_dir;
        setResult((cur) => cur ?? { design: s.design, outDir, request: null, secs: null, savedAt: s.modified_ms ?? Date.now(), files: { diagrams: s.diagrams, ifc: s.ifc, dxf: s.dxf } });
        onDesigned(outDir);
      },
      () => {}, // nothing saved, or unreadable: the home simply starts empty
    );
    return () => { live = false; };
    // read once, when the app opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desktop, engine]);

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
  const factorNum = driftFactorOf(rNum, regularity); // δu = 0.75 R (regular) or 0.85 R (irregular) times the elastic displacement
  const basementsNum = basements === "" ? null : Number(basements);
  const storyCount = model?.stories.length ?? 0;
  const blockerFor = (rv: number, fv: number | null, bv: number | null): string | null => !desktop ? "Disponible en la app de escritorio"
    : !model ? "Abre un modelo en ETABS"
    : !model.analysed ? "Ejecuta el análisis en ETABS"
    : !(rv >= 1) ? "Falta R"
    : !(fv !== null && fv > 0) ? "Indique si el edificio es regular"
    : bv === null ? "Indique el número de sótanos"
    : combos.length === 0 ? "Sin combinaciones: elígelas en Avanzado"
    : seismic.length === 0 ? "Sin casos sísmicos: indícalos en Avanzado"
    : !folder ? "Elige la carpeta de salida"
    : null;
  const blocker = blockerFor(rNum, factorNum, basementsNum);

  /** `over`: values the chat agent was given by the engineer; they also fill the fields so the screen shows what ran. */
  const run = async (over?: DesignOverrides): Promise<DesignOutcome> => {
    const rUse = over?.r ?? rNum;
    const factorUse = over?.drift_factor ?? driftFactorOf(rUse, regularity);
    const basementsUse = over?.basements ?? basementsNum;
    const criterioUse = over?.criterio ?? criterio;
    const why = blockerFor(rUse, factorUse, basementsUse);
    if (why || busy || !model) return { ok: false, error: why ?? (busy ? "Ya hay un diseño en curso." : "Abre un modelo en ETABS") };
    if (over?.r !== undefined) { touch("r"); setR(String(over.r)); }
    if (over?.drift_factor !== undefined) { // the chat gives the factor: the selector shows which regularity it stands for, if any
      const g = regularityOfFactor(rUse, over.drift_factor);
      if (g) { touch("regularity"); setRegularity(g); }
    }
    if (over?.basements !== undefined) { touch("basements"); setBasements(String(over.basements)); }
    if (over?.criterio !== undefined) setCriterio(over.criterio);
    const request: EtabsDesignRequest = {
      pier: null, r: rUse, drift_factor: factorUse ?? 0,
      combos: model.combos.filter((c) => combos.includes(c)), seismic, signs: [], mua_at: "base", criterio: criterioUse, redundante: false,
      basements: basementsUse ?? 0, out_dir: folder ?? "",
    };
    setBusy(true);
    setError(null);
    setPicked(null);
    setAvisosOpen(false);
    const t0 = Date.now();
    try {
      const design = await engine.design(request);
      // the files left from an earlier design are stale now: they are generated again on demand
      const shown: Shown = { design, outDir: request.out_dir, request, secs: Math.max(1, Math.round((Date.now() - t0) / 1000)), savedAt: null, files: { diagrams: null, ifc: null, dxf: null } };
      shownRef.current = shown;
      setResult(shown);
      if (model.model) {
        const g = regularityOfFactor(request.r, request.drift_factor) ?? (regularity || null);
        engine.saveLastUsed(model.model, { r: request.r, drift_factor: request.drift_factor, regularity: g, basements: request.basements ?? 0 }).catch(() => {});
      }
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
  const say = (kind: "ok" | "error", text: string, action?: { label: string; run: () => void }) => setToast({ kind, text, action });
  const act = async (name: string, work: () => Promise<void>) => {
    setWorking(name);
    try { await work(); } catch (e) { say("error", asText(e)); } finally { setWorking(null); }
  };
  const outDir = result?.outDir ?? "";
  const files = result?.files ?? { diagrams: null, ifc: null, dxf: null };
  const setFiles = (patch: Partial<Shown["files"]>) => setResult((cur) => (cur ? { ...cur, files: { ...cur.files, ...patch } } : cur));

  const openDxf = async (path: string) => {
    try {
      await engine.openFile(outDir, path);
    } catch (e) {
      if (files.dxf && files.dxf !== path) await engine.openFile(outDir, files.dxf).catch((e2) => say("error", asText(e2)));
      else say("error", asText(e));
    }
  };

  const drawCad = () => act("cad", async () => {
    const sections = sectionsOf(result!.design);
    if (sections.length === 0) throw new Error("No hay grupos con armado para dibujar.");
    let o: AutocadOutcome;
    try {
      o = await engine.autocadDrawDraft(sections);
    } catch (e) {
      if (files.dxf) { // AutoCAD is not usable: the DXF already generated is the way out
        const dxf = files.dxf;
        say("error", `${asText(e)} Ya existe el DXF: ${baseName(dxf)}`, { label: "Abrir DXF", run: () => void openDxf(dxf) });
        return;
      }
      throw e;
    }
    const dxf = o.mode === "dxf" ? (o.dxf ?? files.dxf) : null;
    if (dxf) setFiles({ dxf });
    say("ok", `${o.message}${o.warning ? ` ${o.warning}` : ""}`, dxf ? { label: "Abrir DXF", run: () => void openDxf(dxf) } : undefined);
  });

  /** Writes the building IFC into the design folder (with the ETABS geometry when it is saved there) and shows it. */
  const exportIfc = async () => {
    const out = joinPath(outDir, IFC_NAME);
    let withContext = true;
    let r: IfcExport;
    try {
      r = await engine.exportIfc(outDir, out, true);
    } catch {
      withContext = false; // no ETABS geometry saved next to the design: only the walls
      r = await engine.exportIfc(outDir, out);
    }
    const written = r.path || out;
    setFiles({ ifc: written });
    const extra = withContext && (r.columns || r.beams || r.slabs) ? ` + ${r.columns ?? 0} columnas, ${r.beams ?? 0} vigas, ${r.slabs ?? 0} losas` : "";
    say("ok", `IFC guardado en ${written}: ${r.walls} muros, ${r.bars} barras${extra}.`);
    await engine.openFile(outDir, written, true).catch(() => {});
  };

  /** The IFC already in the folder is shown as it is; it is only written when there is none. */
  const showIfc = () => act("ifc", async () => {
    if (files.ifc) await engine.openFile(outDir, files.ifc, true);
    else await exportIfc();
  });
  const regenerateIfc = () => act("ifc", exportIfc);

  const showDiagrams = () => act("diagrams", async () => {
    let page = files.diagrams;
    if (!page) {
      page = await engine.diagrams(outDir);
      setFiles({ diagrams: page });
    }
    await engine.openFile(outDir, page);
  });

  const piers = result?.design.piers ?? [];
  const okCount = piers.filter(pierOk).length;
  const avisos = useMemo(() => (result ? avisosOf(result.design) : []), [result]);
  const pickedPier = piers.find((p) => p.pier === picked) ?? null;
  const designed = result !== null;
  const needsDesign = "Diseña el edificio primero";
  const requestFor = (res: Shown): EtabsDesignRequest => res.request ?? {
    pier: null, r: rNum >= 1 ? rNum : 0, drift_factor: factorNum ?? 0,
    combos, seismic, signs: [], mua_at: "base", criterio, redundante: false, basements: basementsNum ?? 0, out_dir: res.outDir,
  };

  const pill = reading ? { kind: "wait", text: "Leyendo ETABS…" }
    : model ? { kind: model.analysed ? "ok" : "warn", text: `ETABS: ${baseName(model.model)} · ${model.analysed ? "analizado" : "sin analizar"}` }
    : { kind: "off", text: "ETABS no abierto" };

  return (
    <section className="home" aria-label="Inicio">
      <header className="home-bar">
        <div className="brand">PIRQA</div>
        <span className="home-pill" data-kind={pill.kind} role="status" title={readError ?? undefined}>
          <span className="home-pill-dot" />{pill.text}
          <button type="button" className="icon-btn" aria-label="Reintentar" title="Reintentar" disabled={reading} onClick={() => void read()}><Ico name="retry" /></button>
        </span>
        <button type="button" className="icon-btn home-about" aria-label="Acerca de" title="Acerca de PlacaIA" onClick={() => setAbout(true)}><Ico name="info" /></button>
      </header>

      <div className="home-params" aria-label="Valores del diseño">
        <label className="chip" data-missing={!(rNum >= 1)} title="R: coeficiente de reducción sísmica (recordado de este modelo)">
          R
          <input type="number" min="1" step="any" inputMode="decimal" aria-label="R" value={r} placeholder="-" onChange={(e) => { touch("r"); setR(e.target.value); }} />
        </label>
        <label className="chip" data-missing={factorNum === null} title="Regularidad del edificio: fija el factor de δu (E.030 Art. 31): 0.75 R si es regular, 0.85 R si es irregular">
          δu
          <select aria-label="Regularidad del edificio" value={regularity} onChange={(e) => { touch("regularity"); setRegularity(isRegularity(e.target.value) ? e.target.value : ""); }}>
            <option value="" disabled>Regularidad…</option>
            {(Object.keys(REGULARITY_LABEL) as Regularity[]).map((g) => <option key={g} value={g}>{REGULARITY_LABEL[g]}</option>)}
          </select>
          {factorNum !== null && <span className="muted mono">{factorLabel(factorNum)}</span>}
        </label>
        {model && (
          <label className="chip" data-missing={basementsNum === null} title="Pisos más bajos que son sótanos: la base del muro es el primer piso sobre ellos y ahí no se revisa corte">
            Sótanos
            <select aria-label="Sótanos" value={basements} onChange={(e) => { touch("basements"); setBasements(e.target.value); }}>
              <option value="" disabled>Elegir…</option>
              {basementOptions(storyCount).map((n) => <option key={n} value={String(n)}>{n}</option>)}
            </select>
          </label>
        )}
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
          {busy ? `Diseñando… ${elapsed} s` : designed ? "Diseñar de nuevo" : "Diseñar edificio"}
        </button>
        {!busy && blocker && <span className="home-reason">{blocker}</span>}
        {busy && <span className="home-reason" role="status">Puede tardar unos minutos</span>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}

      {result && (
        <div className="home-summary" aria-label="Resumen">
          <span><b>{num(result.design.steel_total_kg, 0)}</b> kg de acero</span>
          <span className={okCount === piers.length ? "ok" : "bad"}><b>{okCount}/{piers.length}</b> placas cumplen</span>
          {result.savedAt !== null
            ? <span className="muted home-saved" title={result.outDir}>Último diseño · {timeOf(result.savedAt)}</span>
            : result.secs !== null && <span><b>{result.secs}</b> s</span>}
          {avisos.length > 0 && (
            <button type="button" className="home-avisos-btn" aria-expanded={avisosOpen} onClick={() => setAvisosOpen((o) => !o)}>
              <Ico name="warn" />{avisos.length} {avisos.length === 1 ? "aviso" : "avisos"}
            </button>
          )}
        </div>
      )}
      {result && avisosOpen && (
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

      <div className="home-actions" role="group" aria-label="Acciones">
        <button type="button" disabled={!designed} title={designed ? "Edificio completo en 3D" : needsDesign} onClick={() => onShow3D(outDir)}><Ico name="cube" />Ver edificio 3D</button>
        <button type="button" disabled={!designed || working !== null} title={designed ? "Borrador sin aprobar de todos los grupos" : needsDesign} onClick={() => void drawCad()}>
          <Ico name="cad" />{working === "cad" ? "Dibujando…" : "Dibujar en AutoCAD"}
        </button>
        <span className="home-action-split">
          <button type="button" disabled={!designed || working !== null} title={designed ? (files.ifc ? "Muestra el IFC ya generado" : "Edificio completo en IFC4 para Revit") : needsDesign} onClick={() => void showIfc()}>
            <Ico name="ifc" />{working === "ifc" ? "Exportando…" : "Exportar Revit (IFC)"}
          </button>
          {files.ifc && (
            <button type="button" className="home-regen" disabled={working !== null} aria-label="Regenerar IFC" title="Volver a generar el IFC con el diseño actual" onClick={() => void regenerateIfc()}>
              <Ico name="retry" />
            </button>
          )}
        </span>
        <button type="button" disabled={!designed || working !== null} title={designed ? "Diagramas de interacción de cada grupo" : needsDesign} onClick={() => void showDiagrams()}>
          <Ico name="chart" />{working === "diagrams" ? "Generando…" : "Diagramas"}
        </button>
        <button type="button" onClick={onZapatas} title={ZAPATAS_TITLE[zapatas]}>
          <Ico name="footing" />Zapatas<span className="state-dot" data-state={zapatas === "up" ? "up" : "wait"} aria-hidden="true" />
        </button>
      </div>

      {result && <BudgetCard design={result.design} engine={engine} />}

      {result && (
        <div className="home-grid" aria-label="Placas diseñadas">
          {piers.map((p) => <WallCard key={p.pier} pier={p} onPick={() => setPicked(p.pier)} />)}
        </div>
      )}

      {toast && (
        <div className="home-toast" data-kind={toast.kind} role={toast.kind === "error" ? "alert" : "status"}>
          <span>{toast.text}</span>
          {toast.action && <button type="button" className="link" onClick={toast.action.run}>{toast.action.label}</button>}
          <button type="button" className="icon-btn" aria-label="Cerrar aviso" onClick={() => setToast(null)}><Ico name="close" /></button>
        </div>
      )}

      <button type="button" className="home-corner" onClick={onAdvanced} title="Flujo paso a paso: archivos, signo, verificación, aprobación">Avanzado</button>

      {about && <AboutModal onClose={() => setAbout(false)} />}

      {pickedPier && result && (
        <WallDrawer key={pickedPier.pier} pier={pickedPier} request={requestFor(result)} engine={engine} onOpen={onOpen} onClose={() => setPicked(null)} />
      )}
    </section>
  );
}
