import { useEffect, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** The calculation report on screen, before the engineer saves it. */
export function ReportView({ markdown, figure = null, saved = null, onSave, onClose }: {
  markdown: string;
  /** The detail drawing, placed after the title. */
  figure?: ReactNode;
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

  // the drawing goes after the data section, before the checks
  const cut = markdown.indexOf("\n## 2.");
  const [head, rest] = cut < 0 ? [markdown, ""] : [markdown.slice(0, cut), markdown.slice(cut)];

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
          <Markdown remarkPlugins={[remarkGfm]}>{head}</Markdown>
          {figure && <figure className="report-figure">{figure}<figcaption>Detalle de armado</figcaption></figure>}
          {rest && <Markdown remarkPlugins={[remarkGfm]}>{rest}</Markdown>}
        </article>
      </div>
    </div>
  );
}
