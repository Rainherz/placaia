import { useMemo, useState } from "react";
import { dcOf, type CheckRow } from "../types";

const f1 = (v: number) => v.toLocaleString("es-PE", { maximumFractionDigits: 1, minimumFractionDigits: 1 });

/** Every ETABS combination with its demand/capacity ratio; combinations outside the diagram first. */
export function CombosTable({ rows }: { rows: CheckRow[] }) {
  const stories = useMemo(() => [...new Set(rows.map((r) => r.story))].sort(), [rows]);
  const [story, setStory] = useState<string | null>(null);
  const shown = useMemo(
    () =>
      rows
        .filter((r) => story === null || r.story === story)
        .sort((a, b) => Number(a.passes) - Number(b.passes) || dcOf(b) - dcOf(a)),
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
            {shown.map((r, i) => {
              const dc = dcOf(r);
              return (
                <tr key={`${r.story}-${r.combo}-${r.location}-${i}`} data-state={r.passes ? "pass" : "fail"}>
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
