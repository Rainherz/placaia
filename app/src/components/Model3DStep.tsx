import { useCallback, useEffect, useMemo, useState } from "react";
import { cutAt, cutLabel } from "../model3d/levels";
import { statusColor } from "../model3d/scene";
import type { BuildingModel, GroupStatus, IfcExport, ModelGroup, ModelPier } from "../model3d/types";
import { Model3DView } from "./Model3DView";

/** What this step needs from the backend; the app wires it to the Rust commands. */
export interface Model3DEngine {
  load: (dir: string) => Promise<BuildingModel>;
  exportIfc: (dir: string, out: string) => Promise<IfcExport>;
  pickFolder: () => Promise<string | null>;
  /** Ask where to save the IFC; null if the engineer cancelled. */
  pickIfcPath: (defaultName: string) => Promise<string | null>;
}

export interface OpenGroup { section: string; pier: ModelPier; group: ModelGroup }

const STATUS_LABEL: Record<GroupStatus, string> = { complete: "Completo", revisar: "Revisar", aprobado: "Aprobado" };
const ORDER: GroupStatus[] = ["complete", "revisar", "aprobado"];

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
              <><dt>Corte</dt><dd>{group.shear.map((s) => `${s.story}: ${s.bar} @ ${s.spacing} cm${s.ok ? "" : " (no cumple)"}`).join(" · ")}</dd></>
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
      const dir = await engine.pickFolder();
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
      const r = await engine.exportIfc(folder, out);
      setNotice(`IFC guardado en ${r.path}: ${r.storeys} pisos, ${r.walls} muros y ${r.bars} barras. Lo no aprobado queda marcado como SIN APROBAR en el archivo.`);
    } catch (e) {
      setError(asText(e));
    } finally {
      setExporting(false);
    }
  };

  const groups = useMemo(() => (model ? model.piers.flatMap((p) => p.groups.map((g) => ({ pier: p, group: g }))) : []), [model]);
  const chosen = groups.find((e) => e.group.id === selected) ?? null;
  const last = model ? Math.max(0, model.stories.length - 1) : 0;
  const position = cut === null ? last : Math.min(cut, last);
  const cutZ = model ? cutAt(model.stories, position) : null;

  return (
    <section className="step-page m3d-step">
      <h1>Modelo 3D de lo diseñado</h1>
      <p className="lede">
        Todas las placas diseñadas, en su lugar del edificio y con su armado longitudinal. El color marca el estado de cada grupo de pisos.
        Arrastra para girar, Mayús y arrastrar (o botón derecho) para desplazar, y la rueda para acercar. Es una vista: los números vienen del motor de cálculo.
      </p>
      {!desktop && <p className="muted">Disponible en la app de escritorio, con la carpeta de salida de un diseño.</p>}

      <div className="actions m3d-bar">
        <button className="primary" type="button" disabled={!desktop || loading} onClick={choose}>{loading ? "Leyendo…" : "Elegir carpeta de diseño…"}</button>
        {folder && <span className="mono m3d-folder">{folder}</span>}
        {folder && <button type="button" className="link" disabled={loading} onClick={() => load(folder)}>Volver a leer</button>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      {!model && !loading && !error && desktop && <p className="muted">Elige la carpeta de salida de un diseño (la que contiene resultado_*.json).</p>}

      {model && (
        <>
          <p className="m3d-legend" aria-label="Estados">
            {ORDER.map((s) => (
              <span key={s}><span className="m3d-chip" style={{ background: swatch(s) }} />{STATUS_LABEL[s]} <b>{model.summary[s]}</b></span>
            ))}
            <span className="muted">{model.piers.length} placas · {model.stories.length} pisos</span>
          </p>

          <div className="m3d-layout">
            <div className="m3d-stage">
              <Model3DView key={loads} model={model} cutZ={cutZ} selected={selected} onSelect={setSelected} />
              <div className="m3d-controls">
                <label className="field">Corte por piso
                  <input type="range" min={0} max={last} step={1} value={position} disabled={model.stories.length < 2}
                    aria-valuetext={cutLabel(model.stories, position)} onChange={(e) => setCut(Number(e.target.value))} />
                </label>
                <span className="mono m3d-cut">{cutLabel(model.stories, position)}</span>
                <button type="button" className="primary" disabled={!desktop || exporting} onClick={exportIfc}>{exporting ? "Exportando…" : "Exportar IFC (Revit)"}</button>
              </div>
            </div>

            <div className="m3d-side">
              {chosen
                ? <Summary group={chosen.group} pier={chosen.pier} onOpen={onOpen} />
                : <p className="muted m3d-hint">Haz clic en una placa de la vista, o elígela de la lista, para ver su resumen.</p>}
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

          {model.warnings.length > 0 && (
            <ul className="articles" aria-label="Avisos">{model.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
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
