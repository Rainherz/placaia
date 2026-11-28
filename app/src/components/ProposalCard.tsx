import { useState } from "react";
import type { Revision, Zone } from "../types";

const ZONE: Record<Zone, string> = { low_end: "extremo izquierdo", web: "alma", high_end: "extremo derecho" };
const ZONES: Zone[] = ["low_end", "web", "high_end"];

/** The engine's layout proposal, inside the assistant panel. The engine computes it (no AI key
 * needed); the engineer accepts, rejects or asks for a change by keeping zones as they are. While
 * it is pending the main view previews the proposed layout. */
export function ProposalCard({ proposal, locked, busy, failing, onPropose, onAccept, onReject, onRevert, onToggleLock }: {
  proposal: Revision | null;
  locked: Zone[];
  busy: boolean;
  /** The current layout leaves combinations outside the diagram. */
  failing: boolean;
  onPropose: () => void;
  onAccept: (id: number) => void;
  onReject: () => void;
  onRevert: (id: number) => void;
  onToggleLock: (z: Zone) => void;
}) {
  const [suggest, setSuggest] = useState(false);

  if (!proposal) {
    return (
      <section className="proposal" aria-label="Propuesta de armado">
        <h3>Propuesta de armado</h3>
        <p className="muted">
          {failing
            ? "La placa no cumple. El motor puede subir diámetros solo donde las cargas salen del diagrama y bajarlos donde sobra."
            : "La placa cumple. El motor puede aligerar el armado donde hay margen, sin dejar ninguna combinación fuera."}
        </p>
        <button className="primary" disabled={busy} onClick={onPropose}>Proponer armado</button>
      </section>
    );
  }

  const { before, after } = proposal;
  const pct = ((after.steel_area - before.steel_area) / before.steel_area) * 100;
  const steps = proposal.steps.steps;
  return (
    <section className="proposal" aria-label="Propuesta de armado" data-state={proposal.applied ? "accepted" : "pending"}>
      <h3>{proposal.applied ? `Aceptada · rev. ${proposal.id}` : `Propuesta del motor · rev. ${proposal.id}`}</h3>
      <dl className="proposal-metrics">
        <dt>Acero</dt>
        <dd className="mono">{before.steel_area.toFixed(1)} → {after.steel_area.toFixed(1)} cm² <b className={pct <= 0 ? "ok" : "bad"}>{pct < 0 ? "−" : "+"}{Math.abs(pct).toFixed(1)} %</b></dd>
        <dt>D/C máx</dt>
        <dd className="mono">{before.max_demand_capacity.toFixed(2)} → <b className={after.passes ? "ok" : "bad"}>{after.max_demand_capacity.toFixed(2)}</b></dd>
        <dt>Fuera</dt>
        <dd className="mono">{before.failures} → <b className={after.failures === 0 ? "ok" : "bad"}>{after.failures}</b> de las combinaciones</dd>
      </dl>
      <ol className="proposal-steps">
        {steps.map((s, i) => (
          <li key={i} data-action={s.action} title={s.reason}>
            <b>{s.action === "upsize" ? "↑" : "↓"} {ZONE[s.zone]}</b>{" "}
            <span className="mono">{s.changes.map((c) => `${c.count} Ø${c.from} → Ø${c.to}`).join(", ")}</span>
          </li>
        ))}
        {steps.length === 0 && <li className="muted">Sin cambios posibles con estas condiciones.</li>}
      </ol>
      {proposal.steps.locked.length > 0 && (
        <p className="muted small">Sin tocar: {proposal.steps.locked.map((z) => ZONE[z]).join(", ")}.</p>
      )}

      {proposal.applied ? (
        <div className="proposal-actions">
          <button className="link" disabled={busy} onClick={() => onRevert(proposal.id)}>Deshacer (volver al armado original)</button>
        </div>
      ) : (
        <>
          <p className="note">La vista principal muestra la propuesta: revisa la sección, el diagrama y el detalle antes de decidir.</p>
          <div className="proposal-actions">
            <button className="primary" disabled={busy || !after.passes} onClick={() => onAccept(proposal.id)}>Aceptar</button>
            <button className="secondary" disabled={busy} onClick={onReject}>Rechazar</button>
            <button className="secondary" aria-expanded={suggest} disabled={busy} onClick={() => setSuggest((v) => !v)}>Sugerir cambio</button>
          </div>
          {suggest && (
            <div className="proposal-suggest">
              <span className="muted small">No tocar:</span>
              <div className="chips">
                {ZONES.map((z) => (
                  <button key={z} aria-pressed={locked.includes(z)} onClick={() => onToggleLock(z)}>{ZONE[z]}</button>
                ))}
              </div>
              <button className="primary" disabled={busy} onClick={onPropose}>Volver a proponer</button>
              <p className="muted small">¿Otro cambio? Escríbelo al asistente abajo, por ejemplo: "usa 3/4\" como mínimo en los núcleos".</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
