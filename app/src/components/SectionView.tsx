import { useId } from "react";
import { barLegend, colorOfBar, coreExtents } from "../barStyle";
import type { CoreTies, SectionState, Wall, Zone } from "../types";

const PAD = 34;
const f0 = (v: number) => Math.round(v).toLocaleString("es-PE");

/** Wall in plan, as on the drawings: length along X, concrete hatched, bars in the ACERO red.
 * With a `state` (a selected combination) it shows the neutral axis, the compression block and
 * each bar in compression or tension, as the engine computed them. */
export function SectionView({ wall, state = null, label, zones, ties, required = {} }: {
  wall: Wall; state?: SectionState | null; label?: string;
  /** Zone of each bar and the confinement stretches of the engine: with them each core gets its length in cm. */
  zones?: Zone[]; ties?: CoreTies[];
  /** Length (cm) the boundary-element check requires at each end (Lb). */
  required?: { low?: number; high?: number };
}) {
  const hatch = useId();
  const clip = useId();
  const xs = wall.polygon.map(([x]) => x);
  const ys = wall.polygon.map(([, y]) => y);
  const width = Math.max(...xs) - Math.min(...xs);
  const length = Math.max(...ys) - Math.min(...ys);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  // Same view as the DXF, which rotates the CSiCOL frame -90° with Y up: (x, y) -> (y, width - x).
  // SVG's Y grows downward, so that becomes svgY = x here; otherwise the section would be mirrored.
  const plan = (x: number, y: number): [number, number] => [y - y0 + PAD, x - x0 + PAD];
  const along = (y: number) => y - y0 + PAD; // plan X of a coordinate along the wall

  const legend = barLegend(wall.section.bars);
  const cores = zones ? coreExtents(ties, zones, wall.section.bars) : [];
  const coreY = width + PAD + 38; // second dimension row, under the overall length

  const vbW = length + 2 * PAD;
  const vbH = width + 2 * PAD + 18 + (cores.length ? 30 : 0);
  const outline = wall.polygon.map(([x, y]) => plan(x, y).join(",")).join(" ");

  // block from the compressed edge, depth a, toward the neutral axis
  const block = state && (() => {
    const from = state.end === "high" ? state.edge - state.a : state.edge;
    return { x: along(from), w: state.a };
  })();

  return (
    <figure className="section" data-has-state={state ? "true" : undefined}>
      <svg viewBox={`0 0 ${vbW} ${vbH}`} role="img" aria-label="Sección de la placa en planta">
        <defs>
          <pattern id={hatch} width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="9" className="hatch-line" />
          </pattern>
          <clipPath id={clip}><polygon points={outline} /></clipPath>
        </defs>
        <polygon data-outline points={outline} fill={`url(#${hatch})`} className="concrete" />
        {state && block && (
          <g clipPath={`url(#${clip})`}>
            <rect data-block className="comp-block" x={block.x} y={PAD - 2} width={block.w} height={width + 4} />
          </g>
        )}
        {state && (
          <g className="na">
            <line data-neutral-axis x1={along(state.neutral_axis)} x2={along(state.neutral_axis)} y1={PAD - 14} y2={width + PAD + 6} />
            <text
              x={along(state.neutral_axis)}
              y={PAD - 18}
              textAnchor={along(state.neutral_axis) > vbW * 0.75 ? "end" : along(state.neutral_axis) < vbW * 0.25 ? "start" : "middle"}
            >
              eje neutro · c = {f0(state.c)} cm
            </text>
          </g>
        )}
        {wall.section.bars.map((b, i) => {
          const [cx, cy] = plan(b.x, b.y);
          const s = state?.bars[i];
          const kind = s ? (s.strain >= 0 ? "compression" : "tension") : undefined;
          const r = Math.max(1.6, Math.sqrt(b.area / Math.PI) * 1.25);
          return (
            <circle
              key={i}
              data-bar
              data-state={kind}
              data-yielded={s ? String(s.yielded) : undefined}
              cx={cx}
              cy={cy}
              r={s?.yielded ? r * 1.35 : r}
              style={{ fill: colorOfBar(b.designation) }}
              className={kind ? `bar bar-${kind}${s!.yielded ? " bar-yield" : ""}` : "bar"}
            >
              {s && <title>{`ε = ${(s.strain * 1000).toFixed(2)} ‰ · fs = ${f0(s.stress)} kg/cm²${s.yielded ? " · fluye" : ""}`}</title>}
            </circle>
          );
        })}
        <g className="dim">
          <line x1={PAD} x2={PAD + length} y1={width + PAD + 14} y2={width + PAD + 14} />
          <line x1={PAD} x2={PAD} y1={width + PAD + 8} y2={width + PAD + 20} />
          <line x1={PAD + length} x2={PAD + length} y1={width + PAD + 8} y2={width + PAD + 20} />
          <text x={PAD + length / 2} y={width + PAD + 10} textAnchor="middle">{length.toFixed(0)}</text>
        </g>
        {cores.length > 0 && (
          <g className="dim core-dims">
            {cores.map((c) => {
              const [a, b] = [along(c.from), along(c.to)];
              const req = required[c.zone === "low_end" ? "low" : "high"];
              return (
                <g key={c.zone}>
                  <line x1={a} x2={b} y1={coreY} y2={coreY} />
                  <line x1={a} x2={a} y1={coreY - 4} y2={coreY + 4} />
                  <line x1={b} x2={b} y1={coreY - 4} y2={coreY + 4} />
                  <text className="core-dim" x={(a + b) / 2} y={coreY + 14} textAnchor="middle">
                    {`${Math.round(c.length)} cm${req !== undefined ? ` · Lb req = ${Math.round(req)} cm` : ""}`}
                  </text>
                </g>
              );
            })}
          </g>
        )}
      </svg>
      <figcaption>
        {legend.map((l) => (
          <span key={l.designation} className="legend-item"><i aria-hidden className="dot" style={{ background: l.color }} />{l.count} Ø{l.designation}</span>
        ))}
        {state ? (
          <>
            {label && <span className="state-label">{label}</span>}
            <span className="legend-item"><i aria-hidden className="dot dot-comp" />Compresión</span>
            <span className="legend-item"><i aria-hidden className="dot dot-tens" />Tracción</span>
            <span className="legend-item"><i aria-hidden className="dot dot-yield" />Fluye (fy)</span>
            <span className="legend-item"><i aria-hidden className="sw-block" />Bloque a = {f0(state.a)} cm</span>
          </>
        ) : (
          <>
            <span className="muted">f'c {wall.material.fc} · fy {wall.material.fy} kg/cm²</span>
          </>
        )}
      </figcaption>
    </figure>
  );
}
