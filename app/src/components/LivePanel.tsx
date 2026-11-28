import { formatTime, liveTotals, statusLabel } from "../live";
import type { LivePier, LivePierGroup, LiveState } from "../live";

const num = (v: number, digits: number) => v.toLocaleString("es-PE", { minimumFractionDigits: digits, maximumFractionDigits: digits });

const groupName = (g: LivePierGroup) => g.title ?? (g.stories.length > 1 ? `${g.stories[0]}-${g.stories[g.stories.length - 1]}` : (g.stories[0] ?? "-"));

function Ratio({ value }: { value: number | null }) {
  if (value === null) return <>-</>;
  return <span className={value > 1 ? "bad" : undefined}>{num(value, 2)}</span>;
}

function PierRows({ p, onOpen }: { p: LivePier; onOpen?: (pier: LivePier, group: LivePierGroup) => void }) {
  if (p.state === "failed" || p.state === "skipped") {
    return (
      <tr data-state={p.state === "failed" ? "fail" : "skip"}>
        <td>{p.pier}</td>
        <td colSpan={7}>{p.state === "failed" ? "Falló" : "Omitida"}: {p.message}</td>
        <td />
      </tr>
    );
  }
  const note = p.state === "unchanged" ? " · sin cambios" : "";
  const rev = p.rev !== null ? `rev. ${p.rev}${note}` : note.slice(3);
  if (p.groups.length === 0) {
    return (
      <tr data-state="fail">
        <td>{p.pier}</td>
        <td colSpan={5}>Sin grupos de pisos</td>
        <td className="num">{p.kg !== null ? num(p.kg, 1) : "-"}</td>
        <td className="muted">{rev}</td>
        <td />
      </tr>
    );
  }
  return (
    <>
      {p.groups.map((g, i) => {
        if (!g.found) {
          return (
            <tr key={`${p.pier}-${i}`} data-state="fail">
              <td>{p.pier}</td>
              <td>{groupName(g)}</td>
              <td colSpan={5}>Sin armado: {g.reason ?? "ningún armado de la grilla cumple"}</td>
              <td className="muted">{rev}</td>
              <td />
            </tr>
          );
        }
        const pass = p.complete && g.shearOk && (g.dc ?? 0) <= 1 && (g.dcBiaxial ?? 0) <= 1;
        return (
          <tr key={`${p.pier}-${i}`} data-state={pass ? "pass" : "fail"}>
            <td>{p.pier}</td>
            <td>{groupName(g)}</td>
            <td><Ratio value={g.dc} /></td>
            <td><Ratio value={g.dcBiaxial} /></td>
            <td><span className={g.shearOk ? "ok" : "bad"}>{g.shearOk ? "OK" : "NO"}</span></td>
            <td><span className={p.complete ? "ok" : "bad"}>{p.complete ? "completo" : "revisar"}</span></td>
            <td className="num">{num(g.kg, 1)}</td>
            <td className="muted">{i === 0 ? rev : ""}</td>
            <td>
              {onOpen && (
                <button className="link" aria-label={`Abrir ${groupName(g)} (${p.pier})`} disabled={!g.section} onClick={() => onOpen(p, g)}>Abrir</button>
              )}
            </td>
          </tr>
        );
      })}
    </>
  );
}

/** Live view of the design: one light for the state, a row per pier updated in place, and the event log.
 * It only shows what the watcher reports; every figure comes from the engine. */
export function LivePanel({ state, onOpen }: { state: LiveState; onOpen?: (pier: LivePier, group: LivePierGroup) => void }) {
  const totals = liveTotals(state);
  const rows = Object.values(state.piers);
  return (
    <section className="live-panel" aria-label="Modo en vivo">
      <div className="live-head">
        <span className="live-light" role="status" data-status={state.status}>
          <span className="live-dot" aria-hidden="true" />
          {statusLabel(state.status)}
        </span>
        {state.model && <span className="muted live-model">{state.model}</span>}
        <span className="muted">{`Última actualización: ${state.lastUpdate ? formatTime(state.lastUpdate) : "-"}`}</span>
        {state.pending > 0 && <span className="live-pending">{state.pending} {state.pending === 1 ? "placa por diseñar" : "placas por diseñar"}</span>}
        {state.restarts > 0 && <span className="muted">reinicios: {state.restarts}</span>}
      </div>

      {rows.length === 0 ? (
        <p className="muted live-empty">Esperando un análisis estable en ETABS: PlacaIA diseña cuando los resultados dejan de cambiar.</p>
      ) : (
        <>
          <p className="etabs-summary">
            <span>{totals.designed} {totals.designed === 1 ? "placa diseñada" : "placas diseñadas"}</span>
            {" · "}<span className={totals.complete === totals.designed ? "ok" : "bad"}>{totals.complete} {totals.complete === 1 ? "completa" : "completas"}</span>
            {totals.failed > 0 && <>{" · "}<span className="bad">{totals.failed} con error</span></>}
            {" · "}acero <span className="mono">{num(totals.kg, 1)} kg</span> · SIN APROBAR: la firma es del ingeniero en el paso Aprobación.
          </p>
          <div className="table-wrap etabs-table">
            <table>
              <thead>
                <tr>
                  <th>Placa</th><th>Pisos</th><th>D/C uniaxial</th><th>D/C biaxial</th><th>Corte</th><th>Estado</th>
                  <th className="num">Acero (kg)</th><th>Revisión</th><th />
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => <PierRows key={p.pier} p={p} onOpen={onOpen} />)}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h3 className="articles-title">Registro de eventos</h3>
      {state.log.length === 0 ? (
        <p className="muted">Sin eventos todavía.</p>
      ) : (
        <ul className="live-log" aria-label="Registro de eventos">
          {state.log.map((e) => (
            <li key={e.id} data-level={e.level}>
              <span className="mono muted">{e.ts ? formatTime(e.ts) : ""}</span> {e.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
