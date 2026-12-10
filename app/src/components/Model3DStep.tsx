import { useCallback, useEffect, useMemo, useState } from "react";
import { readIfc, type IfcModel } from "../model3d/ifcRead";
import { cutAt, cutLabel } from "../model3d/levels";
import { buildScene, contextCounts, statusColor, type ContextKind } from "../model3d/scene";
import { animationPeriod, autoScale, caseOptions, formatScale, legendRows, levelsFor, NONE, scaleRange } from "../model3d/sismo";
import type { BuildingModel, ContextInfo, GroupStatus, IfcExport, IfcFile, ModelGroup, ModelPier } from "../model3d/types";
import { hasContext, layersFor, VIEW_LABEL, VIEW_ORDER, viewBounds, viewsAvailable, viewStories, type ViewMode } from "../model3d/views";
import { IfcPanel } from "./IfcPanel";
import { Model3DView } from "./Model3DView";
import { PresentationView } from "./PresentationView";
import { hasMassing } from "../model3d/presentation";

/** What this step needs from the backend; the app wires it to the Rust commands. */
export interface Model3DEngine {
  load: (dir: string) => Promise<BuildingModel>;
  /** `withContext`: also write the ETABS columns, beams and slabs into the IFC (only passed when true). */
  exportIfc: (dir: string, out: string, withContext?: boolean) => Promise<IfcExport>;
  /** `defaultPath`: where the dialog starts (the folder of the last design). */
  pickFolder: (defaultPath?: string | null) => Promise<string | null>;
  /** Read the geometry of the whole open ETABS model into the design folder (`modelo_etabs.json`), with its seismic response.
   * `driftFactor` (only passed when the engineer typed one) is the inelastic factor for the engine's drift check. Read-only on the model. */
  loadContext: (dir: string, driftFactor?: number) => Promise<ContextInfo>;
  /** Ask where to save the IFC; null if the engineer cancelled. */
  pickIfcPath: (defaultName: string) => Promise<string | null>;
  /** Text of an IFC to show: without `path`, `<design folder>/edificio_completo.ifc`. */
  readIfc: (dir: string, path?: string | null) => Promise<IfcFile>;
  /** Ask for an .ifc file to show (the backend only reads the design folder or a file chosen this way); null if cancelled. */
  pickIfc: (dir?: string | null) => Promise<string | null>;
}

export interface OpenGroup { section: string; pier: ModelPier; group: ModelGroup }

const STATUS_LABEL: Record<GroupStatus, string> = { complete: "Completo", revisar: "Revisar", aprobado: "Aprobado" };
const ORDER: GroupStatus[] = ["complete", "revisar", "aprobado"];

const KIND_LABEL: Record<ContextKind, [string, string]> = { column: ["columna", "columnas"], beam: ["viga", "vigas"], slab: ["losa", "losas"], wall: ["muro", "muros"] };

const num = (v: number, digits: number) => v.toLocaleString("es-PE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const asText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const swatch = (s: GroupStatus) => `rgb(${statusColor(s).join(",")})`;

function Summary({ group, pier, onOpen }: { group: ModelGroup; pier: ModelPier; onOpen: (g: OpenGroup) => void }) {
  const ties = group.ties;
  return (
    <aside className="m3d-summary" aria-label={`Resumen de ${pier.pier} ${group.title}`}>
      <h3>{pier.pier} · {group.title}</h3>
      <p>
        <span className="m3d-chip" style={{ background: swatch(group.status) }} />{STATUS_LABEL[group.status]}
        {group.approval ? ` · ${group.approval.engineer}${group.approval.cip ? ` (CIP ${group.approval.cip})` : ""}` : " · SIN APROBAR"}
      </p>
      <dl>
        <dt>Pisos</dt><dd>{group.stories.join(", ")}</dd>
        {group.z_bottom !== null && group.z_top !== null && <><dt>Elevación</dt><dd className="mono">{num(group.z_bottom, 2)} a {num(group.z_top, 2)} m</dd></>}
        {group.found ? (
          <>
            <dt>Armado</dt><dd>{group.layout_label ?? "-"}</dd>
            <dt>Estribos</dt>
            <dd>{ties?.bar ? `${ties.bar}${ties.min_spacing_cm ? ` @ ${ties.min_spacing_cm} cm (mín. en núcleos)` : ""}` : "-"}</dd>
            {group.max_dc !== null && <><dt>D/C máx.</dt><dd className={group.max_dc > 1 ? "bad mono" : "mono"}>{num(group.max_dc, 2)}</dd></>}
            {group.steel_kg !== null && <><dt>Acero</dt><dd className="mono">{num(group.steel_kg, 1)} kg</dd></>}
            {group.shear.length > 0 && (
              <><dt>Corte</dt><dd>{group.shear.map((s) => (s.basement ? `${s.story}: sótano, sin revisión de corte` : `${s.story}: ${s.bar} @ ${s.spacing} cm${s.ok ? "" : " (no cumple)"}`)).join(" · ")}</dd></>
            )}
          </>
        ) : (
          <><dt>Sin armado</dt><dd>{group.reason ?? "ningún armado de la grilla cumple"}</dd></>
        )}
      </dl>
      <button type="button" className="link" aria-label={`Abrir ${pier.pier} ${group.title}`} disabled={!group.section}
        onClick={() => group.section && onOpen({ section: group.section, pier, group })}>Abrir</button>
    </aside>
  );
}

/** Final step: everything designed, placed in the building and drawn in 3D with its rebar, coloured by status.
 * It only shows what the engine designed (placaia model3d); nothing is computed here. */
export function Model3DStep({ desktop, engine, folder: suggested, onOpen }: {
  desktop: boolean;
  engine: Model3DEngine;
  /** Output folder of the last design in this session, loaded as soon as it is known. */
  folder: string | null;
  onOpen: (target: OpenGroup) => void;
}) {
  const [folder, setFolder] = useState<string | null>(null);
  const [model, setModel] = useState<BuildingModel | null>(null);
  const [loads, setLoads] = useState(0); // each (re)load frames the view again
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [cut, setCut] = useState<number | null>(null); // slider position; null = whole building
  const [pickedMode, setPickedMode] = useState<ViewMode | null>(null); // null: the default of the model (whole building when ETABS geometry is there)
  const [showRebar, setShowRebar] = useState(true);
  const [showSlabs, setShowSlabs] = useState(true);
  const [ifcContext, setIfcContext] = useState(false); // include the ETABS columns, beams and slabs in the IFC
  const [loadingContext, setLoadingContext] = useState(false);
  const [caseId, setCaseId] = useState(NONE); // seismic case drawn over the building
  const [scalePick, setScalePick] = useState<number | null>(null); // null: the automatic scale
  const [playing, setPlaying] = useState(false);
  const [factorText, setFactorText] = useState("");
  const [presenting, setPresenting] = useState(false); // Vista Presentación open
  const [ifc, setIfc] = useState<{ file: string; model: IfcModel } | null>(null); // the IFC being shown instead of the model
  const [readingIfc, setReadingIfc] = useState(false);

  const load = useCallback(async (dir: string) => {
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const m = await engine.load(dir);
      setModel(m);
      setLoads((n) => n + 1);
      setSelected(null);
      setCut(null);
      setCaseId(NONE);
      setPlaying(false);
    } catch (e) {
      setModel(null);
      setError(asText(e));
    } finally {
      setLoading(false);
    }
  }, [engine]);

  // Only a new design folder triggers a load.
  useEffect(() => {
    if (suggested) {
      setFolder(suggested);
      void load(suggested);
    }
  }, [suggested, load]);

  const choose = async () => {
    try {
      const dir = await engine.pickFolder(folder);
      if (!dir) return;
      setFolder(dir);
      await load(dir);
    } catch (e) {
      setError(asText(e));
    }
  };

  const exportIfc = async () => {
    if (!folder) return;
    setError(null);
    setNotice(null);
    try {
      const out = await engine.pickIfcPath("edificio.ifc");
      if (!out) return;
      setExporting(true);
      const withContext = ifcContext && !!model && hasContext(model);
      const r = withContext ? await engine.exportIfc(folder, out, true) : await engine.exportIfc(folder, out);
      const extra = withContext ? `, más ${r.columns ?? 0} columnas, ${r.beams ?? 0} vigas y ${r.slabs ?? 0} losas de ETABS` : "";
      setNotice(`IFC guardado en ${r.path}: ${r.storeys} pisos, ${r.walls} muros y ${r.bars} barras${extra}. Lo no aprobado queda marcado como SIN APROBAR en el archivo.`);
    } catch (e) {
      setError(asText(e));
    } finally {
      setExporting(false);
    }
  };

  // "Ver IFC": read the file the app exported (or one the engineer picks) and draw it in the same view.
  const viewIfc = async (choose: boolean) => {
    if (!folder) return;
    setError(null);
    setNotice(null);
    setReadingIfc(true);
    try {
      const picked = choose ? await engine.pickIfc(folder) : null;
      if (choose && !picked) return;
      const file = picked ? await engine.readIfc(folder, picked) : await engine.readIfc(folder);
      setIfc({ file: file.path, model: readIfc(file.text) });
      setSelected(null);
      setPlaying(false);
    } catch (e) {
      setError(asText(e));
    } finally {
      setReadingIfc(false);
    }
  };

  const loadGeometry = async (driftFactor?: number) => {
    if (!folder) return;
    setLoadingContext(true);
    setError(null);
    setNotice(null);
    try {
      const info = driftFactor === undefined ? await engine.loadContext(folder) : await engine.loadContext(folder, driftFactor);
      await load(folder);
      const c = info.counts;
      setNotice(`Geometría de ETABS guardada: ${c.columns ?? 0} columnas, ${c.beams ?? 0} vigas, ${c.slabs ?? 0} losas y ${c.walls ?? 0} muros.`);
    } catch (e) {
      setError(asText(e));
    } finally {
      setLoadingContext(false);
    }
  };

  const groups = useMemo(() => (model ? model.piers.flatMap((p) => p.groups.map((g) => ({ pier: p, group: g }))) : []), [model]);
  const chosen = groups.find((e) => e.group.id === selected) ?? null;
  const available = model ? viewsAvailable(model) : null;
  const mode: ViewMode = model && available && pickedMode && available[pickedMode] ? pickedMode : model && hasContext(model) ? "completo" : "placas";
  const stories = model ? viewStories(model, mode) : [];
  const last = Math.max(0, stories.length - 1);
  const position = cut === null ? last : Math.min(cut, last);
  const cutZ = model ? cutAt(stories, position) : null;
  const layers = layersFor({ mode, showRebar, showSlabs }, !!model && hasContext(model));
  const scene = model ? buildScene(model, cutZ, layers) : null; // cheap: hundreds of boxes at most
  const bounds = model ? viewBounds(model, mode) : null;
  const shown = scene ? contextCounts(scene) : null;
  const shownLabel = shown
    ? (Object.keys(shown) as ContextKind[]).filter((k) => shown[k] > 0).map((k) => `${shown[k]} ${KIND_LABEL[k][shown[k] === 1 ? 0 : 1]}`).join(" · ")
    : "";
  const pickMode = (m: ViewMode) => { setPickedMode(m); setCut(null); };

  // Seismic response of the ETABS model: the selected case moves every element with its story.
  const sismo = model?.context?.sismo ?? null;
  const options = useMemo(() => caseOptions(sismo), [sismo]);
  // The first earthquake case comes selected, so the building moves with a single "Reproducir".
  useEffect(() => { if (caseId === NONE && options.length > 0) setCaseId(options[0].id); }, [options]); // eslint-disable-line react-hooks/exhaustive-deps
  const activeCase = options.find((o) => o.id === caseId) ?? null;
  const levels = useMemo(() => (model?.context && activeCase ? levelsFor(sismo, model.context.stories, activeCase.id) : []), [model, sismo, activeCase]);
  const height = bounds ? bounds.max[2] - bounds.min[2] : 0;
  const radius = bounds ? Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1]) / 2 : 0;
  const auto = useMemo(() => autoScale(levels, height, radius), [levels, height, radius]);
  const range = scaleRange(auto);
  const scale = scalePick ?? auto;
  const period = animationPeriod(activeCase?.period);
  const legend = useMemo(() => (activeCase && activeCase.kind !== "mode" ? legendRows(sismo, activeCase.id) : []), [sismo, activeCase]);
  const checkedDerivas = sismo?.derivas ?? null;
  const pickCase = (id: string) => { setCaseId(id); setScalePick(null); setPlaying(false); };
  const checkDrifts = () => {
    const f = Number(factorText.replace(",", "."));
    if (Number.isFinite(f) && f > 0) void loadGeometry(f);
  };

  return (
    <section className="step-page m3d-step">
      <h1>Modelo 3D de lo diseñado</h1>
      <p className="lede" title="Arrastra para girar, Mayús y arrastrar (o botón derecho) para desplazar, rueda para acercar. Es una vista: los números vienen del motor de cálculo.">Las placas diseñadas en su lugar del edificio, con su armado; el color marca el estado de cada grupo.</p>
      {!desktop && <p className="muted">Disponible en la app de escritorio, con la carpeta de salida de un diseño.</p>}

      <div className="actions m3d-bar">
        <button className="primary" type="button" disabled={!desktop || loading} onClick={choose}>{loading ? "Leyendo…" : "Elegir carpeta de diseño…"}</button>
        {folder && <span className="mono m3d-folder">{folder}</span>}
        {folder && <button type="button" className="link" disabled={loading} onClick={() => load(folder)}>Volver a leer</button>}
        {desktop && folder && (
          <>
            <button type="button" disabled={loading || readingIfc} title="Muestra edificio_completo.ifc de la carpeta: lo que recibe Revit" onClick={() => viewIfc(false)}>{readingIfc ? "Leyendo IFC…" : "Ver IFC"}</button>
            <button type="button" className="link" disabled={loading || readingIfc} onClick={() => viewIfc(true)}>Elegir IFC…</button>
          </>
        )}
        {desktop && folder && model && !hasContext(model) && (
          <button type="button" disabled={loading || loadingContext} onClick={() => loadGeometry()}>
            {loadingContext ? "Leyendo ETABS…" : "Cargar geometría de ETABS"}
          </button>
        )}
        {desktop && folder && model && hasContext(model) && (
          <button type="button" className="link" disabled={loading || loadingContext} onClick={() => loadGeometry()}>
            {loadingContext ? "Leyendo ETABS…" : "Actualizar geometría de ETABS"}
          </button>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      {!model && !ifc && !loading && !error && desktop && <p className="muted">Elige la carpeta de salida de un diseño (la que contiene resultado_*.json).</p>}

      {ifc && (
        <IfcPanel key={ifc.file} file={ifc.file} model={ifc.model} showRebar={showRebar} showSlabs={showSlabs}
          onRebar={setShowRebar} onSlabs={setShowSlabs} onBack={() => setIfc(null)} />
      )}

      {model && !ifc && (
        <>
          <p className="m3d-legend" aria-label="Estados">
            {ORDER.map((s) => (
              <span key={s}><span className="m3d-chip" style={{ background: swatch(s) }} />{STATUS_LABEL[s]} <b>{model.summary[s]}</b></span>
            ))}
            <span className="muted">{model.piers.length} placas · {model.stories.length} pisos</span>
          </p>

          <div className="m3d-views" role="group" aria-label="Vista">
            {VIEW_ORDER.map((v) => (
              <button key={v} type="button" aria-pressed={v === mode} disabled={!available?.[v]}
                title={available?.[v] ? undefined : "Carga la geometría de ETABS para ver esta vista"} onClick={() => pickMode(v)}>{VIEW_LABEL[v]}</button>
            ))}
            <label className="m3d-toggle"><input type="checkbox" checked={showRebar} onChange={(e) => setShowRebar(e.target.checked)} /> Mostrar armado</label>
            <label className="m3d-toggle" title={mode === "completo" ? undefined : "Las losas solo se ven en «Edificio completo»"}>
              <input type="checkbox" checked={showSlabs} disabled={mode !== "completo"} onChange={(e) => setShowSlabs(e.target.checked)} /> Mostrar losas
            </label>
                {options.length > 0 && (
                  <>
                    <label className="field m3d-sismo">Sismo
                      <select value={caseId} onChange={(e) => pickCase(e.target.value)}>
                        <option value={NONE}>Ninguno</option>
                        {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                      </select>
                    </label>
                    {activeCase && levels.length > 0 && (
                      <>
                        <label className="field">Escala × <span className="mono">{formatScale(scale)}</span>
                          <input type="range" min={range.min} max={range.max} step={range.step} value={Math.min(range.max, Math.max(range.min, scale))}
                            aria-valuetext={`×${formatScale(scale)}`} onChange={(e) => setScalePick(Number(e.target.value))} />
                        </label>
                        <button type="button" aria-pressed={playing} onClick={() => setPlaying((p) => !p)}>{playing ? "Pausar" : "Reproducir"}</button>
                      </>
                    )}
                  </>
                )}
            <button type="button" disabled={!hasMassing(model)} title={hasMassing(model) ? undefined : "Carga la geometría de ETABS para ver esta vista"} onClick={() => setPresenting(true)}>Vista Presentación</button>
          </div>
          {presenting && <PresentationView model={model} onClose={() => setPresenting(false)} />}

          <div className="m3d-layout">
            <div className="m3d-stage">
              {scene && bounds && (
                <Model3DView key={`${loads}-${mode}`} scene={scene} bounds={bounds} selected={selected} onSelect={setSelected}
                  sismo={levels.length > 0 ? { levels, scale, playing, period } : null} />
              )}
              {shownLabel && <p className="muted m3d-shown" aria-label="Elementos de ETABS">De ETABS, en gris: {shownLabel}</p>}
              <div className="m3d-controls">
                <label className="field">Corte por piso
                  <input type="range" min={0} max={last} step={1} value={position} disabled={stories.length < 2}
                    aria-valuetext={cutLabel(stories, position)} onChange={(e) => setCut(Number(e.target.value))} />
                </label>
                <span className="mono m3d-cut">{cutLabel(stories, position)}</span>
                {hasContext(model) && (
                  <label className="m3d-toggle"><input type="checkbox" checked={ifcContext} onChange={(e) => setIfcContext(e.target.checked)} /> Incluir columnas, vigas y losas en el IFC</label>
                )}
                <button type="button" className="primary" disabled={!desktop || exporting} onClick={exportIfc}>{exporting ? "Exportando…" : "Exportar IFC (Revit)"}</button>
              </div>
            </div>

            <div className="m3d-side">
              {chosen
                ? <Summary group={chosen.group} pier={chosen.pier} onOpen={onOpen} />
                : <p className="muted m3d-hint">Haz clic en una placa de la vista, o elígela de la lista, para ver su resumen.</p>}
              {legend.length > 0 && (
                <aside className="m3d-drift" aria-label="Deriva por piso">
                  <table>
                    <thead><tr><th>Piso</th><th>cm</th><th>{checkedDerivas ? "Deriva inel." : "Deriva el."}</th><th /></tr></thead>
                    <tbody>
                      {legend.map((r) => (
                        <tr key={r.story} className={r.ok === false ? "bad" : undefined}>
                          <td>{r.story}</td>
                          <td className="mono">{num(r.dispCm, 2)}</td>
                          <td className="mono">{r.drift === null ? "-" : num(r.drift, 4)}</td>
                          <td aria-label={r.ok === null ? "sin verificar" : r.ok ? "cumple" : "no cumple"}>{r.ok === null ? "" : r.ok ? "✓" : "✕"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {checkedDerivas
                    ? <p className="muted" title={checkedDerivas.articulos.map((a) => `${a.reference}${a.verified ? "" : " (sin verificar)"}`).join(" · ")}>
                        Límite {num(checkedDerivas.parametros.limite, 3)} · factor ×{num(checkedDerivas.parametros.factor, 2)} · artículos sin verificar
                      </p>
                    : (
                      <div className="m3d-factor">
                        <label className="field">Factor δ (0.85 R)
                          <input type="text" inputMode="decimal" value={factorText} onChange={(e) => setFactorText(e.target.value)} />
                        </label>
                        <button type="button" disabled={!desktop || loadingContext || !(Number(factorText.replace(",", ".")) > 0)} onClick={checkDrifts}>Verificar</button>
                      </div>
                    )}
                </aside>
              )}
              <ul className="m3d-list" aria-label="Placas">
                {groups.map(({ pier, group }) => (
                  <li key={group.id}>
                    <button type="button" aria-pressed={group.id === selected} onClick={() => setSelected(group.id === selected ? null : group.id)}>
                      <span className="m3d-chip" style={{ background: swatch(group.status) }} />{pier.pier} {group.title}
                      {!group.found && <span className="muted"> · sin armado</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {(model.warnings.length > 0 || (model.context?.warnings.length ?? 0) > 0) && (
            <ul className="articles" aria-label="Avisos">
              {[...model.warnings, ...(model.context?.warnings ?? [])].map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
          {Object.keys(model.skipped).length > 0 && (
            <>
              <h3 className="articles-title">Placas omitidas</h3>
              <ul className="articles">{Object.entries(model.skipped).map(([p, why]) => <li key={p}>{p}: {why}</li>)}</ul>
            </>
          )}
        </>
      )}
    </section>
  );
}
