import { useState } from "react";
import type { BoundaryParams, EndCheck } from "../types";

const f1 = (v: number) => v.toLocaleString("es-PE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const END_LABEL = { low: "Extremo izquierdo", high: "Extremo derecho" } as const;

/** Boundary elements (E.060 21.9.7). δu and hm come from the engineer's model and are never assumed. */
export function BoundaryPanel({ stories, fc, initial, locked, note, onRun }: {
  stories: string[];
  fc: number;
  initial: BoundaryParams | null;
  locked: boolean;
  /** Where the starting values came from, when they were not typed by the engineer. */
  note?: string;
  onRun: (p: BoundaryParams) => Promise<EndCheck[]>;
}) {
  const [story, setStory] = useState(initial?.story ?? stories[0] ?? "");
  const [location, setLocation] = useState(initial?.location ?? "Bottom");
  const [du, setDu] = useState(initial ? String(initial.delta_u) : "");
  const [hm, setHm] = useState(initial ? String(initial.hm) : "");
  const [ends, setEnds] = useState<EndCheck[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const ready = Number(du) > 0 && Number(hm) > 0;
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setEnds(await onRun({ story, location, delta_u: Number(du), hm: Number(hm) }));
    } catch (e) {
      setEnds(null);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="calc">
      <form className="calc-form" onSubmit={(e) => { e.preventDefault(); if (ready) run(); }}>
        <label className="field">Piso
          <select value={story} disabled={locked} onChange={(e) => setStory(e.target.value)}>
            {stories.map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
        <label className="field">Ubicación
          <select value={location} disabled={locked} onChange={(e) => setLocation(e.target.value)}>
            <option value="Bottom">Base</option>
            <option value="Top">Tope</option>
          </select>
        </label>
        <label className="field">δu, desplazamiento en el tope (cm)
          <input type="number" min="0" step="any" value={du} disabled={locked} placeholder="de tu modelo" onChange={(e) => setDu(e.target.value)} />
        </label>
        <label className="field">hm, altura total (m)
          <input type="number" min="0" step="any" value={hm} disabled={locked} placeholder="de tu modelo" onChange={(e) => setHm(e.target.value)} />
        </label>
        <button className="primary" type="submit" disabled={!ready || busy}>Verificar bordes</button>
      </form>
      {note && <p className="note">{note}</p>}
      {locked && <p className="note">Demostración: valores de ejemplo de la plantilla P1a.xlsx (otro modelo). En la app de escritorio ingresas los de tu modelo.</p>}
      {error && <p className="error" role="alert">{error}</p>}

      {ends && (
        <div className="ends">
          {ends.map((e) => {
            const needs = e.needs_by_displacement || e.needs_by_stress;
            return (
              <section key={e.end} className="end-card" data-needs={needs}>
                <h3>{END_LABEL[e.end]}</h3>
                <p className={needs ? "bad" : "ok"}>{needs ? "Necesita elemento de borde" : "No necesita elemento de borde"}</p>
                <dl className="calc-out">
                  <dt>c máx · c lím</dt>
                  <dd className="mono">{f1(e.c_max)} · {f1(e.c_limit)} cm {e.needs_by_displacement ? "→ por desplazamiento" : ""}</dd>
                  <dt>σ máx · 0.2 f'c</dt>
                  <dd className="mono">{f1(e.stress_max)} · {f1(0.2 * fc)} kg/cm² {e.needs_by_stress ? "→ por esfuerzo" : ""}</dd>
                  <dt>Longitud del borde</dt><dd className="mono strong">{f1(e.length)} cm</dd>
                  <dt>ρ en 0.15·lm</dt>
                  <dd className={e.rho_ok ? "mono ok" : "mono bad"}>{(e.rho_end * 100).toFixed(2)} % {e.rho_ok ? "≥" : "<"} mínimo</dd>
                  {e.governing && (<><dt>Gobierna</dt><dd>{e.governing.replace("Bottom", "base").replace("Top", "tope")}</dd></>)}
                </dl>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
