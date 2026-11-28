import { useEffect, useState } from "react";
import type { BiaxialReport, BiaxialRow, BiaxialSignResult, Sign, SignRequest } from "../types";

const f1 = (v: number) => v.toLocaleString("es-PE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const SIGN_LABEL: Record<Sign, string> = { as_exported: "Como ETABS", inverted: "Invertido" };
const LOCATION: Record<string, string> = { Bottom: "Base", Top: "Tope" };

/** The engine reports a null ratio when Pu is outside the design range: no capacity, so it fails. */
const ratioText = (r: BiaxialRow) => (r.demand_capacity === null ? "sin capacidad" : r.demand_capacity.toFixed(2));

function SignCard({ result, chosen }: { result: BiaxialSignResult; chosen: boolean }) {
  const label = SIGN_LABEL[result.sign];
  const noCapacity = result.max_demand_capacity === null;
  return (
    <section className="end-card" data-needs={!result.passes} aria-label={`Biaxial, signo ${label}`}>
      <h3>
        {label}
        {chosen && <small className="chosen">signo elegido</small>}
      </h3>
      <p className={result.passes ? "ok" : "bad"}>{result.passes ? "Cumple" : "No cumple"}</p>
      <p className="mono">
        {noCapacity ? "Pu fuera del rango de diseño en alguna combinación" : `D/C máx ${result.max_demand_capacity!.toFixed(2)}`}
        {" · "}
        {result.failures} de {result.combinations} combinaciones fuera
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Piso</th><th>Combinación</th><th>Ubic.</th>
              <th className="num">Pu (t)</th><th className="num">M2 (t·m)</th><th className="num">M3 (t·m)</th>
              <th className="num">D/C</th>
            </tr>
          </thead>
          <tbody>
            {result.governing.map((r, i) => (
              <tr key={`${r.story}-${r.combo}-${r.location}-${i}`} data-state={r.inside ? "pass" : "fail"}>
                <td>{r.story}</td>
                <td>{r.combo}</td>
                <td>{LOCATION[r.location] ?? r.location}</td>
                <td className="num">{f1(r.pu)}</td>
                <td className="num">{f1(r.mu2)}</td>
                <td className="num">{f1(r.mu3)}</td>
                <td className="num">{ratioText(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Biaxial flexo-compression (E.060 10.2). Both sign conventions are evaluated by the engine and
 * shown side by side; the panel never picks one, it only marks the one the engineer chose. */
export function BiaxialPanel({ sign, onRun }: { sign: Sign; onRun: (sign: SignRequest) => Promise<BiaxialReport> }) {
  const [report, setReport] = useState<BiaxialReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    onRun("both").then(
      (r) => { if (live) { setReport(r); setError(null); } },
      (e) => { if (live) { setReport(null); setError(String(e)); } },
    );
    return () => { live = false; };
  }, [onRun]);

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!report) return <p className="muted">Calculando biaxial con el motor…</p>;

  const allUnverified = report.articles.every((a) => !a.verified);
  return (
    <div className="calc">
      <div className="ends">
        {report.signs.map((s) => <SignCard key={s.sign} result={s} chosen={s.sign === sign} />)}
      </div>
      <p className="note">
        Eje neutro en {report.angles} direcciones, εcu 0.003 y bloque de Whitney. D/C = |Mu| / |φMn| a lo largo de la
        dirección del momento actuante, con la carga axial de cada combinación.
      </p>
      <h3 className="articles-title">Artículos aplicados{allUnverified ? " (sin verificar)" : ""}</h3>
      <ul className="articles">
        {report.articles.map((a) => (
          <li key={a.code}>
            <span className="mono">{a.code}</span> {a.description}
            <span className="muted"> · {a.reference}</span>{" "}
            <span className={a.verified ? "ok" : "bad"}>{a.verified ? "verificado" : "sin verificar"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
