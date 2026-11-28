import type { Project, SectionSource } from "../types";

export type Files = { cdb: string | null; etabs: string | null };

const fileName = (p: string | null) => (p ? p.split(/[\\/]/).pop() : null);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function storiesOf(project: Project) {
  const s = [...new Set(project.forces.map((f) => f.story))].sort();
  return s.length > 2 ? `${s[0]} a ${s[s.length - 1]}` : s.join(", ");
}

function sourceText(source: SectionSource) {
  const stories = source.stories.length > 0 ? source.stories : source.story ? [source.story] : [];
  const parts = [`Modelo ${source.etabs_model || "sin nombre"}`, `pier ${source.pier}`];
  if (stories.length > 0) parts.push(`pisos de la sección ${stories.join(", ")}`);
  return parts.join(" · ");
}

export function FilesStep({ desktop, files, project, onPick, onExample, onPier, onContinue }: {
  desktop: boolean;
  files: Files;
  project: Project | null;
  onPick: (kind: keyof Files) => void;
  onExample: () => void;
  onPier: (pier: string) => void;
  onContinue: () => void;
}) {
  const steel = project?.wall.section.bars.reduce((s, b) => s + b.area, 0) ?? 0;
  // The forces were read from the section file itself and no table has been chosen to replace them.
  const inSection = project?.forces_in_section === true && !files.etabs;
  return (
    <section className="step-page">
      <h1>Carga la sección y las fuerzas de la placa</h1>
      <p className="lede">
        Necesitas la sección, ya sea el <b>.CDB</b> de CSiCOL o el <b>.json</b> de sección PlacaIA generado desde ETABS,
        y la tabla <b>Pier Forces</b> exportada de ETABS a Excel o CSV. Si la sección PlacaIA ya trae las fuerzas,
        la tabla es opcional. No hace falta tener ETABS instalado.
      </p>

      <div className="slots">
        <div className="slot">
          <span className="slot-kind">Sección · CSiCOL o ETABS</span>
          {desktop ? (
            <button className="file" onClick={() => onPick("cdb")}>{fileName(files.cdb) ?? "Elegir archivo .CDB o .json"}</button>
          ) : (
            <span className="muted">Disponible en la app de escritorio</span>
          )}
          {project && (
            <p className="slot-read">
              {plural(project.wall.section.bars.length, "barra", "barras")} · As {steel.toFixed(1)} cm² ·
              f'c {project.wall.material.fc} · fy {project.wall.material.fy} kg/cm²
            </p>
          )}
          {project?.section_source && <p className="slot-read">{sourceText(project.section_source)}</p>}
        </div>
        <div className="slot">
          <span className="slot-kind">{inSection ? "Fuerzas · en el archivo de sección" : "Fuerzas · ETABS Pier Forces"}</span>
          {desktop ? (
            <button className="file" onClick={() => onPick("etabs")}>
              {fileName(files.etabs) ?? (inSection ? "Usar otra tabla .xlsx o .csv (opcional)" : "Elegir .xlsx o .csv")}
            </button>
          ) : (
            <span className="muted">Disponible en la app de escritorio</span>
          )}
          {project && (
            <p className="slot-read">
              {plural(project.forces.length, "combinación", "combinaciones")} · pisos {storiesOf(project)}
              {project.piers.length > 1 ? (
                <label className="field inline">
                  · pier
                  <select value={project.pier ?? ""} onChange={(e) => onPier(e.target.value)}>
                    {project.piers.map((p) => <option key={p}>{p}</option>)}
                  </select>
                </label>
              ) : (
                <> · pier {project.pier}</>
              )}
            </p>
          )}
        </div>
      </div>

      <div className="actions">
        <button className="link" onClick={onExample}>Usar archivos de ejemplo (placa P1A)</button>
        <button className="primary" disabled={!project} onClick={onContinue}>Continuar</button>
      </div>
    </section>
  );
}
