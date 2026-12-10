export type StepId = "etabs" | "files" | "sign" | "results" | "approval" | "model3d";

/** Views of the app: the design flow plus the independent external tools. */
export type ViewId = StepId | "zapatas" | "home";

export const STEPS: { id: StepId; label: string; hint: string }[] = [
  { id: "etabs", label: "Desde ETABS", hint: "Diseño del modelo abierto" },
  { id: "files", label: "Archivos", hint: "Sección y fuerzas" },
  { id: "sign", label: "Signo de M", hint: "Eje local del pier" },
  { id: "results", label: "Resultados", hint: "Verificación E.060" },
  { id: "approval", label: "Aprobación", hint: "Firma del ingeniero" },
  { id: "model3d", label: "Modelo 3D", hint: "Todo lo diseñado" },
];

/** The design flow is a real sequence, so steps are numbered; later steps unlock as data is ready. */
export function Stepper({ current, reachable, onGo, hints }: {
  current: ViewId;
  reachable: Set<StepId>;
  onGo: (s: StepId) => void;
  /** Replaces the hint of a step (e.g. a step the app completed by itself). */
  hints?: Partial<Record<StepId, string>>;
}) {
  return (
    <nav className="stepper" aria-label="Pasos">
      {STEPS.map((s, i) => (
        <button
          key={s.id}
          className="step"
          aria-current={s.id === current ? "step" : undefined}
          disabled={!reachable.has(s.id)}
          onClick={() => onGo(s.id)}
        >
          <span className="step-n">{i + 1}</span>
          <span className="step-text">
            <span className="step-label">{s.label}</span>
            <span className="step-hint">{hints?.[s.id] ?? s.hint}</span>
          </span>
        </button>
      ))}
    </nav>
  );
}

/** Programs that run on their own and are only shown inside PlacaIA. They are not part of the numbered flow
 * and never touch it: they stay reachable at any time. */
export function ToolTabs({ current, onGo, zapatas }: { current: ViewId; onGo: (v: ViewId) => void; zapatas?: "up" | "wait" }) {
  return (
    <nav className="stepper stepper-tools" aria-label="Programas externos">
      <button className="step" aria-current={current === "zapatas" ? "step" : undefined} onClick={() => onGo("zapatas")}>
        <span className="step-text">
          <span className="step-label">Zapatas{zapatas && <span className="state-dot" data-state={zapatas} aria-hidden="true" />}</span>
          <span className="step-hint">Programa externo</span>
        </span>
      </button>
    </nav>
  );
}
