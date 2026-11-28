import { useEffect, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { FIGURE } from "../report";

/** The calculation report on screen, before the engineer saves it. */
export function ReportView({ markdown, figures = {}, saved = null, onSave, onClose }: {
  markdown: string;
  /** Drawings for the report's figure placeholders, by key (detalle, diagrama-0, diagrama-90). */
  figures?: Record<string, ReactNode>;
  /** Where it was saved last, if it was. */
  saved?: string | null;
  onSave: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  // text and numbered figures, in the order of the report
  const parts: ReactNode[] = [];
  let last = 0, n = 0;
  for (const m of markdown.matchAll(FIGURE)) {
    parts.push(<Markdown key={`t${n}`} remarkPlugins={[remarkGfm]}>{markdown.slice(last, m.index)}</Markdown>);
    n += 1;
    parts.push(
      <figure key={`f${n}`} className="report-figure">
        {figures[m[1]] ?? null}
        <figcaption>Figura {n} {m[2]}</figcaption>
      </figure>,
    );
    last = m.index! + m[0].length;
  }
  parts.push(<Markdown key="end" remarkPlugins={[remarkGfm]}>{markdown.slice(last)}</Markdown>);

  return (
    <div className="report-backdrop" onClick={onClose}>
      <div className="report" role="dialog" aria-modal="true" aria-label="Memoria de cálculo" onClick={(e) => e.stopPropagation()}>
        <header className="report-bar">
          <h2>Memoria de cálculo</h2>
          {saved && <span className="muted small">Guardada en {saved}</span>}
          <button className="primary" onClick={() => window.print()} title="Elige 'Guardar como PDF' en el diálogo">PDF / Imprimir</button>
          <button className="secondary" onClick={onSave}>Guardar .md…</button>
          <button className="secondary" onClick={onClose}>Cerrar</button>
        </header>
        <article className="report-body md">
          {parts}
        </article>
      </div>
    </div>
  );
}
