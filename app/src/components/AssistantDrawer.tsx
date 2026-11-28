import type { ReactNode } from "react";

/** Right-hand side panel for the assistant. Folded, it leaves a narrow labelled rail so the
 * results keep the full width; open, it sits beside them without covering anything. */
export function AssistantDrawer({ open, onToggle, children, overlay = false, label = "Asistente IA", sub = "Claude explica y propone · las cifras vienen del motor · la aprobación es tuya" }: {
  open: boolean; onToggle: () => void; children: ReactNode;
  /** A drawer that opens over the screen from a button elsewhere (the Inicio); closed, it takes no room. */
  overlay?: boolean; label?: string; sub?: string;
}) {
  if (overlay) {
    if (!open) return null;
    return (
      <aside className="drawer drawer-overlay" data-open aria-label={label} role="dialog">
        <div className="drawer-body" id="assistant-body">
          <header className="drawer-head">
            <h2>{label}</h2>
            <button type="button" className="icon-btn" aria-label="Cerrar asistente" onClick={onToggle}>×</button>
          </header>
          <p className="drawer-sub">{sub}</p>
          {children}
        </div>
      </aside>
    );
  }
  return (
    <aside className="drawer" data-open={open} aria-label="Asistente IA">
      <button className="drawer-toggle" aria-expanded={open} aria-controls="assistant-body" onClick={onToggle}>
        <span className="drawer-mark" aria-hidden>{open ? "›" : "‹"}</span>
        <span className="drawer-label">{label}</span>
      </button>
      {open && (
        <div className="drawer-body" id="assistant-body">
          <p className="drawer-sub">{sub}</p>
          {children}
        </div>
      )}
    </aside>
  );
}
