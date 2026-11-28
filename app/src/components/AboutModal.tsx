import { useEffect } from "react";
import pkg from "../../package.json";

const DOES = [
  "Lee el modelo abierto en ETABS",
  "Diseña las placas con el motor Rust (E.060 / E.030)",
  "Diagramas de interacción P-M",
  "Planos en AutoCAD y exportación IFC para Revit",
  "Zapatas del equipo, integradas",
];
const TECH = ["Rust", "Python", "Tauri", "React", "MCP"];

/** "Acerca de": what PlacaIA is, in a compact list. */
export function AboutModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="about-backdrop" onClick={onClose}>
      <div className="about" role="dialog" aria-modal="true" aria-label="Acerca de PlacaIA" onClick={(e) => e.stopPropagation()}>
        <header className="about-head">
          <h2>Placa<span>IA</span> <small className="mono">v{pkg.version}</small></h2>
          <button type="button" className="icon-btn" aria-label="Cerrar" onClick={onClose}>✕</button>
        </header>
        <p className="about-lead">Diseño de placas de concreto armado (E.060 / E.030) desde ETABS.</p>
        <ul className="about-list" aria-label="Qué hace">
          {DOES.map((d) => <li key={d}>{d}</li>)}
        </ul>
        <p className="about-tech" aria-label="Tecnologías">{TECH.map((t) => <span key={t} className="chip chip-static">{t}</span>)}</p>
        <p className="about-rule"><b>La IA propone, el ingeniero aprueba.</b></p>
      </div>
    </div>
  );
}
