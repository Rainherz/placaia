import { useState } from "react";
import type { Revision, SizeLimits, Zone } from "../types";

const ZONE: Record<Zone, string> = { low_end: "extremo izquierdo", web: "alma", high_end: "extremo derecho" };
const ZONES: Zone[] = ["low_end", "web", "high_end"];
const CORE_MIN = ['5/8"', '3/4"', '1"'];
const MAX = ['3/4"', '1"', '1 3/8"'];

/** The engine's layout proposal, inside the assistant panel. The engine computes it (no AI key
 * needed); the engineer accepts, rejects or asks for a change by keeping zones as they are. While
 * it is pending the main view previews the proposed layout. */
export function ProposalCard({ proposal, locked, coreLength, sizes, busy, failing, onPropose, onAccept, onReject, onRevert, onToggleLock, onCoreLength, onSizes }: {
  proposal: Revision | null;
  locked: Zone[];
  /** Equal length (cm) asked for both cores, or null to leave them as they are. */
  coreLength: number | null;
  sizes: SizeLimits;
  busy: boolean;
  /** The current layout leaves combinations outside the diagram. */
  failing: boolean;
  onPropose: () => void;
  onAccept: (id: number) => void;
  onReject: () => void;
  onRevert: (id: number) => void;
  onToggleLock: (z: Zone) => void;
  onCoreLength: (cm: number | null) => void;
  onSizes: (s: SizeLimits) => void;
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
            <b>{s.action === "upsize" ? "↑" : s.action === "downsize" ? "↓" : "↔"} {ZONE[s.zone]}</b>{" "}
            <span className="mono">{s.changes.map((c) => `${c.count} Ø${c.from} → Ø${c.to}`).join(", ")}</span>
          </li>
        ))}
        {steps.length === 0 && <li className="muted">Sin cambios posibles con estas condiciones.</li>}
      </ol>
      {proposal.steps.locked.length > 0 && (
        <p className="muted small">Sin tocar: {proposal.steps.locked.map((z) => ZONE[z]).join(", ")}.</p>
      )}
      {proposal.steps.core_length_low != null && proposal.steps.core_length_low === proposal.steps.core_length_high && (
        <p className="muted small">Núcleos de {proposal.steps.core_length_low} cm en ambos extremos.</p>
      )}
      {(proposal.steps.core_min_size || proposal.steps.max_size) && (
        <p className="muted small">
          {[proposal.steps.core_min_size && `Núcleos con Ø${proposal.steps.core_min_size} como mínimo`,
            proposal.steps.max_size && `Ø${proposal.steps.max_size} como máximo`].filter(Boolean).join(" · ")}.
        </p>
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
              <label className="field core-length">
                Igualar ambos núcleos a (cm)
                <input
                  type="number" min="20" step="5" value={coreLength ?? ""} placeholder="sin cambio"
                  onChange={(e) => onCoreLength(e.target.value === "" ? null : Number(e.target.value))}
                />
              </label>
              <div className="size-limits">
                <label className="field core-length">
                  Diámetro mínimo en núcleos
                  <select value={sizes.min ?? ""} onChange={(e) => onSizes({ ...sizes, min: e.target.value || null })}>
                    <option value="">sin cambio</option>
                    {CORE_MIN.map((d) => <option key={d} value={d}>Ø{d}</option>)}
                  </select>
                </label>
                <label className="field core-length">
                  Diámetro máximo
                  <select value={sizes.max ?? ""} onChange={(e) => onSizes({ ...sizes, max: e.target.value || null })}>
                    <option value="">sin límite</option>
                    {MAX.map((d) => <option key={d} value={d}>Ø{d}</option>)}
                  </select>
                </label>
              </div>
              <button className="primary" disabled={busy} onClick={onPropose}>Volver a proponer</button>
              <p className="muted small">¿Otro cambio? Escríbelo al asistente abajo, por ejemplo: "no toques el alma y usa núcleos de 150 cm".</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
