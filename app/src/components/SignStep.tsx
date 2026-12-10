import type { Sign, Wall } from "../types";

const OPTIONS: { sign: Sign; title: string; end: "right" | "left" }[] = [
  { sign: "as_exported", title: "Como ETABS", end: "right" },
  { sign: "inverted", title: "Invertido", end: "left" },
];

/** Outline in plan (same view as the section panel) with the compressed end shaded. */
function MiniSection({ wall, end }: { wall: Wall; end: "right" | "left" }) {
  const ys = wall.polygon.map(([, y]) => y);
  const xs = wall.polygon.map(([x]) => x);
  const [y0, length] = [Math.min(...ys), Math.max(...ys) - Math.min(...ys)];
  const [x0, width] = [Math.min(...xs), Math.max(...xs) - Math.min(...xs)];
  const pad = 14;
  const zone = length * 0.22;
  const zx = end === "right" ? pad + length - zone : pad;
  return (
    <svg viewBox={`0 0 ${length + 2 * pad} ${width + 2 * pad}`} className="mini" aria-hidden>
      <rect x={zx} y={pad - 4} width={zone} height={width + 8} className="mini-zone" />
      <polygon className="mini-outline" points={wall.polygon.map(([x, y]) => `${y - y0 + pad},${x - x0 + pad}`).join(" ")} />
    </svg>
  );
}

/** The engineer states how ETABS moments map onto the drawn section. No default and no verdict here,
 * so the choice follows the pier's local axis, not which option passes. */
export function SignStep({ wall, value, auto = false, onChange, onBack, onContinue }: {
  wall: Wall;
  value: Sign | null;
  /** The app already chose "Como ETABS" for a section built from ETABS: the engineer may still change it. */
  auto?: boolean;
  onChange: (s: Sign) => void;
  onBack: () => void;
  onContinue: () => void;
}) {
  return (
    <section className="step-page">
      <h1>¿Qué extremo comprime un M3 positivo de ETABS?</h1>
      <p className="lede">
        La sección no es simétrica, así que esta elección cambia el resultado. Revísala contra el eje local
        del pier en ETABS y la orientación con que dibujaste la sección en CSiCOL.
      </p>
      {auto && (
        <p className="note">
          La sección viene del modelo de ETABS y sus ejes son los locales del pier: «Como ETABS» se aplicó automáticamente.
          Cámbialo solo si sabes que el modelo lo requiere.
        </p>
      )}
      <div className="sign-options" role="radiogroup" aria-label="Convención de signo de M">
        {OPTIONS.map((o) => (
          <label key={o.sign} className="sign-option" data-checked={value === o.sign}>
            <input type="radio" name="sign" checked={value === o.sign} onChange={() => onChange(o.sign)} />
            <span className="sign-title">{o.title}</span>
            <MiniSection wall={wall} end={o.end} />
            <span className="muted">M3 &gt; 0 comprime el extremo {o.end === "right" ? "derecho" : "izquierdo"}</span>
          </label>
        ))}
      </div>
      <div className="actions">
        <button className="link" onClick={onBack}>Volver a archivos</button>
        <button className="primary" disabled={value === null} onClick={onContinue}>Ver resultados</button>
      </div>
    </section>
  );
}
