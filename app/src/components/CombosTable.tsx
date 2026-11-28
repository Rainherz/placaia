import { useEffect, useMemo, useRef, useState } from "react";
import { dcOf, type CheckRow } from "../types";

const f1 = (v: number) => v.toLocaleString("es-PE", { maximumFractionDigits: 1, minimumFractionDigits: 1 });

/** Every ETABS combination with its demand/capacity ratio; combinations outside the diagram first. */
export function CombosTable({ rows, selected = null, onSelect }: {
  rows: CheckRow[];
  /** Index in `rows` of the combination shown in the section and the chart. */
  selected?: number | null;
  onSelect?: (index: number) => void;
}) {
  const stories = useMemo(() => [...new Set(rows.map((r) => r.story))].sort(), [rows]);
  const selectedRow = useRef<HTMLTableRowElement | null>(null);
  // A combination picked in the chart may be far down the list: bring its row into view.
  useEffect(() => { selectedRow.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); }, [selected]);
  const [story, setStory] = useState<string | null>(null);
  const shown = useMemo(
    () =>
      rows
        .map((r, index) => ({ r, index }))
        .filter(({ r }) => story === null || r.story === story)
        .sort((a, b) => Number(a.r.passes) - Number(b.r.passes) || dcOf(b.r) - dcOf(a.r)),
    [rows, story],
  );

  return (
    <div className="combos">
      <div className="chips" role="group" aria-label="Filtrar por piso">
        <button aria-pressed={story === null} onClick={() => setStory(null)}>Todos</button>
        {stories.map((s) => (
          <button key={s} aria-pressed={story === s} onClick={() => setStory(s)}>{s}</button>
        ))}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Piso</th><th>Combinación</th><th>Ubic.</th>
              <th className="num">Pu (t)</th><th className="num">M3 (t·m)</th><th className="num">M2 (t·m)</th>
              <th className="num">D/C</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ r, index }) => {
              const dc = dcOf(r);
              return (
                <tr
                  key={`${r.story}-${r.combo}-${r.location}-${index}`}
                  data-state={r.passes ? "pass" : "fail"}
                  aria-selected={onSelect ? selected === index : undefined}
                  ref={selected === index ? selectedRow : undefined}
                  tabIndex={onSelect ? 0 : undefined}
                  className={onSelect ? "selectable" : undefined}
                  onClick={onSelect ? () => onSelect(index) : undefined}
                  onKeyDown={onSelect ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(index); } } : undefined}
                >
                  <td>{r.story}</td>
                  <td>{r.combo}</td>
                  <td>{r.location === "Bottom" ? "Base" : r.location === "Top" ? "Tope" : r.location}</td>
                  <td className="num">{f1(r.pu)}</td>
                  <td className="num">{f1(r.m3)}</td>
                  <td className="num">{f1(r.m2)}</td>
                  <td className="num dc">
                    <span className="dc-bar" aria-hidden><span style={{ width: `${Math.min(dc, 1.6) / 1.6 * 100}%` }} /></span>
                    <span>{dc.toFixed(2)}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
