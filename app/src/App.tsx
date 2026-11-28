import { useEffect, useMemo, useState } from "react";
import * as api from "./api";
import { CombosTable } from "./components/CombosTable";
import { FilesStep, type Files } from "./components/FilesStep";
import { InteractionChart } from "./components/InteractionChart";
import { SectionView } from "./components/SectionView";
import { SignStep } from "./components/SignStep";
import { Stepper, type StepId } from "./components/Stepper";
import { TitleBlock } from "./components/TitleBlock";
import type { Analysis, Axis, Project, Sign } from "./types";
import "./App.css";

const SIGN_LABEL: Record<Sign, string> = { as_exported: "Como ETABS", inverted: "Invertido" };

export default function App() {
  const [step, setStep] = useState<StepId>("files");
  const [files, setFiles] = useState<Files>({ cdb: null, etabs: null });
  const [project, setProject] = useState<Project | null>(null);
  const [choice, setChoice] = useState<Sign | null>(null); // selected in step 2
  const [sign, setSign] = useState<Sign | null>(null); // confirmed; drives the analysis
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [axis, setAxis] = useState<Axis>("strong");
  const [error, setError] = useState<string | null>(null);

  const reachable = useMemo(() => {
    const s = new Set<StepId>(["files"]);
    if (project) s.add("sign");
    if (project && sign) s.add("results");
    return s;
  }, [project, sign]);

  // A new project invalidates the confirmed sign and the verdict.
  const adopt = (p: Project) => {
    setProject(p);
    setSign(null);
    setChoice(null);
    setAnalysis(null);
    setError(null);
  };

  const fail = (e: unknown) => setError(String(e));

  const loadFiles = async (f: Files, pier?: string) => {
    if (!f.cdb || !f.etabs) return;
    try {
      adopt(await api.openProject(f.cdb, f.etabs, pier));
    } catch (e) {
      setProject(null);
      fail(e);
    }
  };

  const pick = async (kind: keyof Files) => {
    const path = kind === "cdb"
      ? await api.pickFile("Sección de CSiCOL", ["CDB", "cdb"])
      : await api.pickFile("Fuerzas de pier de ETABS", ["xlsx", "xls", "csv"]);
    if (!path) return;
    const next = { ...files, [kind]: path };
    setFiles(next);
    await loadFiles(next);
  };

  const useExample = () => {
    setFiles({ cdb: null, etabs: null });
    api.openDemo().then(adopt, fail);
  };

  useEffect(() => {
    if (step !== "results" || !sign) return;
    let live = true;
    api.analyze(sign).then((a) => live && setAnalysis(a), fail);
    return () => { live = false; };
  }, [step, sign]);

  return (
    <div className="sheet">
      <header className="toolbar">
        <div className="brand">Placa<span>IA</span></div>
        <Stepper current={step} reachable={reachable} onGo={setStep} />
      </header>

      {error && <p className="error" role="alert">{error}</p>}

      {step === "files" && (
        <FilesStep
          desktop={api.desktop}
          files={files}
          project={project}
          onPick={pick}
          onExample={useExample}
          onPier={(p) => loadFiles(files, p)}
          onContinue={() => setStep("sign")}
        />
      )}

      {step === "sign" && project && (
        <SignStep
          wall={project.wall}
          value={choice}
          onChange={setChoice}
          onBack={() => setStep("files")}
          onContinue={() => { setSign(choice); setStep("results"); }}
        />
      )}

      {step === "results" && project && sign && (
        <main className="board">
          <section className="panel panel-section">
            <div className="panel-head">
              <h2>Sección <small>planta · cm</small></h2>
              <span className="sign-chip">
                Signo de M: <b>{SIGN_LABEL[sign]}</b>
                <button className="link" onClick={() => setStep("sign")}>Cambiar signo</button>
              </span>
            </div>
            <SectionView wall={project.wall} />
          </section>

          {analysis && (
            <TitleBlock name={project.name} summary={analysis.summary} sign={sign} fc={project.wall.material.fc} />
          )}

          <section className="panel panel-table">
            <h2>Combinaciones <small>{project.forces.length} de ETABS</small></h2>
            {analysis && <CombosTable rows={analysis.checks} />}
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
        </main>
      )}
    </div>
  );
}
