import { useMemo, useState } from "react";
import { ifcElementCount, ifcScene, ifcStories, type IfcModel } from "../model3d/ifcRead";
import { cutAt, cutLabel } from "../model3d/levels";
import { statusColor } from "../model3d/scene";
import type { GroupStatus } from "../model3d/types";
import { Model3DView } from "./Model3DView";

const STATUS_LABEL: Record<GroupStatus, string> = { complete: "Completo", revisar: "Revisar", aprobado: "Aprobado" };
const ORDER: GroupStatus[] = ["complete", "revisar", "aprobado"];

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The IFC file the app exported, read back and drawn in the same 3D view: proof that what Revit receives is complete.
 * Designed walls keep their status colour and bars; columns, beams and slabs are the grey context. */
export function IfcPanel({ file, model, showRebar, showSlabs, onRebar, onSlabs, onBack }: {
  file: string;
  model: IfcModel;
  showRebar: boolean;
  showSlabs: boolean;
  onRebar: (on: boolean) => void;
  onSlabs: (on: boolean) => void;
  onBack: () => void;
}) {
  const [cut, setCut] = useState<number | null>(null); // slider position; null = whole building
  const stories = useMemo(() => ifcStories(model), [model]);
  const last = Math.max(0, stories.length - 1);
  const position = cut === null ? last : Math.min(cut, last);
  const scene = useMemo(() => ifcScene(model, cutAt(stories, position), { rebar: showRebar, slabs: showSlabs }), [model, stories, position, showRebar, showSlabs]);
  const walls = model.elements.filter((e) => e.kind === "wall");
  const by = (s: GroupStatus) => walls.filter((w) => w.status === s).length;
  const c = model.counts;
  const bad = model.unsupported;
  const badTip = `${plural(bad.total, "elemento no soportado", "elementos no soportados")}: ${Object.entries(bad.types).map(([t, n]) => `${t} ×${n}`).join(", ")}`;

  return (
    <div className="m3d-ifc">
      <div className="m3d-views">
        <span className="m3d-badge mono" title={bad.total > 0 ? badTip : undefined}>
          IFC: {ifcElementCount(model)} elementos · {fileName(file)}
        </span>
        <button type="button" onClick={onBack}>Volver al modelo</button>
        <label className="m3d-toggle"><input type="checkbox" checked={showRebar} onChange={(e) => onRebar(e.target.checked)} /> Mostrar armado</label>
        <label className="m3d-toggle"><input type="checkbox" checked={showSlabs} onChange={(e) => onSlabs(e.target.checked)} /> Mostrar losas</label>
      </div>
      <p className="m3d-legend" aria-label="Contenido del IFC">
        {ORDER.filter((s) => by(s) > 0).map((s) => (
          <span key={s}><span className="m3d-chip" style={{ background: `rgb(${statusColor(s).join(",")})` }} />{STATUS_LABEL[s]} <b>{by(s)}</b></span>
        ))}
        <span className="muted">
          {plural(c.wall, "muro", "muros")} · {plural(c.column, "columna", "columnas")} · {plural(c.beam, "viga", "vigas")} · {plural(c.slab, "losa", "losas")} · {plural(c.bar, "barra", "barras")} · {plural(c.storey, "piso", "pisos")}
        </span>
      </p>
      {model.elements.length === 0 ? (
        <p className="muted">El archivo no tiene elementos que el visor sepa dibujar.</p>
      ) : (
        <div className="m3d-stage">
          <Model3DView key={file} scene={scene} bounds={model.bounds} selected={null} onSelect={() => undefined} />
          <div className="m3d-controls">
            <label className="field">Corte por piso
              <input type="range" min={0} max={last} step={1} value={position} disabled={stories.length < 2}
                aria-valuetext={cutLabel(stories, position)} onChange={(e) => setCut(Number(e.target.value))} />
            </label>
            <span className="mono m3d-cut">{cutLabel(stories, position)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
