import { useEffect, useReducer, useRef, useState } from "react";
import { basementOptions, driftFactorOf, factorLabel, isRegularity, REGULARITY_LABEL, regularityOfFactor, type Regularity } from "../designInputs";
import { initialLive, reduceLive } from "../live";
import type { LaunchInfo, LiveEvent, LivePier, LivePierGroup, LiveRequest } from "../live";
import { LivePanel } from "./LivePanel";
import { DraftDraw } from "./DraftDraw";
import { SignAllPanel, signableGroups, type SignAllEngine } from "./SignAllPanel";
import { CRITERIO_LABEL, CRITERIO_NOTE, CriterioNote } from "./CriterioNote";
import type {
  CliInfo, Criterio, EtabsAlternative, EtabsDesign, EtabsDesignRequest, EtabsDisplacement, EtabsGroup, EtabsImproveRequest, EtabsImprovement,
  EtabsPier, EtabsStatus, LastUsed, MuaCriterion, SeismicCase, Sign, Suggested, SuggestedPier,
} from "../types";
import { ImproveCard } from "./ImproveCard";

/** What this step needs from the backend; the app wires it to the Rust commands. */
export interface EtabsEngine extends SignAllEngine {
  cliInfo: () => Promise<CliInfo>;
  setCli: (path: string | null) => Promise<CliInfo>;
  status: () => Promise<EtabsStatus>;
  displacement: (pier: string, cases: string[]) => Promise<EtabsDisplacement>;
  design: (request: EtabsDesignRequest) => Promise<EtabsDesign>;
  improve: (request: EtabsImproveRequest) => Promise<EtabsImprovement>;
  pickFolder: () => Promise<string | null>;
  /** R and the δu factor last designed with this model file, to offer back (to confirm). */
  lastUsed: (model: string) => Promise<LastUsed | null>;
  saveLastUsed: (model: string, used: LastUsed) => Promise<void>;
}

/** The live watcher, as this step sees it: the app wires it to the Rust commands and its events. */
export interface LiveEngine {
  /** Subscribe to the watcher's events; resolves to the function that unsubscribes. */
  listen: (onEvent: (event: LiveEvent) => void) => Promise<() => void>;
  start: (request: LiveRequest) => Promise<LaunchInfo>;
  stop: () => Promise<void>;
}

/** What the app assistant can do with the design on screen: it asks for the same improvement the "Mejorar" button runs. */
export interface EtabsBridge {
  /** Walls of the design in this session (empty before one was run). */
  piers: () => string[];
  improve: (pier: string) => Promise<EtabsImprovement>;
}

/** An alternative the engineer chose for a wall: the next improvement starts from it. */
interface InUse { label: string; mua_at: MuaCriterion | null; baseline: string | null }

/** `resultado_design.json` the CLI left for a wall: in the output folder for one wall, in the wall's own folder for all. */
function baselinePath(request: EtabsDesignRequest, pier: string) {
  const out = request.out_dir.replace(/[\\/]+$/, "");
  return request.pier ? `${out}/resultado_design.json` : `${out}/${pier}/resultado_design.json`;
}

/** A group the engineer wants to review in the verification flow, with what produced it. */
export interface OpenTarget { section: string; pier: EtabsPier; group?: EtabsGroup; request: EtabsDesignRequest }

const LIVE_INTERVAL_S = 10;

const ALL = "__all__";
const SIGN_LABEL: Record<Sign, string> = { as_exported: "Como ETABS", inverted: "Invertido" };
const MUA_NOTE: Record<MuaCriterion, string> = {
  base: "Base: el Mua de cada piso tal como lo entrega ETABS (lectura literal).",
  critical_max: "Máximo en el piso base: usa el mayor Mua del piso base (doble curvatura); es más conservador.",
};
const SOURCE_NOTE: Record<CliInfo["source"], string> = { env: "variable PLACAIA_CLI", setting: "guardada", path: "en el PATH" };

const num = (v: number, digits: number) => v.toLocaleString("es-PE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const asText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const names = (text: string) => text.split(",").map((s) => s.trim()).filter(Boolean);

/** D/C per sign. null means no capacity at some Pu (unbounded ratio): it fails, shown as ∞. */
export function Ratios({ values }: { values: Partial<Record<Sign, number | null>> }) {
  const entries = (Object.keys(SIGN_LABEL) as Sign[]).filter((s) => values[s] !== undefined);
  if (entries.length === 0) return <>-</>;
  return (
    <>
      {entries.map((s, i) => {
        const v = values[s];
        const fails = v === null || (v ?? 0) > 1;
        return (
          <span key={s} className={fails ? "bad" : undefined}>
            {i > 0 ? " · " : ""}{SIGN_LABEL[s]} {v === null ? "∞" : num(v ?? 0, 2)}
          </span>
        );
      })}
    </>
  );
}

const DETECTED = "Detectado de ETABS";
const LAST_USED_NOTE = "Último valor usado en este modelo: confirma que sigue vigente.";

const pierLabel = (name: string, p: SuggestedPier | undefined) =>
  !p ? name : `${name} · ${p.from_story === p.to_story ? p.from_story : `${p.from_story}-${p.to_story}`}`;

const caseLabel = (c: SeismicCase) => (c.direction ? `${c.name} (${c.direction})` : c.name);

/** One line about the spectrum behind a case; null when ETABS gave nothing to say. */
function spectrumNote(c: SeismicCase): string | null {
  const sp = c.spectrum;
  if (!sp) return null;
  if (sp.plateau_g === null) return `${c.name}: espectro «${sp.function}» (no es una función de usuario): revisa su Sa en ETABS.`;
  return `${c.name}: espectro de usuario «${sp.function}», meseta ${num(sp.plateau_g, 4)} g (máximo × factor de escala): compárala con ZUCS/R.`;
}

/** What still stops the engineer from designing, in the order of the form. */
function missingParts(f: {
  r: number; factor: number; rConfirmed: boolean; factorConfirmed: boolean; basements: boolean; combos: number; cases: number; folder: boolean;
}): string[] {
  const write = [f.r >= 1 ? null : "R"].filter(Boolean);
  const confirm = [f.r >= 1 && !f.rConfirmed ? "R" : null, f.factor > 0 && !f.factorConfirmed ? "la regularidad" : null].filter(Boolean);
  return [
    write.length ? `escribir ${write.join(" y ")}` : null,
    f.factor > 0 ? null : "indicar si el edificio es regular",
    f.basements ? null : "indicar el número de sótanos",
    confirm.length ? `confirmar ${confirm.join(" y ")}` : null,
    f.combos === 0 ? "elegir al menos una combinación" : null,
    f.cases === 0 ? "indicar los casos sísmicos" : null,
    f.folder ? null : "elegir la carpeta de salida",
  ].filter((x): x is string => x !== null);
}

function groupName(g: EtabsGroup) {
  return g.title ?? (g.stories.length > 1 ? `${g.stories[0]}-${g.stories[g.stories.length - 1]}` : (g.stories[0] ?? "-"));
}

function Results({ design, signs, engine, onOpen, onImprove, improving, improvements, inUse, onUse, onClose }: {
  design: EtabsDesign;
  signs: Sign[];
  engine: SignAllEngine;
  onOpen: (pier: EtabsPier, group: EtabsGroup) => void;
  onImprove: (pier: string) => void;
  improving: string | null;
  improvements: Record<string, EtabsImprovement>;
  inUse: Record<string, InUse>;
  onUse: (improvement: EtabsImprovement, alternative: EtabsAlternative) => void;
  onClose: (pier: string) => void;
}) {
  const [signing, setSigning] = useState<string | null>(null);
  const signingPier = design.piers.find((p) => p.pier === signing);
  return (
    <div className="etabs-results">
      <p className="etabs-summary">
        <b className={design.complete ? "ok" : "bad"}>{design.complete ? "Diseño completo" : "Revisar: hay grupos sin cumplir"}</b>
        {" · "}acero total <span className="mono">{num(design.steel_total_kg, 1)} kg</span> · SIN APROBAR: la firma es del ingeniero en el paso Aprobación.
      </p>
      {design.criterio && <CriterioNote block={design.criterio} />}
      <ul className="etabs-piers">
        {design.piers.map((p) => (
          <li key={p.pier}>
            <b>{p.pier}</b>
            {p.hm_m !== null && <> · hm <span className="mono">{num(p.hm_m, 2)} m</span></>}
            {p.delta_u_cm !== null && <> · δu <span className="mono">{num(p.delta_u_cm, 2)} cm</span>{p.seismic_case ? ` (${p.seismic_case})` : ""}</>}
            {" · "}<span className={p.complete ? "ok" : "bad"}>{p.complete ? "completo" : "revisar"}</span>
            {p.advice && <span className="muted"> · {p.advice}</span>}
            {signableGroups(p).length > 0 && (
              <>{" · "}<button className="link" aria-label={`Aprobar y dibujar todas las de ${p.pier}`} onClick={() => setSigning(p.pier)}>Aprobar y dibujar todas</button></>
            )}
            {signableGroups(p).length > 0 && (
              <>{" · "}<DraftDraw key={p.pier} label={p.pier} draw={() => engine.autocadDrawDraft([...new Set(signableGroups(p).map((g) => g.section as string))])} /></>
            )}
            {inUse[p.pier] && <span className="etabs-in-use"> · Alternativa en uso en {p.pier}: {inUse[p.pier].label}</span>}
            {" "}<button type="button" className="link" aria-label={`Mejorar ${p.pier}`} disabled={improving !== null} onClick={() => onImprove(p.pier)}>Mejorar</button>
          </li>
        ))}
      </ul>
      {signingPier && <SignAllPanel key={signingPier.pier} pier={signingPier} signs={signs} engine={engine} onClose={() => setSigning(null)} />}
      <div className="table-wrap etabs-table">
        <table aria-label="Resultados del diseño">
          <thead>
            <tr>
              <th>Placa</th><th>Pisos</th><th>Armado</th><th>D/C uniaxial</th><th>D/C biaxial</th>
              <th>Corte</th><th className="num">Borde req.</th><th className="num">δu</th><th>Núcleos hx</th><th className="num">Acero (kg)</th><th />
            </tr>
          </thead>
          <tbody>
            {design.piers.flatMap((p) => p.groups.map((g) => {
              const key = `${p.pier}-${g.stories.join("+")}`;
              if (!g.found || !g.layout) {
                return (
                  <tr key={key} data-state="fail">
                    <td>{p.pier}</td>
                    <td>{groupName(g)}</td>
                    <td colSpan={8}>Sin armado: {g.reason ?? "ningún armado de la grilla cumple"}{g.boundary_needed_cm > 0 ? ` (borde requerido ${num(g.boundary_needed_cm, 0)} cm)` : ""}</td>
                    <td />
                  </tr>
                );
              }
              const l = g.layout;
              const detail = g.shear.map((s) => (s.basement ? `${s.story}: ${s.status ?? "no se revisa corte: sótano"}` : `${s.story}: ${s.bar} @ ${s.spacing} cm${s.ok ? "" : " (no cumple)"}`)).join("\n");
              return (
                <tr key={key} data-state={g.flexure_ok && g.biaxial_ok && g.shear_ok && g.cores_failing_hx.length === 0 ? "pass" : "fail"}>
                  <td>{p.pier}</td>
                  <td>{groupName(g)}</td>
                  <td>núcleos {l.core_bar} @ {l.core_spacing} en {l.core_length} cm · alma {l.web_bar} @ {l.web_spacing}</td>
                  <td><Ratios values={g.max_demand_capacity} /></td>
                  <td><Ratios values={g.biaxial_demand_capacity} /></td>
                  <td title={detail}><span className={g.shear_ok ? "ok" : "bad"}>{g.shear_ok ? "OK" : "NO"}</span></td>
                  <td className="num">{num(g.boundary_needed_cm, 0)} cm</td>
                  <td className="num">{p.delta_u_cm !== null ? `${num(p.delta_u_cm, 2)} cm` : "-"}</td>
                  <td>{g.cores_failing_hx.length === 0 ? "cumplen" : <span className="bad">no cumplen ({g.cores_failing_hx.length})</span>}</td>
                  <td className="num">{num(g.steel?.total_kg ?? 0, 1)}</td>
                  <td>
                    <button className="link" aria-label={`Abrir ${groupName(g)} (${p.pier})`} disabled={!g.section} onClick={() => onOpen(p, g)}>Abrir</button>
                  </td>
                </tr>
              );
            }))}
          </tbody>
        </table>
      </div>
      {design.piers.filter((p) => improvements[p.pier]).map((p) => (
        <ImproveCard key={p.pier} improvement={improvements[p.pier]} onUse={(a) => onUse(improvements[p.pier], a)} onClose={() => onClose(p.pier)} />
      ))}
      {Object.keys(design.skipped).length > 0 && (
        <>
          <h3 className="articles-title">Placas omitidas</h3>
          <ul className="articles">
            {Object.entries(design.skipped).map(([pier, why]) => <li key={pier}>{pier}: {why}</li>)}
          </ul>
        </>
      )}
      <p className="note">Resultados en <span className="mono">{design.out_dir}</span>{design.takeoff ? <> · metrado <span className="mono">{design.takeoff}</span></> : null}</p>
    </div>
  );
}

/** Design from the model open in ETABS: read it, set the engineer's parameters, run, and open any group for review.
 * The numbers come from the engine through the `placaia` command line; this step only asks and lists. */
export function EtabsStep({ desktop, engine, onOpen, live, onDesigned, bridge }: {
  desktop: boolean;
  engine: EtabsEngine;
  onOpen: (target: OpenTarget) => void;
  /** Live mode (desktop only): omit it and the toggle is not offered. */
  live?: LiveEngine;
  /** Called with the output folder after a design finishes, so other steps (the 3D model) can read it. */
  onDesigned?: (outDir: string) => void;
  bridge?: { current: EtabsBridge | null };
}) {
  const [model, setModel] = useState<EtabsStatus | null>(null);
  const [reading, setReading] = useState(false);
  const [r, setR] = useState("");
  const [regularity, setRegularity] = useState<Regularity | "">("");
  const [basements, setBasements] = useState(""); // "": not chosen yet
  // R and the regularity (which gives the δu factor) come back from the last design as suggestions: the engineer confirms them (or chooses their own).
  const [rConfirmed, setRConfirmed] = useState(false);
  const [factorConfirmed, setFactorConfirmed] = useState(false);
  const [combos, setCombos] = useState<string[]>([]);
  const [seismic, setSeismic] = useState("");
  const [signChoice, setSignChoice] = useState<Sign | "both">("both");
  const [mua, setMua] = useState<MuaCriterion>("base");
  const [criterio, setCriterio] = useState<Criterio>("ingeniero");
  const [redundante, setRedundante] = useState(false);
  const [pier, setPier] = useState(ALL);
  const [folder, setFolder] = useState<string | null>(null);
  const [folderDetected, setFolderDetected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [design, setDesign] = useState<{ result: EtabsDesign; request: EtabsDesignRequest } | null>(null);
  const [preview, setPreview] = useState<EtabsDisplacement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [improving, setImproving] = useState<string | null>(null);
  const [improvements, setImprovements] = useState<Record<string, EtabsImprovement>>({});
  const [inUse, setInUse] = useState<Record<string, InUse>>({});
  const [cli, setCli] = useState<CliInfo | null>(null);
  const [cliPath, setCliPath] = useState("");
  const loadedModel = useRef<string | null>(null); // the model file the form was last filled for
  const touched = useRef(new Set<string>()); // fields the engineer has set: a new read never overwrites them
  const touch = (field: string) => touched.current.add(field);
  const [liveState, dispatchLive] = useReducer(reduceLive, initialLive);
  const [liveOn, setLiveOn] = useState(false);
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveRequest, setLiveRequest] = useState<EtabsDesignRequest | null>(null);
  const unlisten = useRef<(() => void) | null>(null);

  useEffect(() => () => unlisten.current?.(), []); // the watcher itself is stopped by the backend on exit

  useEffect(() => {
    if (!desktop) return;
    engine.cliInfo().then(setCli, () => setCli(null));
  }, [desktop, engine]);

  const read = async () => {
    setReading(true);
    setError(null);
    try {
      const s = await engine.status();
      let last: LastUsed | null = null;
      try {
        last = s.model ? await engine.lastUsed(s.model) : null;
      } catch {
        last = null; // remembering is a convenience: the form works without it
      }
      setModel(s);
      if (loadedModel.current !== s.model) { // another model: start from a clean form
        loadedModel.current = s.model;
        touched.current = new Set();
        setR(""); setRegularity(""); setBasements(""); setRConfirmed(false); setFactorConfirmed(false);
        setCombos([]); setSeismic(""); setFolder(null); setFolderDetected(false);
        setPier(ALL); setPreview(null); setDesign(null);
      }
      prefill(s, last);
    } catch (e) {
      setModel(null);
      setError(asText(e));
    } finally {
      setReading(false);
    }
  };

  /** Fill every field the engineer has not set yet: what was detected in the model, then the last design's R and factor. */
  const prefill = (s: EtabsStatus, last: LastUsed | null) => {
    const sg = s.suggested ?? null;
    const known = new Set(s.combos);
    if (touched.current.has("combos")) setCombos((c) => c.filter((x) => known.has(x)));
    else setCombos(sg ? sg.combos.filter((c) => c.selected && known.has(c.name)).map((c) => c.name) : []);
    if (!touched.current.has("seismic") && sg && sg.seismic_cases.length > 0) setSeismic(sg.seismic_cases.map((c) => c.name).join(", "));
    if (!touched.current.has("folder") && sg?.out_dir) { setFolder(sg.out_dir); setFolderDetected(true); }
    if (!touched.current.has("r") && last?.r) { setR(String(last.r)); setRConfirmed(false); }
    if (!touched.current.has("factor")) {
      // files saved before the selector only have the factor: it says which regularity it was
      const g = isRegularity(last?.regularity) ? last.regularity : last?.r && last.drift_factor ? regularityOfFactor(last.r, last.drift_factor) : null;
      if (g) { setRegularity(g); setFactorConfirmed(false); }
    }
    if (!touched.current.has("basements")) {
      const n = last?.basements;
      if (typeof n === "number" && Number.isInteger(n) && n >= 0 && n < Math.max(1, s.stories.length)) setBasements(String(n));
    }
    setPier((p) => (p === ALL || s.piers.includes(p) ? p : ALL));
  };

  const chooseCombos = (next: string[] | ((cs: string[]) => string[])) => { touch("combos"); setCombos(next); };
  const toggle = (c: string) => chooseCombos((cs) => (cs.includes(c) ? cs.filter((x) => x !== c) : [...cs, c]));
  const cases = names(seismic);
  const rNum = Number(r);
  const factorNum = driftFactorOf(rNum, regularity) ?? 0; // 0.75 R (regular) or 0.85 R (irregular)
  const basementsNum = basements === "" ? null : Number(basements);
  const paramsReady = model !== null && rNum >= 1 && factorNum > 0 && rConfirmed && factorConfirmed && basementsNum !== null
    && combos.length > 0 && cases.length > 0 && folder !== null;
  const ready = paramsReady && model.analysed;
  const suggested: Suggested | null = model?.suggested ?? null;
  const missing = missingParts({ r: rNum, factor: factorNum, rConfirmed, factorConfirmed, basements: basementsNum !== null, combos: combos.length, cases: cases.length, folder: folder !== null });
  const comboNote = (name: string) => suggested?.combos.find((c) => c.name === name);
  const detectedCombos = model && suggested ? suggested.combos.filter((c) => c.selected && model.combos.includes(c.name)).length : 0;
  const pierRange = (name: string) => suggested?.piers.find((p) => p.pier === name);
  const hasLastR = !rConfirmed && r !== "";
  const hasLastFactor = !factorConfirmed && regularity !== "";
  const spectra = suggested?.seismic_cases.map(spectrumNote).filter((x): x is string => x !== null) ?? [];

  const request = (): EtabsDesignRequest => ({
    pier: pier === ALL ? null : pier,
    r: rNum,
    drift_factor: factorNum,
    combos: model ? model.combos.filter((c) => combos.includes(c)) : combos,
    seismic: cases,
    signs: signChoice === "both" ? [] : [signChoice],
    mua_at: mua,
    criterio,
    redundante,
    basements: basementsNum ?? 0,
    out_dir: folder ?? "",
  });

  const startLive = async () => {
    if (!live) return;
    const req = request();
    setLiveBusy(true);
    setError(null);
    try {
      unlisten.current?.();
      unlisten.current = null;
      dispatchLive({ event: "reset" });
      unlisten.current = await live.listen(dispatchLive); // subscribe first: no event can be missed
      await live.start({ ...req, interval: LIVE_INTERVAL_S });
      setLiveRequest(req);
      setLiveOn(true);
    } catch (e) {
      unlisten.current?.();
      unlisten.current = null;
      setLiveOn(false);
      setLiveRequest(null);
      dispatchLive({ event: "reset" });
      setError(asText(e));
    } finally {
      setLiveBusy(false);
    }
  };

  const stopLive = async () => {
    if (!live) return;
    setLiveBusy(true);
    try {
      await live.stop();
    } catch (e) {
      setError(asText(e));
    } finally {
      unlisten.current?.();
      unlisten.current = null;
      setLiveOn(false);
      setLiveRequest(null);
      dispatchLive({ event: "reset" });
      setLiveBusy(false);
    }
  };

  const liveStale = liveOn && liveRequest !== null && JSON.stringify(request()) !== JSON.stringify(liveRequest);

  const openLive = (p: LivePier, g: LivePierGroup) => {
    if (!g.section || !liveRequest) return;
    const pier: EtabsPier = {
      pier: p.pier, found: p.found, complete: p.complete, hm_m: p.hm, delta_u_cm: p.deltaU, seismic_case: p.seismicCase,
      steel_total_kg: p.kg ?? 0, infeasible_stories: [], advice: null, groups: [],
    };
    onOpen({ section: g.section, pier, request: liveRequest });
  };

  const run = async () => {
    const req = request();
    setBusy(true);
    setError(null);
    setDesign(null);
    setImprovements({});
    setInUse({});
    try {
      setDesign({ result: await engine.design(req), request: req });
      if (model?.model) engine.saveLastUsed(model.model, { r: req.r, drift_factor: req.drift_factor, regularity: regularity || null, basements: req.basements ?? 0 }).catch(() => {});
      onDesigned?.(req.out_dir);
    } catch (e) {
      setError(asText(e));
    } finally {
      setBusy(false);
    }
  };

  const improvePier = async (name: string): Promise<EtabsImprovement> => {
    if (!design) throw new Error("No hay un diseño desde ETABS en esta sesión: primero diseña la placa en «Desde ETABS».");
    if (!design.result.piers.some((p) => p.pier === name)) {
      throw new Error(`La placa ${name} no está en el diseño actual (placas: ${design.result.piers.map((p) => p.pier).join(", ") || "ninguna"}).`);
    }
    const used = inUse[name];
    const request: EtabsImproveRequest = {
      ...design.request, pier: name, mua_at: used ? used.mua_at : design.request.mua_at,
      baseline: used ? used.baseline : baselinePath(design.request, name),
    };
    setImproving(name);
    setError(null);
    try {
      const found = await engine.improve(request);
      setImprovements((m) => ({ ...m, [name]: found }));
      return found;
    } catch (e) {
      setError(asText(e));
      throw new Error(asText(e));
    } finally {
      setImproving(null);
    }
  };

  // The assistant calls the very same function the button does, so both see the same card.
  useEffect(() => {
    if (!bridge) return;
    bridge.current = { piers: () => design?.result.piers.map((p) => p.pier) ?? [], improve: improvePier };
    return () => { bridge.current = null; };
  });

  // The alternative replaces the wall's row and files; the totals follow. It stays unapproved: the engineer signs later.
  const useAlternative = (found: EtabsImprovement, alt: EtabsAlternative) => {
    if (!alt.design) return;
    const replaced: EtabsPier = { ...alt.design, pier: found.pier };
    setDesign((d) => {
      if (!d) return d;
      const piers = d.result.piers.map((p) => (p.pier === found.pier ? replaced : p));
      return { ...d, result: { ...d.result, piers, steel_total_kg: piers.reduce((t, p) => t + p.steel_total_kg, 0), complete: piers.every((p) => p.complete) } };
    });
    setInUse((m) => ({ ...m, [found.pier]: { label: alt.label, mua_at: alt.mua_at, baseline: alt.design_file } }));
    setImprovements(({ [found.pier]: _closed, ...rest }) => rest);
  };

  const chooseFolder = async () => {
    try {
      const path = await engine.pickFolder();
      if (path) { touch("folder"); setFolder(path); setFolderDetected(false); }
    } catch (e) {
      setError(asText(e));
    }
  };

  const showDisplacement = async () => {
    setError(null);
    try {
      setPreview(await engine.displacement(pier, cases));
    } catch (e) {
      setPreview(null);
      setError(asText(e));
    }
  };

  const saveCli = async () => {
    try {
      setCli(await engine.setCli(cliPath.trim() === "" ? null : cliPath.trim()));
      setError(null);
    } catch (e) {
      setError(asText(e));
    }
  };

  return (
    <section className="step-page etabs-step">
      <h1>Diseña desde el modelo abierto en ETABS</h1>
      <p className="lede">Lee el modelo analizado abierto en ETABS y diseña cada placa con el motor. Nada se escribe en ETABS ni se aprueba sin tu firma.</p>
      {!desktop && <p className="muted">Disponible en la app de escritorio, en un equipo con ETABS abierto.</p>}

      <div className="actions etabs-read">
        <button className={model ? "file" : "primary"} disabled={!desktop || reading} onClick={read}>{reading ? "Leyendo…" : "Leer modelo abierto"}</button>
        {model && (
          <p className="slot-read etabs-model">
            <span className="strong">{model.model}</span>{model.version ? ` · ETABS ${model.version}` : ""} ·{" "}
            <span className={model.analysed ? "ok" : "bad"}>{model.analysed ? "Analizado" : "Sin analizar: ejecuta el análisis en ETABS"}</span>
            {" · "}<span>{model.piers.length} {model.piers.length === 1 ? "placa" : "placas"}</span>
            {" · "}<span>{model.combos.length} {model.combos.length === 1 ? "combinación" : "combinaciones"}</span>
          </p>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}

      {model && (
        <form className="etabs-form" onSubmit={(e) => { e.preventDefault(); if (ready && !busy && !liveOn) run(); }}>
          {!suggested && (
            <p className="note etabs-detect">Esta versión de placaia no propone valores del modelo: elige las combinaciones y los casos sísmicos a mano.</p>
          )}
          {suggested && suggested.warnings.length > 0 && (
            <ul className="etabs-warnings muted">{suggested.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          )}
          <div className="calc-form">
            <div className="etabs-cell">
              <label className="field">R
                <input type="number" min="1" step="any" value={r} onChange={(e) => { touch("r"); setRConfirmed(true); setR(e.target.value); }} />
              </label>
              {hasLastR && (
                <span className="etabs-confirm">
                  <button type="button" className="confirm-badge" aria-label="Confirmar R" onClick={() => { touch("r"); setRConfirmed(true); }}>confirmar</button>
                  <span className="muted">{LAST_USED_NOTE}</span>
                </span>
              )}
            </div>
            <div className="etabs-cell">
              <label className="field">Regularidad del edificio
                <select value={regularity} onChange={(e) => { touch("factor"); setFactorConfirmed(true); setRegularity(isRegularity(e.target.value) ? e.target.value : ""); }}>
                  <option value="" disabled>Elegir…</option>
                  {(Object.keys(REGULARITY_LABEL) as Regularity[]).map((g) => <option key={g} value={g}>{REGULARITY_LABEL[g]}</option>)}
                </select>
              </label>
              {factorNum > 0 && <span className="muted etabs-note mono">{factorLabel(factorNum)}</span>}
              {hasLastFactor && (
                <span className="etabs-confirm">
                  <button type="button" className="confirm-badge" aria-label="Confirmar la regularidad" onClick={() => { touch("factor"); setFactorConfirmed(true); }}>confirmar</button>
                  <span className="muted">{LAST_USED_NOTE}</span>
                </span>
              )}
            </div>
            <div className="etabs-cell">
              <label className="field">Sótanos
                <select value={basements} onChange={(e) => { touch("basements"); setBasements(e.target.value); }}>
                  <option value="" disabled>Elegir…</option>
                  {basementOptions(model.stories.length).map((n) => <option key={n} value={String(n)}>{n}</option>)}
                </select>
              </label>
              <span className="muted etabs-note">Pisos más bajos que son sótanos: la base del muro es el primer piso sobre ellos y ahí no se revisa corte.</span>
            </div>
            <div className="etabs-cell">
              <label className="field">Casos sísmicos
                <input type="text" className="wide" value={seismic} placeholder="p. ej. SDX, SDY" onChange={(e) => { touch("seismic"); setSeismic(e.target.value); }} />
              </label>
              {suggested && suggested.seismic_cases.length > 0 && (
                <span className="muted etabs-note">{DETECTED}: casos de espectro de respuesta {suggested.seismic_cases.map(caseLabel).join(", ")}.</span>
              )}
              {suggested && suggested.seismic_cases.length === 0 && (
                <span className="muted etabs-note">No se detectaron casos de espectro de respuesta: escribe los casos sísmicos a mano.</span>
              )}
            </div>
            <label className="field">Placa
              <select value={pier} onChange={(e) => { setPier(e.target.value); setPreview(null); }}>
                <option value={ALL}>Todas las placas</option>
                {model.piers.map((p) => <option key={p} value={p}>{pierLabel(p, pierRange(p))}</option>)}
              </select>
            </label>
          </div>
          {spectra.length > 0 && <ul className="muted etabs-spectra">{spectra.map((t) => <li key={t}>{t}</li>)}</ul>}
          {!hasLastR && !hasLastFactor && r === "" && regularity === "" && (
            <p className="muted etabs-hint">R, la regularidad y los sótanos no salen del modelo: indícalos tú; PlacaIA los recordará para este modelo.</p>
          )}
          <p className="muted etabs-hint">δu = factor × desplazamiento elástico del tope (el mayor entre los casos sísmicos, a lo largo de la placa); el factor es 0.75 R en edificios regulares y 0.85 R en irregulares (E.030 Art. 31).</p>

          <fieldset className="etabs-combos">
            <legend>Combinaciones de diseño</legend>
            <div className="etabs-combos-tools">
              <button type="button" className="link" onClick={() => chooseCombos([...model.combos])}>Seleccionar todas</button>
              <button type="button" className="link" onClick={() => chooseCombos([])}>Ninguna</button>
              <span className="muted">{combos.length} de {model.combos.length}</span>
            </div>
            {model.combos.length === 0 && (
              <p className="muted etabs-note">El modelo no tiene combinaciones de carga: créalas en ETABS y vuelve a leer el modelo.</p>
            )}
            {suggested && model.combos.length > 0 && suggested.combos.length === 0 && (
              <p className="muted etabs-note">No se detectó ninguna combinación de diseño: elígelas a mano.</p>
            )}
            {suggested && detectedCombos > 0 && (
              <p className="muted etabs-note">
                {DETECTED}: {detectedCombos} de {model.combos.length} combinaciones (con sismo o de gravedad mayorada). Las envolventes,
                de servicio y de viento quedan sin marcar; revisa el motivo de cada una.
              </p>
            )}
            <div className={suggested ? "etabs-combo-list detailed" : "etabs-combo-list"}>
              {model.combos.map((c, i) => {
                const note = comboNote(c);
                return (
                  <div key={c} className="etabs-combo">
                    <label className="check">
                      <input type="checkbox" checked={combos.includes(c)} aria-describedby={note ? `combo-reason-${i}` : undefined} onChange={() => toggle(c)} />{c}
                    </label>
                    {note && <span id={`combo-reason-${i}`} className="muted etabs-reason">{note.reason}</span>}
                  </div>
                );
              })}
            </div>
          </fieldset>

          <div className="calc-form">
            <fieldset className="etabs-signs">
              <legend>Signo de M</legend>
              {([["both", "Ambos signos"], ["as_exported", SIGN_LABEL.as_exported], ["inverted", SIGN_LABEL.inverted]] as [Sign | "both", string][]).map(([v, label]) => (
                <label key={v} className="check">
                  <input type="radio" name="etabs-sign" checked={signChoice === v} onChange={() => setSignChoice(v)} />{label}
                </label>
              ))}
            </fieldset>
            <label className="field">Criterio de Mua
              <select value={mua} onChange={(e) => setMua(e.target.value as MuaCriterion)}>
                <option value="base">Base</option>
                <option value="critical_max">Máximo en el piso base</option>
              </select>
            </label>
            <label className="field">Criterio de diseño
              <select value={criterio} onChange={(e) => setCriterio(e.target.value as Criterio)}>
                {(Object.keys(CRITERIO_LABEL) as Criterio[]).map((c) => <option key={c} value={c}>{CRITERIO_LABEL[c]}</option>)}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={redundante} onChange={(e) => setRedundante(e.target.checked)} />Placa redundante (fuerzas ×1.25)
            </label>
            <div className="field">Carpeta de salida
              <button type="button" className="file" onClick={chooseFolder}>{folder ?? "Elegir carpeta…"}</button>
              {folderDetected && <span className="muted etabs-note">{DETECTED}: carpeta junto al modelo.</span>}
            </div>
          </div>
          <p className="muted etabs-hint">{MUA_NOTE[mua]}</p>
          <p className="muted etabs-hint">{CRITERIO_NOTE[criterio]}</p>

          <div className="actions">
            <span>
              <button type="button" className="link" disabled={pier === ALL || cases.length === 0 || busy || liveOn} onClick={showDisplacement}>Ver desplazamiento</button>
              {preview && (
                <span className="etabs-preview">
                  {" "}<span>hm {num(preview.hm_m, 2)} m · desplazamiento elástico {num(preview.top_elastic_displacement_cm, 3)} cm ({preview.seismic_case})</span>
                  {factorNum > 0 && <> · <span>δu = {num(factorNum, 3)} × {num(preview.top_elastic_displacement_cm, 3)} = {num(factorNum * preview.top_elastic_displacement_cm, 3)} cm</span></>}
                </span>
              )}
            </span>
            <button className="primary" type="submit" disabled={!ready || busy || liveOn}>{busy ? "Diseñando…" : "Diseñar"}</button>
          </div>
          {!ready && !busy && missing.length > 0 && model.analysed && (
            <p className="muted etabs-hint etabs-missing">Para diseñar falta {missing.join("; ")}.</p>
          )}
          {liveOn && <p className="muted etabs-hint live-guard">Modo en vivo activo: apágalo para diseñar o leer el desplazamiento a mano, así solo un programa usa ETABS a la vez.</p>}
        </form>
      )}

      {live && model && (
        <div className="live-toggle">
          <label className="check switch">
            <input type="checkbox" role="switch" checked={liveOn} disabled={liveBusy || (!liveOn && !paramsReady)}
              onChange={() => (liveOn ? stopLive() : startLive())} />
            Modo en vivo
          </label>
          <span className="muted">
            Vigila el modelo abierto y rediseña solo las placas cuyo análisis cambió. Nunca escribe en ETABS ni aprueba: los diseños quedan SIN APROBAR.
            {!liveOn && !paramsReady ? " Completa R, regularidad, sótanos, combinaciones, casos sísmicos y carpeta de salida." : ""}
          </span>
          {liveStale && <button type="button" className="link" disabled={liveBusy} onClick={startLive}>Aplicar los valores actuales</button>}
        </div>
      )}
      {liveOn && <LivePanel state={liveState} onOpen={openLive} />}

      {busy && (
        <p className="note" role="status">
          Diseñando con el modelo abierto: puede tardar varios minutos según el número de placas. No cierres ETABS ni esta ventana.
        </p>
      )}

      {improving && (
        <p className="note" role="status">
          Buscando mejoras de {improving} con el motor: diseña varias alternativas y puede tardar varios minutos. No cierres ETABS ni esta ventana.
        </p>
      )}

      {design && (
        <Results
          design={design.result}
          signs={design.request.signs}
          engine={engine}
          onOpen={(p, g) => g.section && onOpen({ section: g.section, pier: p, group: g, request: design.request })}
          onImprove={(name) => { improvePier(name).catch(() => undefined); }}
          improving={improving}
          improvements={improvements}
          inUse={inUse}
          onUse={useAlternative}
          onClose={(name) => setImprovements(({ [name]: _closed, ...rest }) => rest)}
        />
      )}

      <div className="etabs-cli">
        <label className="field">Ruta de placaia
          <input type="text" className="wide" value={cliPath} placeholder="vacío = automática" onChange={(e) => setCliPath(e.target.value)} />
        </label>
        <button type="button" className="link" disabled={!desktop} onClick={saveCli}>Guardar ruta</button>
        {cli && <span className="muted">{cli.program} ({SOURCE_NOTE[cli.source]})</span>}
      </div>
    </section>
  );
}
