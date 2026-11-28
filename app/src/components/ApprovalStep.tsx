import { useState } from "react";
import type { ModelData } from "../assistant";
import { originText } from "../origin";
import type { ApprovalRecord, ApprovalRequest, Project, Sign, Summary } from "../types";

const SIGN_LABEL: Record<Sign, string> = { as_exported: "Como ETABS", inverted: "Invertido" };
const short = (sha: string) => sha.slice(0, 8);
const when = (iso: string) =>
  new Date(iso).toLocaleString("es-PE", { dateStyle: "medium", timeStyle: "short", hour12: false });

/** Step 4: the engineer signs. The backend recomputes the verdict before recording anything. */
export function ApprovalStep({ project, summary, sign, modelData, history, approved, locked, onApprove }: {
  project: Project;
  summary: Summary;
  sign: Sign;
  modelData: ModelData;
  history: ApprovalRecord[];
  approved: ApprovalRecord | null;
  locked: boolean;
  onApprove: (r: ApprovalRequest) => Promise<ApprovalRecord>;
}) {
  const [engineer, setEngineer] = useState("");
  const [cip, setCip] = useState("");
  const [notes, setNotes] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const blocked = !summary.passes;
  const ready = !blocked && !locked && !approved && engineer.trim() !== "" && confirmed && !busy;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onApprove({
        engineer: engineer.trim(),
        cip: cip.trim() || null,
        notes: notes.trim(),
        sign_confirmed: confirmed,
        hm: modelData.hm ?? null,
        delta_u: modelData.delta_u ?? null,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="step-page approval">
      <h1>Aprueba el diseño de la placa {project.name}</h1>
      <p className="lede">
        Con tu aprobación queda registrado quién aprobó, cuándo, el resultado del motor y la huella de los archivos
        usados. PlacaIA vuelve a verificar la placa antes de guardar.
      </p>

      <dl className="calc-out approval-summary">
        <dt>Flexocompresión</dt>
        <dd className={summary.passes ? "ok" : "bad"}>
          {summary.passes ? "Cumple" : "No cumple"} · D/C máx {summary.max_demand_capacity.toFixed(2)} · {summary.combinations} combinaciones
        </dd>
        <dt>Signo de M</dt><dd>{SIGN_LABEL[sign]}</dd>
        <dt>hm · δu</dt>
        <dd className="mono">{modelData.hm ? `${modelData.hm} m` : "no ingresado"} · {modelData.delta_u ? `${modelData.delta_u} cm` : "no ingresado"}</dd>
        {project.section_source && <><dt>Modelo ETABS</dt><dd className="mono">{originText(project.section_source)}</dd></>}
        <dt>Sección</dt><dd className="mono">{project.sources.cdb.name} · sha256 {short(project.sources.cdb.sha256)}</dd>
        <dt>Fuerzas</dt><dd className="mono">{project.sources.etabs.name} · sha256 {short(project.sources.etabs.sha256)}</dd>
      </dl>

      {blocked && (
        <p className="error">
          No se puede aprobar: {summary.failures} de {summary.combinations} combinaciones quedan fuera del diagrama.
          Revisa el armado o la convención de signo.
        </p>
      )}
      {locked && <p className="note">La aprobación se registra en la app de escritorio, con tus propios archivos.</p>}

      {approved ? (
        <p className="notice" role="status">
          Aprobado por {approved.engineer}{approved.cip ? ` (CIP ${approved.cip})` : ""} el {when(approved.created_at)}. Registro N° {approved.id}.
        </p>
      ) : (
        <form className="approval-form" onSubmit={(e) => { e.preventDefault(); if (ready) submit(); }}>
          <label className="field">Ingeniero responsable
            <input value={engineer} disabled={blocked || locked} onChange={(e) => setEngineer(e.target.value)} placeholder="Nombre y apellidos" />
          </label>
          <label className="field">CIP (opcional)
            <input value={cip} disabled={blocked || locked} onChange={(e) => setCip(e.target.value)} inputMode="numeric" />
          </label>
          <label className="field wide">Notas
            <input value={notes} disabled={blocked || locked} onChange={(e) => setNotes(e.target.value)} placeholder="Ej.: verificado contra el plano P-01" />
          </label>
          <label className="check">
            <input type="checkbox" checked={confirmed} disabled={blocked || locked} onChange={(e) => setConfirmed(e.target.checked)} />
            Revisé la convención de signo con el eje local del pier en ETABS.
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" type="submit" disabled={!ready}>Aprobar y registrar</button>
        </form>
      )}

      {history.length > 0 && (
        <>
          <h2 className="history-title">Aprobaciones registradas</h2>
          <div className="table-wrap history">
            <table>
              <thead>
                <tr><th>N°</th><th>Fecha</th><th>Placa</th><th>Signo</th><th className="num">D/C</th><th>Ingeniero</th><th>Archivos</th></tr>
              </thead>
              <tbody>
                {history.map((r) => (
                  <tr key={r.id}>
                    <td className="num">{r.id}</td>
                    <td>{when(r.created_at)}</td>
                    <td>{r.pier}</td>
                    <td>{SIGN_LABEL[r.sign]}</td>
                    <td className="num">{r.max_demand_capacity.toFixed(2)}</td>
                    <td>{r.engineer}{r.cip ? ` · CIP ${r.cip}` : ""}</td>
                    <td className="mono">{short(r.cdb.sha256)} · {short(r.etabs.sha256)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
