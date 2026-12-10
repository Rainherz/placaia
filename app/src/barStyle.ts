import type { Bar, CoreTies, EndCheck, Zone } from "./types";

/** One fixed colour per commercial diameter, readable on the dark detail sheet and on the light plan.
 * The same colours are used by the DXF layers (see placa-io `dxf.rs`: ACI colours of the same hues). */
const PALETTE: [string, string][] = [
  ['3/8"', "#38bdf8"], // sky
  ['1/2"', "#4ade80"], // green
  ['5/8"', "#facc15"], // yellow
  ['3/4"', "#fb923c"], // orange
  ['1"', "#f472b6"], // pink
  ['1 3/8"', "#a78bfa"], // violet
];
const COLORS = new Map(PALETTE);
export const UNKNOWN_BAR_COLOR = "#9ca3af";

export const colorOfBar = (designation: string) => COLORS.get(designation) ?? UNKNOWN_BAR_COLOR;

/** Diameter in inches of a designation like 3/8" or 1 3/8"; Infinity when it is not an inch size (sorted last). */
export function diameterOf(designation: string): number {
  const m = /^(?:(\d+)\s+)?(?:(\d+)\/(\d+)|(\d+))"$/.exec(designation.trim());
  if (!m) return Infinity;
  const whole = m[1] ? Number(m[1]) : 0;
  return whole + (m[4] ? Number(m[4]) : Number(m[2]) / Number(m[3]));
}

export interface BarLegendItem { designation: string; count: number; color: string }

/** The diameters present, thinnest first, with how many bars each has and its colour. */
export function barLegend(bars: Pick<Bar, "designation">[]): BarLegendItem[] {
  const counts = new Map<string, number>();
  for (const b of bars) counts.set(b.designation, (counts.get(b.designation) ?? 0) + 1);
  return [...counts.entries()]
    .sort(([a], [b]) => diameterOf(a) - diameterOf(b) || a.localeCompare(b))
    .map(([designation, count]) => ({ designation, count, color: colorOfBar(designation) }));
}

export interface CoreExtent { zone: "low_end" | "high_end"; from: number; to: number; length: number }

const COVER_CM = 4; // distance from the outer bars to the concrete face, as the detail drawing's core box assumes

/** Length of each confinement core along the wall (cm): the span of the engine's tie stretches, or, without
 * them, the bars of that end with the cover on each side. Only ends that have a core are listed. */
export function coreExtents(ties: CoreTies[] | undefined, zones: Zone[], bars: Bar[]): CoreExtent[] {
  const out: CoreExtent[] = [];
  for (const zone of ["low_end", "high_end"] as const) {
    const pieces = ties?.find((t) => t.zone === zone)?.pieces ?? [];
    let from: number;
    let to: number;
    if (pieces.length > 0) {
      from = Math.min(...pieces.map((p) => p.y));
      to = Math.max(...pieces.map((p) => p.y + p.h));
    } else {
      const ys = bars.filter((_, i) => zones[i] === zone).map((b) => b.y);
      if (ys.length === 0) continue;
      from = Math.min(...ys) - COVER_CM;
      to = Math.max(...ys) + COVER_CM;
    }
    out.push({ zone, from, to, length: to - from });
  }
  return out;
}

/** Lb: the boundary length the engine requires at each end. From the boundary check when it was run (only ends
 * that need a special element), else the group's `boundary_needed_cm` for both ends; empty when nothing is required. */
export function requiredLengths(ends: EndCheck[] | null, groupNeeded: number | null): { low?: number; high?: number } {
  if (ends && ends.length > 0) {
    const out: { low?: number; high?: number } = {};
    for (const e of ends) if (e.needs_by_displacement || e.needs_by_stress) out[e.end] = e.length;
    return out;
  }
  return groupNeeded && groupNeeded > 0 ? { low: groupNeeded, high: groupNeeded } : {};
}
