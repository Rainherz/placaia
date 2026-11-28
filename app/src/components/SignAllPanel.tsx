import { useState } from "react";
import type { ApprovalRecord, ApprovalRequest, AutocadItem, AutocadOutcome, EtabsGroup, EtabsPier, Sign } from "../types";

const SIGN_LABEL: Record<Sign, string> = { as_exported: "Como ETABS", inverted: "Invertido" };
const asText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const groupName = (g: EtabsGroup) =>
  g.title ?? (g.stories.length > 1 ? `${g.stories[0]}-${g.stories[g.stories.length - 1]}` : (g.stories[0] ?? "-"));

/** What this panel needs from the backend. */
export interface SignAllEngine {
  approveGroups: (sign: Sign, request: ApprovalRequest, sections: string[]) => Promise<ApprovalRecord[]>;
  autocadDraw: (items: AutocadItem[]) => Promise<AutocadOutcome>;
  /** Draw section files as an unsigned DRAFT: no approval, no CIP. */
  autocadDrawDraft: (sections: string[]) => Promise<AutocadOutcome>;
}

type Phase =
  | { name: "idle" }
  | { name: "signing" }
  | { name: "drawing"; records: ApprovalRecord[] }
  | { name: "done"; outcome: AutocadOutcome }
  | { name: "draw-failed"; records: ApprovalRecord[]; message: string };

/** The groups of a pier that have a section file the engine could build: what one signature can cover. */
export const signableGroups = (pier: EtabsPier) => pier.groups.filter((g) => g.found && g.section);

const noun = (n: number) => `${n} ${n === 1 ? "detalle" : "detalles"}`;

/** One signature for all the listed groups of a pier ("Aprobar y dibujar todas"). Each group is
 * re-verified by the engine and recorded as its own approval; then they are drawn side by side in AutoCAD.
 * Nothing is drawn unless every approval was recorded, and the CIP is required. */
export function SignAllPanel({ pier, signs, engine, onClose }: {
  pier: EtabsPier;
  /** Sign conventions the design was run for; empty means both. */
  signs: Sign[];
  engine: SignAllEngine;
  onClose: () => void;
}) {
  const groups = signableGroups(pier);
  const sections = [...new Set(groups.map((g) => g.section as string))];
  const allowed = (Object.keys(SIGN_LABEL) as Sign[]).filter((s) => signs.length === 0 || signs.includes(s));
  const [engineer, setEngineer] = useState("");
  const [cip, setCip] = useState("");
  const [notes, setNotes] = useState("");
  const [sign, setSign] = useState<Sign | null>(allowed.length === 1 ? allowed[0] : null);
  const [confirmed, setConfirmed] = useState(false);
  const [phase, setPhase] = useState<Phase>({ name: "idle" });
  const [error, setError] = useState<string | null>(null);

  const working = phase.name === "signing" || phase.name === "drawing";
  const ready = sections.length > 0 && engineer.trim() !== "" && cip.trim() !== "" && sign !== null && confirmed && phase.name === "idle";

  const draw = async (records: ApprovalRecord[]) => {
    setPhase({ name: "drawing", records });
    try {
      const items = records.map((r, i) => ({ approval_id: r.id, section: sections[i] }));
      setPhase({ name: "done", outcome: await engine.autocadDraw(items) });
    } catch (e) {
      setPhase({ name: "draw-failed", records, message: asText(e) });
    }
  };

  const submit = async () => {
    if (!ready || sign === null) return;
    setPhase({ name: "signing" });
    setError(null);
    let records: ApprovalRecord[];
    try {
      records = await engine.approveGroups(
        sign,
        { engineer: engineer.trim(), cip: cip.trim(), notes: notes.trim(), sign_confirmed: confirmed, hm: pier.hm_m, delta_u: pier.delta_u_cm },
        sections,
      );
    } catch (e) {
      setError(asText(e));
      setPhase({ name: "idle" });
      return;
    }
    await draw(records);
  };

  return (
    <form className="approval-form sign-all" aria-label={`Aprobar y dibujar todas las de ${pier.pier}`} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <h3>Aprobar y dibujar todas · {pier.pier}</h3>
      <p className="muted">
        Una sola firma cubre {sections.length === 1 ? "este grupo" : `estos ${sections.length} grupos`}; queda registrada por grupo, con la huella
        de cada archivo. PlacaIA vuelve a verificar cada grupo antes de guardar y solo dibuja lo aprobado.
      </p>
      <ul className="articles">
        {groups.map((g) => <li key={g.section}>{groupName(g)} · {g.stories.join(", ")}</li>)}
      </ul>
      <label className="field">Ingeniero responsable
        <input value={engineer} disabled={working} onChange={(e) => setEngineer(e.target.value)} placeholder="Nombre y apellidos" />
      </label>
      <label className="field">CIP
        <input value={cip} disabled={working} onChange={(e) => setCip(e.target.value)} inputMode="numeric" />
      </label>
      <label className="field wide">Notas
        <input value={notes} disabled={working} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <fieldset className="etabs-signs">
        <legend>Signo de M</legend>
        {allowed.map((s) => (
          <label key={s} className="check">
            <input type="radio" name={`sign-all-${pier.pier}`} checked={sign === s} disabled={working} onChange={() => setSign(s)} />{SIGN_LABEL[s]}
          </label>
        ))}
      </fieldset>
      <label className="check">
        <input type="checkbox" checked={confirmed} disabled={working} onChange={(e) => setConfirmed(e.target.checked)} />
        Revisé la convención de signo con el eje local del pier en ETABS.
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      {phase.name === "signing" && <p className="note" role="status">Verificando y registrando la aprobación de {sections.length} {sections.length === 1 ? "grupo" : "grupos"}…</p>}
      {phase.name === "drawing" && <p className="note" role="status">Dibujando {noun(phase.records.length)} en AutoCAD…</p>}
      {phase.name === "draw-failed" && (
        <p className="error" role="alert">
          Aprobado y registrado, pero no se dibujó: {phase.message}{" "}
          <button type="button" className="link" onClick={() => void draw(phase.records)}>Reintentar</button>
        </p>
      )}
      {phase.name === "done" && <p className={phase.outcome.mode === "dxf" ? "note" : "notice"} role="status">{phase.outcome.message}</p>}
      <div className="actions">
        <button type="button" className="link" disabled={working} onClick={onClose}>Cerrar</button>
        {(phase.name === "idle" || phase.name === "signing") && (
          <button className="primary" type="submit" disabled={!ready}>Aprobar y dibujar todas</button>
        )}
      </div>
    </form>
  );
}
