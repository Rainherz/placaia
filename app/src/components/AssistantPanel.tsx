import { useEffect, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ToolEvent } from "../assistant";

/** Engine calls of one answer: repeats merged (×n); many of them folded into one line. */
function ToolLog({ tools }: { tools: ToolEvent[] }) {
  if (tools.length === 0) return null;
  const merged: { t: ToolEvent; n: number }[] = [];
  for (const t of tools) {
    const same = merged.find((m) => m.t.summary === t.summary && m.t.ok === t.ok);
    if (same) same.n += 1;
    else merged.push({ t, n: 1 });
  }
  const lines = merged.map(({ t, n }, j) => (
    <p key={j} className={`tool ${t.ok ? "" : "tool-error"}`}>Motor: {t.summary}{n > 1 ? ` ×${n}` : ""}</p>
  ));
  if (tools.length <= 3) return <>{lines}</>;
  return (
    <details className="tool-log">
      <summary>Motor: {tools.length} cálculos{tools.some((t) => !t.ok) ? " (con avisos)" : ""}</summary>
      {lines}
    </details>
  );
}

type Message = { n: number; role: "user" | "assistant"; text: string; tools: ToolEvent[] };
/** A layout proposal of the engine, shown in the conversation at the moment it was made. */
type ProposalEntry = { n: number; role: "proposal"; id: number };
type Entry = Message | ProposalEntry;

const STORE = "placaia.chat.";
const load = (key?: string): Entry[] => {
  if (!key) return [];
  try { return JSON.parse(localStorage.getItem(STORE + key) ?? "[]") as Entry[]; } catch { return []; }
};
const save = (key: string | undefined, es: Entry[]) => {
  if (!key) return;
  try { if (es.length) localStorage.setItem(STORE + key, JSON.stringify(es)); else localStorage.removeItem(STORE + key); } catch { /* private mode */ }
};
const nextN = (es: Entry[]) => es.reduce((m, e) => Math.max(m, e.n ?? 0), 0) + 1;

const SUGGESTIONS = [
  "¿Por qué cumple o no cumple esta placa?",
  "Propón un armado con menos acero y verifícalo.",
  "Explica el diseño por corte del piso N1.",
  "Verifica la flexocompresión biaxial con ambos signos.",
];

/** Chat with the design assistant. The engine calls it makes are shown inline, so the engineer
 * can see which numbers came from the verified engine. */
export function AssistantPanel({ hasKey, onSaveKey, onForgetKey, onAsk, storageKey, onReset, proposalId = null, renderProposal, header, keyless = false, quickActions, intro, placeholder = "Pregunta sobre esta placa…" }: {
  hasKey: boolean;
  /** The chat works without a key: `onAsk` answers the quick actions by itself and the key form is one click away. */
  keyless?: boolean;
  /** Chips above the input that send their own text, always visible. */
  quickActions?: string[];
  /** Text of the empty conversation. */
  intro?: string;
  placeholder?: string;
  /** Where this wall's conversation is kept on this computer; none: not kept. */
  storageKey?: string;
  onReset?: () => void;
  /** Engine proposal now in force (null: none); it joins the conversation when it appears. */
  proposalId?: number | null;
  /** Draws a proposal entry: `live` for the one in force, a short line for older ones. */
  renderProposal?: (id: number, live: boolean) => ReactNode;
  /** Shown above the conversation (e.g. the button that asks the engine for a proposal). */
  header?: ReactNode;
  onSaveKey: (key: string) => void;
  onForgetKey: () => void;
  onAsk: (question: string, onTool: (e: ToolEvent) => void) => Promise<string>;
}) {
  const [key, setKey] = useState("");
  const [question, setQuestion] = useState("");
  const [entries, setEntries] = useState<Entry[]>(() => load(storageKey));
  const [loadedKey, setLoadedKey] = useState(storageKey);
  if (loadedKey !== storageKey) { setLoadedKey(storageKey); setEntries(load(storageKey)); } // another wall
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [askKey, setAskKey] = useState(false);

  useEffect(() => { save(storageKey, entries); }, [storageKey, entries]);
  useEffect(() => {
    if (proposalId == null) return;
    setEntries((es) => es.some((e) => e.role === "proposal" && e.id === proposalId)
      ? es : [...es, { n: nextN(es), role: "proposal", id: proposalId }]);
  }, [proposalId]);

  const live = (id: number) => renderProposal?.(id, id === proposalId) ?? null;

  if ((!hasKey && !keyless) || askKey) {
    return (
      <>
      {header}
      {proposalId != null && live(proposalId)}
      <form className="calc" onSubmit={(e) => { e.preventDefault(); if (key.trim()) { onSaveKey(key.trim()); setAskKey(false); } }}>
        <p className="lede">
          El asistente usa Claude. Ingresa tu clave de API de Anthropic: se guarda solo en este equipo y se usa
          únicamente para hablar con Claude. Cada consulta consume uso de tu cuenta.
        </p>
        <div className="calc-form">
          <label className="field">Clave de API de Anthropic
            <input type="password" className="key" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-ant-…" />
          </label>
          <button className="primary" type="submit" disabled={!key.trim()}>Guardar clave</button>
          {keyless && <button type="button" className="link" onClick={() => setAskKey(false)}>Volver al chat</button>}
        </div>
      </form>
      </>
    );
  }

  const send = async (q: string) => {
    const text = q.trim();
    if (!text || busy) return;
    setQuestion("");
    setError(null);
    setBusy(true);
    const tools: ToolEvent[] = [];
    let mine = 0; // the answer being written: proposals may be appended after it meanwhile
    setEntries((es) => {
      const n = nextN(es);
      mine = n + 1;
      return [...es, { n, role: "user", text, tools: [] }, { n: n + 1, role: "assistant", text: "", tools }];
    });
    const update = (patch: Partial<Message>) =>
      setEntries((es) => es.map((e) => (e.n === mine && e.role !== "proposal" ? { ...e, ...patch } : e)));
    try {
      const answer = await onAsk(text, (ev) => { tools.push(ev); update({ tools: [...tools] }); });
      update({ text: answer, tools: [...tools] });
    } catch (e) {
      setEntries((es) => es.filter((e) => e.n !== mine));
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const reset = () => { setEntries([]); setError(null); onReset?.(); };

  return (
    <div className="chat">
      {header}
      <div className="chat-log" aria-live="polite">
        {entries.length === 0 && (
          <p className="muted">
            {intro ?? "Pregunta sobre esta placa. El asistente explica y propone, pero cada número sale del motor de cálculo, y la aprobación es siempre tuya."}
          </p>
        )}
        {entries.map((e) => e.role === "proposal" ? (
          <div key={e.n} className="msg msg-proposal">{live(e.id)}</div>
        ) : (
          <div key={e.n} className={`msg msg-${e.role}`}>
            <ToolLog tools={e.tools} />
            {e.text ? (
              e.role === "assistant" ? (
                // the model writes markdown; react-markdown never runs raw HTML from it
                <div className="msg-text md"><Markdown remarkPlugins={[remarkGfm]}>{e.text}</Markdown></div>
              ) : (
                <p className="msg-text">{e.text}</p>
              )
            ) : (
              e.role === "assistant" && <p className="muted">Analizando…</p>
            )}
          </div>
        ))}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {quickActions && (
        <div className="chips chips-quick" role="group" aria-label="Acciones rápidas">
          {quickActions.map((q) => <button key={q} type="button" disabled={busy} onClick={() => send(q)}>{q}</button>)}
        </div>
      )}
      {entries.length === 0 && !quickActions && (
        <div className="chips">
        {SUGGESTIONS.map((s) => (
          <button key={s} disabled={busy} onClick={() => send(s)}>{s}</button>
        ))}
      </div>
      )}
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(question); }}>
        <label className="sr-only" htmlFor="q">Pregunta</label>
        <input id="q" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={placeholder} disabled={busy} />
        <button className="primary" type="submit" disabled={busy || !question.trim()}>Preguntar</button>
        <span className="chat-links">
          {entries.length > 0 && <button type="button" className="link" disabled={busy} onClick={reset}>Nueva conversación</button>}
          {hasKey
            ? <button type="button" className="link" onClick={onForgetKey}>Cambiar clave</button>
            : <button type="button" className="link" onClick={() => setAskKey(true)}>Conversar con Claude (clave de API)</button>}
        </span>
      </form>
    </div>
  );
}
