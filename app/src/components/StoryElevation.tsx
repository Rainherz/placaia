import { dcOf, type CheckRow } from "../types";

/** The wall in elevation, one band per story coloured by its largest D/C (from the engine's
 * checks). Clicking a story selects its governing combination. */
export function StoryElevation({ rows, selected, onSelect }: {
  rows: CheckRow[];
  selected: number | null;
  onSelect: (index: number) => void;
}) {
  const byStory = new Map<string, number>(); // story -> index of its governing combination
  rows.forEach((r, i) => {
    const best = byStory.get(r.story);
    if (best === undefined || dcOf(r) > dcOf(rows[best])) byStory.set(r.story, i);
  });
  // ETABS names stories bottom-up (N1, N2, ...): draw the top story first
  const stories = [...byStory.keys()].sort((a, b) => b.localeCompare(a, "es", { numeric: true }));
  const current = selected !== null ? rows[selected]?.story : undefined;
  return (
    <div className="elev" role="group" aria-label="Elevación por pisos">
      {stories.map((s) => {
        const i = byStory.get(s)!;
        const dc = dcOf(rows[i]);
        const level = !Number.isFinite(dc) || dc > 1 ? "fail" : dc > 0.85 ? "warn" : "ok";
        return (
          <button key={s} data-story={s} data-level={level} aria-pressed={current === s} onClick={() => onSelect(i)}
            title={`${s}: D/C máx ${Number.isFinite(dc) ? dc.toFixed(2) : "∞"} (${rows[i].combo})`}>
            <span className="elev-name">{s}</span>
            <span className="elev-bar"><span style={{ width: `${Math.min(Number.isFinite(dc) ? dc : 1.6, 1.6) / 1.6 * 100}%` }} /></span>
            <span className="elev-dc">{Number.isFinite(dc) ? dc.toFixed(2) : "∞"}</span>
          </button>
        );
      })}
      <span className="elev-base" aria-hidden />
    </div>
  );
}
