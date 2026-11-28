import { useEffect, useState } from "react";
import type {
  CliInfo, EtabsAlternative, EtabsDesign, EtabsDesignRequest, EtabsDisplacement, EtabsGroup, EtabsImproveRequest, EtabsImprovement,
  EtabsPier, EtabsStatus, MuaCriterion, Sign,
} from "../types";
import { ImproveCard } from "./ImproveCard";

/** What this step needs from the backend; the app wires it to the Rust commands. */
export interface EtabsEngine {
  cliInfo: () => Promise<CliInfo>;
  setCli: (path: string | null) => Promise<CliInfo>;
  status: () => Promise<EtabsStatus>;
  displacement: (pier: string, cases: string[]) => Promise<EtabsDisplacement>;
  design: (request: EtabsDesignRequest) => Promise<EtabsDesign>;
  improve: (request: EtabsImproveRequest) => Promise<EtabsImprovement>;
  pickFolder: () => Promise<string | null>;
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
export interface OpenTarget { section: string; pier: EtabsPier; group: EtabsGroup; request: EtabsDesignRequest }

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

function Ratios({ values }: { values: Partial<Record<Sign, number>> }) {
  const entries = (Object.keys(SIGN_LABEL) as Sign[]).filter((s) => values[s] !== undefined);
  if (entries.length === 0) return <>-</>;
  return (
    <>
      {entries.map((s, i) => (
        <span key={s} className={(values[s] ?? 0) > 1 ? "bad" : undefined}>{i > 0 ? " · " : ""}{SIGN_LABEL[s]} {num(values[s] ?? 0, 2)}</span>
      ))}
    </>
  );
}

function groupName(g: EtabsGroup) {
  return g.title ?? (g.stories.length > 1 ? `${g.stories[0]}-${g.stories[g.stories.length - 1]}` : (g.stories[0] ?? "-"));
}

function Results({ design, onOpen, onImprove, improving, improvements, inUse, onUse, onClose }: {
  design: EtabsDesign;
  onOpen: (pier: EtabsPier, group: EtabsGroup) => void;
  onImprove: (pier: string) => void;
  improving: string | null;
  improvements: Record<string, EtabsImprovement>;
  inUse: Record<string, InUse>;
  onUse: (improvement: EtabsImprovement, alternative: EtabsAlternative) => void;
  onClose: (pier: string) => void;
}) {
  return (
    <div className="etabs-results">
      <p className="etabs-summary">
        <b className={design.complete ? "ok" : "bad"}>{design.complete ? "Diseño completo" : "Revisar: hay grupos sin cumplir"}</b>
        {" · "}acero total <span className="mono">{num(design.steel_total_kg, 1)} kg</span> · SIN APROBAR: la firma es del ingeniero en el paso Aprobación.
      </p>
      <ul className="etabs-piers">
        {design.piers.map((p) => (
          <li key={p.pier}>
            <b>{p.pier}</b>
            {p.hm_m !== null && <> · hm <span className="mono">{num(p.hm_m, 2)} m</span></>}
            {p.delta_u_cm !== null && <> · δu <span className="mono">{num(p.delta_u_cm, 2)} cm</span>{p.seismic_case ? ` (${p.seismic_case})` : ""}</>}
            {" · "}<span className={p.complete ? "ok" : "bad"}>{p.complete ? "completo" : "revisar"}</span>
            {p.advice && <span className="muted"> · {p.advice}</span>}
            {inUse[p.pier] && <span className="etabs-in-use"> · Alternativa en uso en {p.pier}: {inUse[p.pier].label}</span>}
            {" "}<button type="button" className="link" aria-label={`Mejorar ${p.pier}`} disabled={improving !== null} onClick={() => onImprove(p.pier)}>Mejorar</button>
          </li>
        ))}
      </ul>
      <div className="table-wrap etabs-table">
        <table aria-label="Resultados del diseño">
          <thead>
            <tr>
              <th>Placa</th><th>Pisos</th><th>Armado</th><th>D/C uniaxial</th><th>D/C biaxial</th>
              <th>Corte</th><th className="num">Borde req.</th><th>Núcleos hx</th><th className="num">Acero (kg)</th><th />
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
                    <td colSpan={7}>Sin armado: {g.reason ?? "ningún armado de la grilla cumple"}{g.boundary_needed_cm > 0 ? ` (borde requerido ${num(g.boundary_needed_cm, 0)} cm)` : ""}</td>
                    <td />
                  </tr>
                );
              }
              const l = g.layout;
              const detail = g.shear.map((s) => `${s.story}: ${s.bar} @ ${s.spacing} cm${s.ok ? "" : " (no cumple)"}`).join("\n");
              return (
                <tr key={key} data-state={g.flexure_ok && g.biaxial_ok && g.shear_ok && g.cores_failing_hx.length === 0 ? "pass" : "fail"}>
                  <td>{p.pier}</td>
                  <td>{groupName(g)}</td>
                  <td>núcleos {l.core_bar} @ {l.core_spacing} en {l.core_length} cm · alma {l.web_bar} @ {l.web_spacing}</td>
                  <td><Ratios values={g.max_demand_capacity} /></td>
                  <td><Ratios values={g.biaxial_demand_capacity} /></td>
                  <td title={detail}><span className={g.shear_ok ? "ok" : "bad"}>{g.shear_ok ? "OK" : "NO"}</span></td>
                  <td className="num">{num(g.boundary_needed_cm, 0)} cm</td>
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
export function EtabsStep({ desktop, engine, onOpen, bridge }: {
  desktop: boolean;
  engine: EtabsEngine;
  onOpen: (target: OpenTarget) => void;
  bridge?: { current: EtabsBridge | null };
}) {
  const [model, setModel] = useState<EtabsStatus | null>(null);
  const [reading, setReading] = useState(false);
  const [r, setR] = useState("");
  const [factor, setFactor] = useState("");
  const [combos, setCombos] = useState<string[]>([]);
  const [seismic, setSeismic] = useState("");
  const [signChoice, setSignChoice] = useState<Sign | "both">("both");
  const [mua, setMua] = useState<MuaCriterion>("base");
  const [pier, setPier] = useState(ALL);
  const [folder, setFolder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [design, setDesign] = useState<{ result: EtabsDesign; request: EtabsDesignRequest } | null>(null);
  const [preview, setPreview] = useState<EtabsDisplacement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [improving, setImproving] = useState<string | null>(null);
  const [improvements, setImprovements] = useState<Record<string, EtabsImprovement>>({});
  const [inUse, setInUse] = useState<Record<string, InUse>>({});
  const [cli, setCli] = useState<CliInfo | null>(null);
  const [cliPath, setCliPath] = useState("");

  useEffect(() => {
    if (!desktop) return;
    engine.cliInfo().then(setCli, () => setCli(null));
  }, [desktop, engine]);

  const read = async () => {
    setReading(true);
    setError(null);
    try {
      const s = await engine.status();
      setModel(s);
      setCombos((c) => c.filter((x) => s.combos.includes(x)));
      setPier((p) => (p === ALL || s.piers.includes(p) ? p : ALL));
    } catch (e) {
      setModel(null);
      setError(asText(e));
    } finally {
      setReading(false);
    }
  };

  const toggle = (c: string) => setCombos((cs) => (cs.includes(c) ? cs.filter((x) => x !== c) : [...cs, c]));
  const cases = names(seismic);
  const rNum = Number(r);
  const factorNum = Number(factor);
  const ready = model !== null && model.analysed && rNum >= 1 && factorNum > 0 && combos.length > 0 && cases.length > 0 && folder !== null;

  const request = (): EtabsDesignRequest => ({
    pier: pier === ALL ? null : pier,
    r: rNum,
    drift_factor: factorNum,
    combos: model ? model.combos.filter((c) => combos.includes(c)) : combos,
    seismic: cases,
    signs: signChoice === "both" ? [] : [signChoice],
    mua_at: mua,
    out_dir: folder ?? "",
  });

  const run = async () => {
    const req = request();
    setBusy(true);
    setError(null);
    setDesign(null);
    setImprovements({});
    setInUse({});
    try {
      setDesign({ result: await engine.design(req), request: req });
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
      if (path) setFolder(path);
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
      <p className="lede">
        PlacaIA lee el modelo analizado que tienes abierto en ETABS, agrupa los pisos y propone el armado de cada placa con el
        motor de cálculo. R, el factor de δu, las combinaciones y los casos sísmicos son tuyos: aquí no hay valores por defecto.
        Nada se escribe en ETABS ni se aprueba sin tu firma.
      </p>
      {!desktop && <p className="muted">Disponible en la app de escritorio, en un equipo con ETABS abierto.</p>}

      <div className="actions etabs-read">
        <button className="primary" disabled={!desktop || reading} onClick={read}>{reading ? "Leyendo…" : "Leer modelo abierto"}</button>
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
        <form className="etabs-form" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) run(); }}>
          <div className="calc-form">
            <label className="field">R
              <input type="number" min="1" step="any" value={r} onChange={(e) => setR(e.target.value)} />
            </label>
            <label className="field">Factor de δu
              <input type="number" min="0" step="any" value={factor} onChange={(e) => setFactor(e.target.value)} />
            </label>
            <label className="field">Casos sísmicos
              <input type="text" className="wide" value={seismic} placeholder="p. ej. SDX, SDY" onChange={(e) => setSeismic(e.target.value)} />
            </label>
            <label className="field">Placa
              <select value={pier} onChange={(e) => { setPier(e.target.value); setPreview(null); }}>
                <option value={ALL}>Todas las placas</option>
                {model.piers.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
          </div>
          <p className="muted etabs-hint">δu = factor × desplazamiento elástico del tope (el mayor entre los casos sísmicos, a lo largo de la placa).</p>

          <fieldset className="etabs-combos">
            <legend>Combinaciones de diseño</legend>
            <div className="etabs-combos-tools">
              <button type="button" className="link" onClick={() => setCombos([...model.combos])}>Seleccionar todas</button>
              <button type="button" className="link" onClick={() => setCombos([])}>Ninguna</button>
              <span className="muted">{combos.length} de {model.combos.length}</span>
            </div>
            <div className="etabs-combo-list">
              {model.combos.map((c) => (
                <label key={c} className="check">
                  <input type="checkbox" checked={combos.includes(c)} onChange={() => toggle(c)} />{c}
                </label>
              ))}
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
            <div className="field">Carpeta de salida
              <button type="button" className="file" onClick={chooseFolder}>{folder ?? "Elegir carpeta…"}</button>
            </div>
          </div>
          <p className="muted etabs-hint">{MUA_NOTE[mua]}</p>

          <div className="actions">
            <span>
              <button type="button" className="link" disabled={pier === ALL || cases.length === 0 || busy} onClick={showDisplacement}>Ver desplazamiento</button>
              {preview && (
                <span className="etabs-preview">
                  {" "}<span>hm {num(preview.hm_m, 2)} m · desplazamiento elástico {num(preview.top_elastic_displacement_cm, 3)} cm ({preview.seismic_case})</span>
                  {factorNum > 0 && <> · <span>δu = {num(factorNum, 3)} × {num(preview.top_elastic_displacement_cm, 3)} = {num(factorNum * preview.top_elastic_displacement_cm, 3)} cm</span></>}
                </span>
              )}
            </span>
            <button className="primary" type="submit" disabled={!ready || busy}>{busy ? "Diseñando…" : "Diseñar"}</button>
          </div>
        </form>
      )}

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
