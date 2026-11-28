import type { Criterio, CriterioAdvertencia, CriterioBlock } from "../types";

export const CRITERIO_LABEL: Record<Criterio, string> = {
  ingeniero: "Ingeniero (Proyecto_BIM)",
  e060: "E.060",
};

/** What each profile means, shown under the selector. */
export const CRITERIO_NOTE: Record<Criterio, string> = {
  ingeniero:
    "Aplica los criterios de diseño del repositorio Proyecto_BIM del ingeniero (recubrimiento 5 cm, áreas y espaciamientos de sus hojas, c y Leb de su predimensionamiento, corte con Mn/Mua ≤ R, estribos con so sin acotar). "
    + "Están transcritos de sus Excel y pendientes de que el ingeniero los confirme; donde su regla es menos estricta que E.060 se aplica igual y se avisa.",
  e060: "Mantiene el comportamiento anterior del motor (E.060 tal como estaba implementado).",
};

const KIND_LABEL: Record<CriterioAdvertencia["tipo"], string> = {
  pendiente: "Pendiente",
  e060: "Menos estricto que E.060",
  info: "Nota",
};

/** The criterion a result was computed with, the criteria applied and every warning the engine raised, so the
 * engineer sees what the source leaves open and where the engineer's rule is less strict than E.060. */
export function CriterioNote({ block }: { block: CriterioBlock }) {
  const warnings = block.advertencias;
  const unverified = block.criterios.filter((c) => !c.verificado).length;
  return (
    <section className="etabs-criterio" aria-label="Criterio de diseño">
      <p>
        <b>Criterio:</b> {block.etiqueta}
        {block.redundante ? " · placa redundante (fuerzas ×1.25)" : ""}
        {block.perfil === "ingeniero"
          ? ` · ${block.criterios.length} criterios aplicados, ${unverified} sin verificar, ${block.pendientes.length} puntos abiertos`
          : ""}
      </p>
      {warnings.length > 0 && (
        <ul className="etabs-warnings" aria-label="Advertencias del criterio">
          {warnings.map((w, i) => (
            <li key={`${w.criterio}-${i}`} data-kind={w.tipo}>
              <b>{KIND_LABEL[w.tipo]}</b> · <span className="mono">{w.criterio}</span>
              {w.articulo ? <> · <span className="mono">{w.articulo}</span></> : null}: {w.mensaje}
            </li>
          ))}
        </ul>
      )}
      {block.criterios.length > 0 && (
        <details>
          <summary>Criterios aplicados</summary>
          <ul className="articles">
            {block.criterios.map((c) => (
              <li key={c.id}><span className="mono">{c.id}</span> · {c.descripcion} <span className="muted">({c.fuente})</span></li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
