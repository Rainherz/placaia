import type { EtabsAlternative, EtabsImprovement } from "../types";

const num = (v: number, digits: number) => v.toLocaleString("es-PE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signed = (v: number, digits: number) => (Math.abs(v) < 10 ** -digits / 2 ? num(0, digits) : `${v > 0 ? "+" : "−"}${num(Math.abs(v), digits)}`);

export const DECISION_BADGE = "requiere decisión del ingeniero";

const files = (a: EtabsAlternative) =>
  [`${a.files.sections.length} ${a.files.sections.length === 1 ? "sección" : "secciones"}`, `${a.files.dxf.length} DXF`, `${a.files.memoria.length} memoria${a.files.memoria.length === 1 ? "" : "s"}`].join(" · ");

/** Current design against the alternatives the engine evaluated, best first. The Mua criterion and the
 * structural change are flagged as the engineer's decision; nothing here is applied until a button is
 * pressed, and nothing is approved or written to ETABS. */
export function ImproveCard({ improvement, onUse, onClose }: {
  improvement: EtabsImprovement;
  onUse: (alternative: EtabsAlternative) => void;
  onClose: () => void;
}) {
  const all = [improvement.baseline, ...improvement.alternatives];
  const rows = improvement.ranking.map((id) => all.find((a) => a.id === id)).filter((a): a is EtabsAlternative => a !== undefined);
  const sc = improvement.section_change;
  return (
    <section className="improve-card" aria-label={`Mejoras de ${improvement.pier}`}>
      <div className="improve-head">
        <h3>Mejorar {improvement.pier}: diseño actual frente a alternativas</h3>
        <button type="button" className="link" onClick={onClose}>Cerrar comparación</button>
      </div>
      <p className="muted improve-hint">
        Todas las cifras salen del motor, ordenadas por: completo, corte, acero y D/C. Elegir una alternativa solo reemplaza esta fila
        para que la revises; nada se escribe en ETABS ni se aprueba.
      </p>
      <div className="table-wrap etabs-table">
        <table aria-label={`Comparación de alternativas de ${improvement.pier}`}>
          <thead>
            <tr>
              <th>Opción</th><th className="num">Acero (kg)</th><th className="num">Δ kg</th><th className="num">D/C máx.</th>
              <th className="num">Δ D/C</th><th>Corte</th><th>Estado</th><th>Qué cambia</th><th>Archivos</th><th />
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => {
              const current = a.kind === "baseline";
              return (
                <tr key={a.id} data-state={a.complete && a.shear_ok ? "pass" : "fail"}>
                  <td>
                    <b>{a.label}</b>
                    {improvement.suggested === a.id && <span className="badge badge-suggested">Sugerida</span>}
                    {a.requires_engineer_decision && <span className="badge badge-decision">{DECISION_BADGE}</span>}
                  </td>
                  <td className="num">{num(a.steel_total_kg, 1)}</td>
                  <td className="num">{current ? "-" : signed(a.delta_steel_kg, 1)}</td>
                  <td className={`num${a.max_demand_capacity > 1 ? " bad" : ""}`}>{num(a.max_demand_capacity, 2)}</td>
                  <td className="num">{current ? "-" : signed(a.delta_max_demand_capacity, 2)}</td>
                  <td><span className={a.shear_ok ? "ok" : "bad"}>{a.shear_ok ? "Corte OK" : "Corte no cumple"}</span></td>
                  <td><span className={a.complete ? "ok" : "bad"}>{a.complete ? "completo" : "revisar"}</span></td>
                  <td>
                    {a.changes.length === 0 ? "-" : <ul className="improve-changes">{a.changes.map((c) => <li key={c}>{c}</li>)}</ul>}
                    {a.note && <span className="muted">{a.note}</span>}
                  </td>
                  <td className="muted">{files(a)}</td>
                  <td>
                    {!current && a.found && a.design && (
                      <button type="button" className="link" aria-label={`Usar esta alternativa: ${a.label}`} onClick={() => onUse(a)}>
                        Usar esta alternativa
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {improvement.notes.length > 0 && (
        <ul className="articles">{improvement.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      )}
      {sc && (
        <div className="note improve-section" role="note" aria-label="Cambio estructural sugerido">
          <b>Cambio estructural sugerido</b> <span className="badge badge-decision">{DECISION_BADGE}</span>
          <ul>
            {sc.groups.map((g) => (
              <li key={g.stories.join("+")}>
                {g.stories[0]}-{g.stories[g.stories.length - 1]}: el corte supera la resistencia máxima Vn en {g.failing_stories.join(", ")}; espesor del alma{" "}
                {num(g.current_thickness_cm, 0)} cm →{" "}
                {g.found && g.needed_thickness_cm !== null
                  ? <b>{num(g.needed_thickness_cm, 0)} cm</b>
                  : <b>más de {num(g.current_thickness_cm + sc.max_extra_cm, 0)} cm</b>} (pasos de {num(sc.step_cm, 0)} cm).
              </li>
            ))}
          </ul>
          <span>PlacaIA no lo aplica ni escribe nada en ETABS: evalúalo en el modelo y vuelve a diseñar la placa.</span>
        </div>
      )}
    </section>
  );
}
