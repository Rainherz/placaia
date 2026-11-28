import { useState } from "react";
import { BARS, type ShearParams, type WallShear } from "../types";

const f1 = (v: number) => v.toLocaleString("es-PE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** In-plane shear (E.060). The engineer supplies hm; R starts at the usual value for structural walls. */
export function ShearPanel({ stories, initial, locked, note, onRun }: {
  stories: string[];
  initial: ShearParams | null;
  locked: boolean;
  /** Where the starting values came from, when they were not typed by the engineer. */
  note?: string;
  onRun: (p: ShearParams) => Promise<WallShear>;
}) {
  const [story, setStory] = useState(initial?.story ?? stories[0] ?? "");
  const [hm, setHm] = useState(initial ? String(initial.hm) : "");
  const [r, setR] = useState(initial ? String(initial.r) : "6");
  const [bar, setBar] = useState(initial?.bar ?? '3/8"');
  const [layers, setLayers] = useState(initial ? String(initial.layers) : "2");
  const [out, setOut] = useState<WallShear | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const ready = Number(hm) > 0 && Number(r) >= 1 && Number(layers) >= 1;
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setOut(await onRun({ story, hm: Number(hm), r: Number(r), bar, layers: Number(layers) }));
    } catch (e) {
      setOut(null);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const res = out?.result;
  return (
    <div className="calc">
      <form className="calc-form" onSubmit={(e) => { e.preventDefault(); if (ready) run(); }}>
        <label className="field">Piso
          <select value={story} disabled={locked} onChange={(e) => setStory(e.target.value)}>
            {stories.map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
        <label className="field">hm, altura total (m)
          <input type="number" min="0" step="any" value={hm} disabled={locked} placeholder="de tu modelo" onChange={(e) => setHm(e.target.value)} />
        </label>
        <label className="field">R
          <input type="number" min="1" step="any" value={r} disabled={locked} onChange={(e) => setR(e.target.value)} />
        </label>
        <label className="field">Barra horizontal
          <select value={bar} disabled={locked} onChange={(e) => setBar(e.target.value)}>
            {BARS.map((b) => <option key={b}>{b}</option>)}
          </select>
        </label>
        <label className="field">Capas
          <input type="number" min="1" step="1" value={layers} disabled={locked} onChange={(e) => setLayers(e.target.value)} />
        </label>
        <button className="primary" type="submit" disabled={!ready || busy}>Calcular corte</button>
      </form>
      {note && <p className="note">{note}</p>}
      {locked && <p className="note">Demostración: valores de ejemplo de la plantilla P1a.xlsx (otro modelo). En la app de escritorio ingresas los de tu modelo.</p>}
      {error && <p className="error" role="alert">{error}</p>}

      {out && res && (
        <dl className="calc-out">
          <dt>Combinación que gobierna</dt>
          <dd>{out.governing.combo} · {out.governing.location === "Bottom" ? "base" : "tope"} · {out.governing.story}</dd>
          <dt>Vua (ETABS)</dt><dd className="mono">{f1(Math.abs(out.governing.v2))} t</dd>
          <dt>Mn / Mua → amplificación</dt>
          <dd className="mono">{f1(out.mn)} / {f1(Math.abs(out.governing.m3))} → {res.amplification.toFixed(2)}</dd>
          <dt>Vu de diseño</dt><dd className="mono strong">{f1(res.vu)} t</dd>
          <dt>αc (hm/lm = {(Number(hm) / out.lm).toFixed(1)})</dt><dd className="mono">{res.alpha_c.toFixed(2)}</dd>
          <dt>Vc · Vs requerido</dt><dd className="mono">{f1(res.vc)} t · {f1(res.vs)} t</dd>
          <dt>ρh requerido</dt><dd className="mono">{res.rho_h.toFixed(4)}</dd>
          <dt>Refuerzo horizontal</dt>
          <dd className="mono strong">
            Ø{bar} × {layers} capas @ {res.spacing} cm <span className="muted">(s req {f1(res.spacing_required)}, s máx {res.spacing_max})</span>
            {res.spacing < 10 && <span className="bad warn">Separación menor a 10 cm: prueba una barra de mayor diámetro.</span>}
          </dd>
          <dt>Vu/φ ≤ 2.6√f'c·Acw</dt>
          <dd className={res.within_max_strength ? "ok" : "bad"}>{res.within_max_strength ? "Cumple" : "No cumple: aumentar espesor o f'c"}</dd>
        </dl>
      )}
    </div>
  );
}
