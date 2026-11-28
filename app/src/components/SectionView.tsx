import { useId } from "react";
import type { Wall } from "../types";

const PAD = 34;

/** Wall in plan, as on the drawings: length along X, concrete hatched, bars in the ACERO red. */
export function SectionView({ wall }: { wall: Wall }) {
  const hatch = useId();
  const xs = wall.polygon.map(([x]) => x);
  const ys = wall.polygon.map(([, y]) => y);
  const width = Math.max(...xs) - Math.min(...xs);
  const length = Math.max(...ys) - Math.min(...ys);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  // Same view as the DXF, which rotates the CSiCOL frame -90° with Y up: (x, y) -> (y, width - x).
  // SVG's Y grows downward, so that becomes svgY = x here; otherwise the section would be mirrored.
  const plan = (x: number, y: number): [number, number] => [y - y0 + PAD, x - x0 + PAD];

  const counts = new Map<string, number>();
  for (const b of wall.section.bars) counts.set(b.designation, (counts.get(b.designation) ?? 0) + 1);
  const legend = [...counts.entries()].sort((a, b) => b[0].localeCompare(a[0]));

  const vbW = length + 2 * PAD;
  const vbH = width + 2 * PAD + 18;
  return (
    <figure className="section">
      <svg viewBox={`0 0 ${vbW} ${vbH}`} role="img" aria-label="Sección de la placa en planta">
        <defs>
          <pattern id={hatch} width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="9" className="hatch-line" />
          </pattern>
        </defs>
        <polygon
          data-outline
          points={wall.polygon.map(([x, y]) => plan(x, y).join(",")).join(" ")}
          fill={`url(#${hatch})`}
          className="concrete"
        />
        {wall.section.bars.map((b, i) => {
          const [cx, cy] = plan(b.x, b.y);
          return <circle key={i} data-bar cx={cx} cy={cy} r={Math.max(1.6, Math.sqrt(b.area / Math.PI) * 1.25)} className="bar" />;
        })}
        <g className="dim">
          <line x1={PAD} x2={PAD + length} y1={width + PAD + 14} y2={width + PAD + 14} />
          <line x1={PAD} x2={PAD} y1={width + PAD + 8} y2={width + PAD + 20} />
          <line x1={PAD + length} x2={PAD + length} y1={width + PAD + 8} y2={width + PAD + 20} />
          <text x={PAD + length / 2} y={width + PAD + 10} textAnchor="middle">{length.toFixed(0)}</text>
        </g>
      </svg>
      <figcaption>
        {legend.map(([d, n]) => (
          <span key={d} className="legend-item"><i aria-hidden className="dot" />{n} Ø{d}</span>
        ))}
        <span className="muted">f'c {wall.material.fc} · fy {wall.material.fy} kg/cm²</span>
      </figcaption>
    </figure>
  );
}
