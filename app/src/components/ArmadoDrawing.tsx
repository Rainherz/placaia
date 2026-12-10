import { barLegend, colorOfBar, coreExtents } from "../barStyle";
import type { CoreTies, EndDetail, Wall, Zone } from "../types";

type Section = Wall["section"];
const PAD = 130;
const TXT = 20; // text height in drawing units (cm)

/** Metres as on the office drawings: .40, 1.00, .175 */
function metres(cm: number, decimals = 2) {
  const s = (cm / 100).toFixed(decimals).replace(/(\.\d\d\d*?)0+$/, "$1");
  return s.startsWith("0.") ? s.slice(1) : s;
}

function counts(designations: string[]) {
  const m = new Map<string, number>();
  for (const d of designations) m.set(d, (m.get(d) ?? 0) + 1);
  return [...m.entries()];
}

/** Labels in the office format: core bars counted per diameter, web bar with its spacing. */
export function labels(section: Section, zones: Zone[]) {
  const of = (z: Zone) => section.bars.filter((_, i) => zones[i] === z);
  const core = (z: Zone) => counts(of(z).map((b) => b.designation)).map(([d, n]) => `${n}Ø${d}`);
  const web = of("web");
  const faces = new Map<number, number[]>();
  for (const b of web) faces.set(Math.round(b.x), [...(faces.get(Math.round(b.x)) ?? []), b.y]);
  const gaps = [...faces.values()].filter((ys) => ys.length >= 3).flatMap((ys) => ys.sort((a, b) => a - b).slice(1).map((y, i) => y - ys[i]));
  gaps.sort((a, b) => a - b);
  const spacing = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
  const webBar = counts(web.map((b) => b.designation)).sort((a, b) => b[1] - a[1])[0]?.[0];
  return {
    low: core("low_end"),
    high: core("high_end"),
    web: webBar && spacing ? `1Ø${webBar}@${metres(spacing, 3)}` : null,
    faces: [...faces.values()].filter((ys) => ys.length >= 3).length,
  };
}

/** Plan detail of a wall with the office's annotations: core bars, web bar and spacing, zone
 * lengths in metres and the title "Placa … (… Nivel)". */
/** Ordinary ties at an end without a special boundary element (E.060 21.9.7.6). */
const ORDINARY = '□Ø3/8"@.20';
const TIE_COVER = 4; // cm, hoop inset from the concrete face

/** Ties of a core in the office format: the first one at .05, the rest at s. */
export function tieLabel(t: CoreTies, detail: EndDetail = "special") {
  if (detail === "none") return null;
  if (detail === "ordinary") return ORDINARY;
  return `□Ø${t.tie}: 1@.05, r@${metres(t.s, 3)}`;
}

export function ArmadoDrawing({ wall, section, zones, title, subtitle, highlight = [], ties = [], ends = {}, required = {} }: {
  wall: Wall;
  section: Section;
  zones: Zone[];
  title: string;
  subtitle: string;
  /** Zones whose bars changed: drawn emphasised. */
  highlight?: Zone[];
  /** Confinement ties of each core, as the engine designed them. */
  ties?: CoreTies[];
  /** What each end needs, once boundary elements were checked (default: special). */
  ends?: { low?: EndDetail; high?: EndDetail };
  /** Length (cm) the boundary-element check requires at each end (Lb), once it was run. */
  required?: { low?: number; high?: number };
}) {
  const xs = wall.polygon.map(([x]) => x);
  const ys = wall.polygon.map(([, y]) => y);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const width = Math.max(...xs) - x0;
  const length = Math.max(...ys) - y0;
  const P = (x: number, y: number): [number, number] => [y - y0 + PAD, x - x0 + PAD];

  const yOf = (z: Zone) => section.bars.filter((_, i) => zones[i] === z).map((b) => b.y);
  const lowMax = Math.max(...yOf("low_end"), y0);
  const highMin = Math.min(...yOf("high_end"), y0 + length);
  const webYs = yOf("web");
  const b1 = webYs.length ? (lowMax + Math.min(...webYs)) / 2 : lowMax + 5;
  const b2 = webYs.length ? (Math.max(...webYs) + highMin) / 2 : highMin - 5;
  const l = labels(section, zones);

  const vbW = length + 2 * PAD;
  const legend = barLegend(section.bars);
  const vbH = width + 2 * PAD + 150;
  const legendY = vbH - 92;
  const cores = coreExtents(ties.length ? ties : undefined, zones, section.bars);
  const dimY = PAD - 40;
  const coreDimY = dimY - 46;
  const dims: [number, number][] = [[y0, b1], [b1, b2], [b2, y0 + length]];
  const webMid = (b1 + b2) / 2;
  const webBar = section.bars.reduce((best, b, i) =>
    zones[i] === "web" && (best < 0 || Math.abs(b.y - webMid) < Math.abs(section.bars[best].y - webMid)) ? i : best, -1);
  const [wx, wy] = webBar >= 0 ? P(section.bars[webBar].x, section.bars[webBar].y) : [PAD + length / 2, PAD + width / 2];

  const coreBox = (z: Zone) => {
    const b = section.bars.filter((_, i) => zones[i] === z);
    if (!b.length) return null;
    const [ax, ay] = P(Math.min(...b.map((q) => q.x)), Math.min(...b.map((q) => q.y)));
    const [bx, by] = P(Math.max(...b.map((q) => q.x)), Math.max(...b.map((q) => q.y)));
    return { x: Math.min(ax, bx) - 4, y: Math.min(ay, by) - 4, w: Math.abs(bx - ax) + 8, h: Math.abs(by - ay) + 8 };
  };
  const low = coreBox("low_end");
  const high = coreBox("high_end");

  // hoops and crossties: in each stretch the crossties run across its thickness
  const detailOf = (z: Zone) => (z === "low_end" ? ends.low : ends.high) ?? "special";
  const tieShapes = ties.flatMap((t) => {
    const d = detailOf(t.zone);
    if (d === "none") return [];
    return t.pieces.map((p, k) => {
      const [ax, ay] = P(p.x + TIE_COVER, p.y + TIE_COVER);
      const [bx, by] = P(p.x + p.w - TIE_COVER, p.y + p.h - TIE_COVER);
      const r = { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
      const extra = d === "special" ? Math.max(0, p.legs_l - 2) : 0;
      const alongScreenX = r.w >= r.h; // the stretch runs left-right in the drawing
      const cross = Array.from({ length: extra }, (_, i) => {
        const f = (i + 1) / (extra + 1);
        return alongScreenX
          ? { x1: r.x + f * r.w, y1: r.y, x2: r.x + f * r.w, y2: r.y + r.h }
          : { x1: r.x, y1: r.y + f * r.h, x2: r.x + r.w, y2: r.y + f * r.h };
      });
      return { key: `${t.zone}-${k}`, r, cross };
    });
  });
  const tieText = (z: Zone) => {
    const t = ties.find((x) => x.zone === z);
    return t ? tieLabel(t, detailOf(z)) : null;
  };
  const lowTie = tieText("low_end");
  const highTie = tieText("high_end");

  return (
    <svg className="armado" viewBox={`0 0 ${vbW} ${vbH}`} role="img" aria-label={`Detalle de armado ${title}`}>
      <polygon className="ar-concrete" points={wall.polygon.map(([x, y]) => P(x, y).join(",")).join(" ")} />
      {[low, high].map((b, i) => b && (
        <rect key={i} className={`ar-core${highlight.includes(i ? "high_end" : "low_end") ? " ar-changed" : ""}`} x={b.x} y={b.y} width={b.w} height={b.h} />
      ))}
      <g className="ar-ties">
        {tieShapes.map(({ key, r, cross }) => (
          <g key={key}>
            <rect className="ar-tie-hoop" x={r.x} y={r.y} width={r.w} height={r.h} rx={2} />
            {cross.map((c, i) => <line key={i} className="ar-tie-cross" {...c} />)}
          </g>
        ))}
      </g>
      {section.bars.map((b, i) => {
        const [cx, cy] = P(b.x, b.y);
        const r = Math.max(1.4, Math.sqrt(b.area / Math.PI) * 1.2);
        return <circle key={i} className={`ar-bar${highlight.includes(zones[i]) ? " ar-changed" : ""}`} style={{ fill: colorOfBar(b.designation) }} cx={cx} cy={cy} r={r} />;
      })}
      {/* zone lengths in metres, above the wall */}
      <g className="ar-dim">
        {dims.map(([a, b], i) => (
          <g key={i}>
            <line x1={a - y0 + PAD} x2={b - y0 + PAD} y1={dimY} y2={dimY} />
            <line x1={a - y0 + PAD} x2={a - y0 + PAD} y1={dimY - 4} y2={dimY + 4} />
            <text x={(a + b) / 2 - y0 + PAD} y={dimY - 8} textAnchor="middle">{metres(b - a)}</text>
          </g>
        ))}
        <line x1={length + PAD} x2={length + PAD} y1={dimY - 4} y2={dimY + 4} />
      </g>
      {/* length of each confinement core (cm) and the length the boundary check requires */}
      <g className="ar-dim ar-core-dims">
        {cores.map((c) => {
          const [a, b] = [c.from - y0 + PAD, c.to - y0 + PAD];
          const req = required[c.zone === "low_end" ? "low" : "high"];
          return (
            <g key={c.zone}>
              <line x1={a} x2={b} y1={coreDimY} y2={coreDimY} />
              <line x1={a} x2={a} y1={coreDimY - 4} y2={coreDimY + 4} />
              <line x1={b} x2={b} y1={coreDimY - 4} y2={coreDimY + 4} />
              <text className="ar-core-dim" x={(a + b) / 2} y={coreDimY - 8} textAnchor="middle">{`${Math.round(c.length)} cm`}</text>
              {req !== undefined && <text className="ar-core-req" x={(a + b) / 2} y={coreDimY - 8 - TXT} textAnchor="middle">{`Lb req = ${Math.round(req)} cm`}</text>}
            </g>
          );
        })}
      </g>
      {/* leaders and labels */}
      <g className="ar-label">
        {low && (
          <>
            <line x1={low.x} y1={low.y + low.h / 2} x2={PAD - 12} y2={low.y + low.h / 2} />
            {l.low.map((t, i) => <text key={t} x={PAD - 14} y={low.y + low.h / 2 + 6 + i * (TXT + 4)} textAnchor="end">{t}</text>)}
            {lowTie && (
              <>
                <line x1={low.x + 6} y1={low.y + low.h + 6} x2={low.x + 6} y2={PAD + width + 64} />
                <text className="ar-tie-label" x={low.x} y={PAD + width + 62 + TXT + 4} textAnchor="start">{lowTie}</text>
              </>
            )}
          </>
        )}
        {high && (
          <>
            <line x1={high.x + high.w} y1={high.y + high.h + 6} x2={high.x + high.w + 10} y2={PAD + width + 40} />
            {l.high.map((t, i) => <text key={t} x={high.x + high.w - 10} y={PAD + width + 62 + i * (TXT + 4)} textAnchor="end">{t}</text>)}
            {highTie && <text className="ar-tie-label" x={high.x + high.w - 10} y={PAD + width + 62 + l.high.length * (TXT + 4)} textAnchor="end">{highTie}</text>}
          </>
        )}
        {l.web && (
          <>
            <line x1={wx} y1={wy} x2={wx} y2={PAD + width + 40} />
            <text x={wx} y={PAD + width + 62} textAnchor="middle">{`${l.web}${l.faces > 1 ? ` (${l.faces} caras)` : ""}`}</text>
          </>
        )}
      </g>
      {/* diameter -> colour, with the number of bars */}
      <g className="ar-legend">
        {legend.map((l, i) => (
          <g key={l.designation} transform={`translate(${PAD + i * 170}, ${legendY})`}>
            <circle cx={8} cy={-6} r={7} style={{ fill: l.color }} />
            <text className="ar-legend-item" x={22} y={0}>{`${l.count} × Ø${l.designation}`}</text>
          </g>
        ))}
      </g>
      <text className="ar-title" x={vbW / 2} y={vbH - 46} textAnchor="middle">{title}</text>
      <text className="ar-sub" x={vbW / 2} y={vbH - 14} textAnchor="middle">{subtitle}</text>
    </svg>
  );
}
