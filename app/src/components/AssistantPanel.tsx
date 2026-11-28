import { useState } from "react";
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

type Entry = { role: "user" | "assistant"; text: string; tools: ToolEvent[] };

const SUGGESTIONS = [
  "¿Por qué cumple o no cumple esta placa?",
  "Propón un armado con menos acero y verifícalo.",
  "Explica el diseño por corte del piso N1.",
  "Verifica la flexocompresión biaxial con ambos signos.",
];

/** Chat with the design assistant. The engine calls it makes are shown inline, so the engineer
 * can see which numbers came from the verified engine. */
export function AssistantPanel({ hasKey, onSaveKey, onForgetKey, onAsk }: {
  hasKey: boolean;
  onSaveKey: (key: string) => void;
  onForgetKey: () => void;
  onAsk: (question: string, onTool: (e: ToolEvent) => void) => Promise<string>;
}) {
  const [key, setKey] = useState("");
  const [question, setQuestion] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!hasKey) {
    return (
      <form className="calc" onSubmit={(e) => { e.preventDefault(); if (key.trim()) onSaveKey(key.trim()); }}>
        <p className="lede">
          El asistente usa Claude. Ingresa tu clave de API de Anthropic: se guarda solo en este equipo y se usa
          únicamente para hablar con Claude. Cada consulta consume uso de tu cuenta.
        </p>
        <div className="calc-form">
          <label className="field">Clave de API de Anthropic
            <input type="password" className="key" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-ant-…" />
          </label>
          <button className="primary" type="submit" disabled={!key.trim()}>Guardar clave</button>
        </div>
      </form>
    );
  }

  const send = async (q: string) => {
    const text = q.trim();
    if (!text || busy) return;
    setQuestion("");
    setError(null);
    setBusy(true);
    const tools: ToolEvent[] = [];
    setEntries((es) => [...es, { role: "user", text, tools: [] }, { role: "assistant", text: "", tools }]);
    const update = (patch: Partial<Entry>) =>
      setEntries((es) => es.map((e, i) => (i === es.length - 1 ? { ...e, ...patch } : e)));
    try {
      const answer = await onAsk(text, (ev) => { tools.push(ev); update({ tools: [...tools] }); });
      update({ text: answer, tools: [...tools] });
    } catch (e) {
      setEntries((es) => es.slice(0, -1));
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="chat">
      <div className="chat-log" aria-live="polite">
        {entries.length === 0 && (
          <p className="muted">
            Pregunta sobre esta placa. El asistente explica y propone, pero cada número sale del motor de cálculo,
            y la aprobación es siempre tuya.
          </p>
        )}
        {entries.map((e, i) => (
          <div key={i} className={`msg msg-${e.role}`}>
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
      {entries.length === 0 && (
        <div className="chips">
        {SUGGESTIONS.map((s) => (
          <button key={s} disabled={busy} onClick={() => send(s)}>{s}</button>
        ))}
      </div>
      )}
      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); send(question); }}>
        <label className="sr-only" htmlFor="q">Pregunta</label>
        <input id="q" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Pregunta sobre esta placa…" disabled={busy} />
        <button className="primary" type="submit" disabled={busy || !question.trim()}>Preguntar</button>
        <button type="button" className="link" onClick={onForgetKey}>Cambiar clave</button>
      </form>
    </div>
  );
}
