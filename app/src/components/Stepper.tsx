export type StepId = "etabs" | "files" | "sign" | "results" | "approval" | "model3d";

export const STEPS: { id: StepId; label: string; hint: string }[] = [
  { id: "etabs", label: "Desde ETABS", hint: "Diseño del modelo abierto" },
  { id: "files", label: "Archivos", hint: "Sección y fuerzas" },
  { id: "sign", label: "Signo de M", hint: "Eje local del pier" },
  { id: "results", label: "Resultados", hint: "Verificación E.060" },
  { id: "approval", label: "Aprobación", hint: "Firma del ingeniero" },
  { id: "model3d", label: "Modelo 3D", hint: "Todo lo diseñado" },
];

/** The design flow is a real sequence, so steps are numbered; later steps unlock as data is ready. */
export function Stepper({ current, reachable, onGo }: {
  current: StepId;
  reachable: Set<StepId>;
  onGo: (s: StepId) => void;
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
            <span className="step-hint">{s.hint}</span>
          </span>
        </button>
      ))}
    </nav>
  );
}
