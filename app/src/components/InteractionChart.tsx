import type { Axis, CheckRow, Diagram, Point } from "../types";

const W = 560, H = 440, L = 62, R = 18, T = 16, B = 46;

function niceStep(span: number, target = 6) {
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw) ?? raw;
}

function ticks(lo: number, hi: number) {
  const s = niceStep(hi - lo);
  const out: number[] = [];
  for (let v = Math.ceil(lo / s) * s; v <= hi + 1e-9; v += s) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

const fmt = (v: number) => (Math.round(v) || 0).toLocaleString("es-PE"); // no "-0"

/** P-M interaction diagram: design curve (φ), nominal curve, and each combination as a marker. */
export function InteractionChart({ diagram, rows, axis }: { diagram: Diagram; rows: CheckRow[]; axis: Axis }) {
  const pts = rows.map((r) => ({ r, m: axis === "strong" ? r.m3 : r.m2, p: r.pu }));
  const mMax = Math.max(...diagram.nominal.map(([m]) => Math.abs(m)), ...pts.map((q) => Math.abs(q.m))) * 1.08;
  const pLo = Math.min(diagram.pt, ...pts.map((q) => q.p)) * 1.08;
  const pHi = Math.max(...diagram.nominal.map(([, p]) => p), ...pts.map((q) => q.p)) * 1.04;
  const sx = (m: number) => L + ((m + mMax) / (2 * mMax)) * (W - L - R);
  const sy = (p: number) => T + ((pHi - p) / (pHi - pLo)) * (H - T - B);
  const path = (poly: Point[]) => poly.map(([m, p], i) => `${i ? "L" : "M"}${sx(m).toFixed(1)},${sy(p).toFixed(1)}`).join("") + "Z";
  const mLabel = axis === "strong" ? "M3" : "M2";

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Diagrama de interacción ${mLabel}`}>
      <g className="grid">
        {ticks(-mMax, mMax).map((m) => (
          <g key={`m${m}`}>
            <line x1={sx(m)} x2={sx(m)} y1={T} y2={H - B} />
            <text x={sx(m)} y={H - B + 16} textAnchor="middle">{fmt(m)}</text>
          </g>
        ))}
        {ticks(pLo, pHi).map((p) => (
          <g key={`p${p}`}>
            <line x1={L} x2={W - R} y1={sy(p)} y2={sy(p)} />
            <text x={L - 8} y={sy(p) + 4} textAnchor="end">{fmt(p)}</text>
          </g>
        ))}
        <line className="axis" x1={sx(0)} x2={sx(0)} y1={T} y2={H - B} />
        <line className="axis" x1={L} x2={W - R} y1={sy(0)} y2={sy(0)} />
      </g>
      <path data-curve="nominal" className="curve-nominal" d={path(diagram.nominal)} />
      <path data-curve="design" className="curve-design" d={path(diagram.design)} />
      {pts.map(({ r, m, p }, i) => (
        <circle
          key={i}
          data-combo
          data-state={r.passes ? "pass" : "fail"}
          className={r.passes ? "pt" : "pt pt-fail"}
          cx={sx(m)}
          cy={sy(p)}
          r={r.passes ? 3.2 : 5}
        >
          <title>{`${r.story} · ${r.combo} · ${r.location}\nPu ${fmt(p)} t · ${mLabel} ${fmt(m)} t·m · D/C ${(axis === "strong" ? r.dc_strong : r.dc_weak).toFixed(2)}`}</title>
        </circle>
      ))}
      <text className="axis-label" x={W - R} y={H - 8} textAnchor="end">{mLabel} (t·m)</text>
      <text className="axis-label" x={14} y={T + 4} transform={`rotate(-90 14 ${T + 4})`} textAnchor="end">Pu (t)</text>
    </svg>
  );
}
