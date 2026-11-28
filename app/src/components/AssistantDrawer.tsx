import type { ReactNode } from "react";

/** Right-hand side panel for the assistant. Folded, it leaves a narrow labelled rail so the
 * results keep the full width; open, it sits beside them without covering anything. */
export function AssistantDrawer({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <aside className="drawer" data-open={open} aria-label="Asistente IA">
      <button className="drawer-toggle" aria-expanded={open} aria-controls="assistant-body" onClick={onToggle}>
        <span className="drawer-mark" aria-hidden>{open ? "›" : "‹"}</span>
        <span className="drawer-label">Asistente IA</span>
      </button>
      {open && (
        <div className="drawer-body" id="assistant-body">
          <p className="drawer-sub">Claude explica y propone · las cifras vienen del motor · la aprobación es tuya</p>
          {children}
        </div>
      )}
    </aside>
  );
}
