import { useState } from "react";
import type { AutocadOutcome } from "../types";

const asText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const DRAFT_NOTE = "Borrador sin aprobar: no válido para construcción";

type Phase =
  | { name: "idle" }
  | { name: "drawing" }
  | { name: "done"; outcome: AutocadOutcome }
  | { name: "failed"; message: string };

/** Sends section files to AutoCAD as an unsigned DRAFT, straight away: no name, no CIP, no approval. The
 * drawing carries the "BORRADOR - SIN APROBAR" stamp; this control only asks and reports. */
export function DraftDraw({ label, text = "Dibujar borrador en AutoCAD", draw }: {
  /** What the draft is of ("P1"), when several drafts share a screen; names the button for assistive technology. */
  label?: string;
  /** The visible button text. */
  text?: string;
  /** Sends the draft to AutoCAD; the caller knows which section files it covers. */
  draw: () => Promise<AutocadOutcome>;
}) {
  const [phase, setPhase] = useState<Phase>({ name: "idle" });
  const drawing = phase.name === "drawing";
  const of = label ? ` de ${label}` : "";

  const run = async () => {
    setPhase({ name: "drawing" });
    try {
      setPhase({ name: "done", outcome: await draw() });
    } catch (e) {
      setPhase({ name: "failed", message: asText(e) });
    }
  };

  return (
    <span className="draft-draw">
      <button type="button" className="link" aria-label={label ? `Dibujar borrador en AutoCAD${of}` : undefined} disabled={drawing} onClick={() => void run()}>
        {text}
      </button>
      <span className="muted"> · {DRAFT_NOTE}</span>
      {phase.name === "drawing" && <>{" · "}<span className="note" role="status">Dibujando el borrador{of} en AutoCAD…</span></>}
      {phase.name === "failed" && (
        <>
          {" · "}
          <span className="error" role="alert">{phase.message}</span>{" "}
          <button type="button" className="link" aria-label={label ? `Reintentar el borrador${of}` : undefined} onClick={() => void run()}>Reintentar</button>
        </>
      )}
      {phase.name === "done" && (
        <>
          {" · "}
          <span className={phase.outcome.mode === "dxf" ? "note" : "notice"} role="status">
            {phase.outcome.message}{phase.outcome.warning ? ` ${phase.outcome.warning}` : ""}
          </span>
        </>
      )}
    </span>
  );
}
