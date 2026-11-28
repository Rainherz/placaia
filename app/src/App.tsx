import { useCallback, useEffect, useState } from "react";
import * as api from "./api";
import { CombosTable } from "./components/CombosTable";
import { InteractionChart } from "./components/InteractionChart";
import { SectionView } from "./components/SectionView";
import { TitleBlock } from "./components/TitleBlock";
import type { Analysis, Axis, Project, Sign } from "./types";
import "./App.css";

type Files = { cdb: string | null; etabs: string | null };
const fileName = (p: string | null) => (p ? p.split(/[\\/]/).pop() : null);

export default function App() {
  const [files, setFiles] = useState<Files>({ cdb: null, etabs: null });
  const [project, setProject] = useState<Project | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [sign, setSign] = useState<Sign>("as_exported");
  const [axis, setAxis] = useState<Axis>("strong");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (f: Files, pier?: string) => {
    if (!f.cdb || !f.etabs) return;
    try {
      setError(null);
      setProject(await api.openProject(f.cdb, f.etabs, pier));
    } catch (e) {
      setProject(null);
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    if (!api.desktop) api.openDemo().then(setProject, (e) => setError(String(e)));
  }, []);

  useEffect(() => {
    if (!project) return setAnalysis(null);
    api.analyze(sign).then(setAnalysis, (e) => setError(String(e)));
  }, [project, sign]);

  const pick = async (kind: keyof Files) => {
    const path = kind === "cdb"
      ? await api.pickFile("Sección de CSiCOL", ["CDB", "cdb"])
      : await api.pickFile("Fuerzas de pier de ETABS", ["xlsx", "xls", "csv"]);
    if (!path) return;
    const next = { ...files, [kind]: path };
    setFiles(next);
    await load(next);
  };

  return (
    <div className="sheet">
      <header className="toolbar">
        <div className="brand">Placa<span>IA</span></div>
        {api.desktop ? (
          <>
            <button className="file" onClick={() => pick("cdb")}>
              <span className="file-kind">Sección</span>{fileName(files.cdb) ?? "Abrir .CDB"}
            </button>
            <button className="file" onClick={() => pick("etabs")}>
              <span className="file-kind">Fuerzas ETABS</span>{fileName(files.etabs) ?? "Abrir .xlsx / .csv"}
            </button>
          </>
        ) : (
          <p className="demo-note">Demostración con la placa P1A. En la app de escritorio puedes abrir tus propios archivos.</p>
        )}
        {project && project.piers.length > 1 && (
          <label className="field">
            Pier
            <select value={project.pier ?? ""} onChange={(e) => load(files, e.target.value)}>
              {project.piers.map((p) => <option key={p}>{p}</option>)}
            </select>
          </label>
        )}
        <div className="segmented" role="group" aria-label="Convención de signo de M">
          <span className="seg-label">Signo de M</span>
          <button aria-pressed={sign === "as_exported"} onClick={() => setSign("as_exported")}>Como ETABS</button>
          <button aria-pressed={sign === "inverted"} onClick={() => setSign("inverted")}>Invertido</button>
        </div>
      </header>

      {error && <p className="error" role="alert">{error}</p>}

      {!project ? (
        <section className="empty">
          <h1>Abre la sección y las fuerzas de la placa</h1>
          <p>Necesitas el archivo <b>.CDB</b> de CSiCOL y la tabla <b>Pier Forces</b> exportada de ETABS a Excel o CSV. No hace falta tener ETABS instalado.</p>
        </section>
      ) : (
        <main className="board">
          <section className="panel panel-section">
            <h2>Sección <small>planta · cm</small></h2>
            <SectionView wall={project.wall} />
          </section>

          <section className="panel panel-chart">
            <div className="panel-head">
              <h2>Diagrama de interacción <small>E.060 · φ</small></h2>
              <div className="segmented small" role="group" aria-label="Eje">
                <button aria-pressed={axis === "strong"} onClick={() => setAxis("strong")}>0° · M3</button>
                <button aria-pressed={axis === "weak"} onClick={() => setAxis("weak")}>90° · M2</button>
              </div>
            </div>
            {analysis && <InteractionChart diagram={analysis[axis]} rows={analysis.checks} axis={axis} />}
            <p className="chart-key">
              <span className="k k-design" />Diseño φPn–φMn
              <span className="k k-nominal" />Nominal
              <span className="k k-fail" />Fuera del diagrama
            </p>
          </section>

          <section className="panel panel-table">
            <h2>Combinaciones <small>{project.forces.length} de ETABS</small></h2>
            {analysis && <CombosTable rows={analysis.checks} />}
          </section>

          {analysis && (
            <TitleBlock name={project.name} summary={analysis.summary} sign={sign} fc={project.wall.material.fc} />
          )}
        </main>
      )}
    </div>
  );
}
