import { originText } from "../origin";
import type { ApprovalRecord, SectionSource, Sign, Summary } from "../types";

const SIGN_LABEL: Record<Sign, string> = { as_exported: "M como ETABS", inverted: "M invertido" };

/** The drawing title block doubles as the verdict: stamp, governing ratio, and pending signature. */
export function TitleBlock({ name, summary, sign, fc, approved = null, origin = null }: {
  name: string; summary: Summary; sign: Sign; fc: number; approved?: ApprovalRecord | null; origin?: SectionSource | null;
}) {
  return (
    <section className="titleblock" aria-label="Rótulo y resultado">
      <div className="tb-cell tb-name">
        <span className="tb-label">Placa</span>
        <strong>{name}</strong>
      </div>
      <div className="tb-cell">
        <span className="tb-label">Norma</span>
        <span>E.060 · f'c {fc} kg/cm²</span>
      </div>
      {origin && (
        <div className="tb-cell">
          <span className="tb-label">Modelo</span>
          <span>{originText(origin)}</span>
        </div>
      )}
      <div className="tb-cell">
        <span className="tb-label">As · ρ</span>
        <span className="mono">{summary.steel_area.toFixed(1)} cm² · {(summary.rho * 100).toFixed(2)} %</span>
      </div>
      <div className="tb-cell">
        <span className="tb-label">Convención</span>
        <span>{SIGN_LABEL[sign]}</span>
      </div>
      <div className="tb-cell">
        <span className="tb-label">D/C máx</span>
        <span className="mono tb-big">{summary.max_demand_capacity.toFixed(2)}</span>
      </div>
      <div className="tb-cell">
        <span className="tb-label">Fuera del diagrama</span>
        <span className="mono">{summary.failures} de {summary.combinations}</span>
      </div>
      <div className={`tb-stamp ${summary.passes ? "is-pass" : "is-fail"}`} role="status">
        {summary.passes ? "CUMPLE" : "NO CUMPLE"}
      </div>
      <div className="tb-cell tb-sign">
        <span className="tb-label">Ingeniero responsable</span>
        {approved ? (
          <span className="tb-signed">{approved.engineer}<small>{approved.cip ? `CIP ${approved.cip} · ` : ""}registro N° {approved.id}</small></span>
        ) : (
          <span className="muted">Pendiente de firma</span>
        )}
      </div>
    </section>
  );
}
