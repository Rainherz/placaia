import type { Revision, Wall, Zone } from "../types";
import { ArmadoDrawing } from "./ArmadoDrawing";

const ZONE: Record<Zone, string> = { low_end: "extremo izquierdo", web: "alma", high_end: "extremo derecho" };
const f1 = (v: number) => v.toFixed(1);

/** Engine correction / lightening of the layout, with the version before and after side by side. */
export function RedesignPanel({ wall, title, subtitle, proposal, busy, onPropose, onApply, onRevert }: {
  wall: Wall;
  title: string;
  subtitle: string;
  proposal: Revision | null;
  busy: boolean;
  onPropose: () => void;
  onApply: (id: number) => void;
  onRevert: (id: number) => void;
}) {
  if (!proposal) {
    return (
      <div className="redesign">
        <p className="lede">
          PlacaIA sube diámetros solo en la zona donde las cargas salen del diagrama y baja donde sobra capacidad,
          sin mover ninguna barra. Cada versión queda registrada; aplicarla es tu decisión.
        </p>
        <button className="primary" disabled={busy} onClick={onPropose}>Corregir y optimizar armado</button>
      </div>
    );
  }
  const { before, after } = proposal;
  const pct = ((after.steel_area - before.steel_area) / before.steel_area) * 100;
  const changed = [...new Set(proposal.steps.map((s) => s.zone))];
  const row = (label: string, a: string, b: string, good?: boolean) => (
    <tr><th>{label}</th><td>{a}</td><td className={good === undefined ? undefined : good ? "ok" : "bad"}>{b}</td></tr>
  );
  return (
    <div className="redesign">
      <table className="compare">
        <thead><tr><th /><th>Antes</th><th>Después</th></tr></thead>
        <tbody>
          {row("Acero longitudinal", `${f1(before.steel_area)} cm²`, `${f1(after.steel_area)} cm²`)}
          {row("Variación de acero", "", `${pct < 0 ? "−" : "+"}${Math.abs(pct).toFixed(1)} %`, pct <= 0)}
          {row("D/C máx", before.max_demand_capacity.toFixed(2), after.max_demand_capacity.toFixed(2), after.max_demand_capacity <= 1)}
          {row("Fuera del diagrama", String(before.failures), String(after.failures), after.failures === 0)}
          {row("Estado", before.passes ? "Cumple" : "No cumple", after.passes ? "Cumple" : "No cumple", after.passes)}
        </tbody>
      </table>

      <ol className="steps-log">
        {proposal.steps.map((s, i) => (
          <li key={i} data-action={s.action}>
            <b>{s.action === "upsize" ? "↑ Sube" : "↓ Baja"} · {ZONE[s.zone]}</b>{" "}
            <span className="mono">{s.changes.map((c) => `${c.count} Ø${c.from} → Ø${c.to}`).join(", ")}</span>
            <span className="muted"> — {s.reason}</span>
          </li>
        ))}
        {proposal.steps.length === 0 && <li className="muted">El armado ya cumple y no tiene margen para aligerarse.</li>}
      </ol>

      <div className="versions">
        <figure>
          <figcaption>Versión actual</figcaption>
          <ArmadoDrawing wall={wall} section={proposal.section_before} zones={after.zones} title={title} subtitle={subtitle} />
        </figure>
        <figure>
          <figcaption>Propuesta PlacaIA · rev. {proposal.id}</figcaption>
          <ArmadoDrawing wall={wall} section={proposal.section_after} zones={after.zones} title={title} subtitle={subtitle} highlight={changed} />
        </figure>
      </div>

      <div className="actions">
        <span className="muted">Registro de la revisión: {new Date(proposal.created_at).toLocaleString("es-PE", { hour12: false })} · motor {proposal.engine_version}</span>
        {proposal.applied ? (
          <button className="link" disabled={busy} onClick={() => onRevert(proposal.id)}>Volver al armado original</button>
        ) : (
          <button className="primary" disabled={busy || !after.passes} onClick={() => onApply(proposal.id)}>Aplicar propuesta</button>
        )}
      </div>
    </div>
  );
}
