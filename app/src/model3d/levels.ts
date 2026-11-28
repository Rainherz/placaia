// The section-cut slider works on story levels: position i shows the building up to the top of story i.
import type { Story } from "./types";

/** Cutting elevation for slider position `index` (null: the whole building, no cut). */
export function cutAt(stories: Story[], index: number): number | null {
  if (stories.length === 0 || index >= stories.length - 1) return null;
  return stories[Math.max(0, index)].z_top;
}

export function cutLabel(stories: Story[], index: number): string {
  if (stories.length === 0) return "-";
  const s = stories[Math.min(Math.max(0, index), stories.length - 1)];
  return index >= stories.length - 1 ? `Todos los pisos (hasta ${s.name})` : `Hasta ${s.name} · z = ${s.z_top.toFixed(2)} m`;
}
