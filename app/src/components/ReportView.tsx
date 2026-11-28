import { useEffect } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** The calculation report on screen, before the engineer saves it. */
export function ReportView({ markdown, saved = null, onSave, onClose }: {
  markdown: string;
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

  return (
    <div className="report-backdrop" onClick={onClose}>
      <div className="report" role="dialog" aria-modal="true" aria-label="Memoria de cálculo" onClick={(e) => e.stopPropagation()}>
        <header className="report-bar">
          <h2>Memoria de cálculo</h2>
          {saved && <span className="muted small">Guardada en {saved}</span>}
          <button className="primary" onClick={onSave}>Guardar…</button>
          <button className="secondary" onClick={onClose}>Cerrar</button>
        </header>
        <article className="report-body md"><Markdown remarkPlugins={[remarkGfm]}>{markdown}</Markdown></article>
      </div>
    </div>
  );
}
