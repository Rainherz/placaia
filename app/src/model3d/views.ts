// Which layers each view of the "Modelo 3D" step shows, the story list and framing it uses, and the folder it starts from.
// Pure functions: the step and the scene builder only apply what they return.
import type { BuildingModel, Story, Vec3 } from "./types";

export type ViewMode = "completo" | "placas" | "estructura";

export const VIEW_LABEL: Record<ViewMode, string> = {
  completo: "Edificio completo",
  placas: "Solo placas",
  estructura: "Estructura",
};
export const VIEW_ORDER: ViewMode[] = ["completo", "placas", "estructura"];

export interface ViewOptions {
  mode: ViewMode;
  /** Draw the longitudinal bars and core outlines of the designed walls. */
  showRebar: boolean;
  /** Draw the slabs (only the whole-building view has them). */
  showSlabs: boolean;
}

export interface Layers {
  /** Designed walls, coloured by status. */
  designed: boolean;
  rebar: boolean;
  /** The rest of the ETABS model, in neutral grey. */
  columns: boolean;
  beams: boolean;
  slabs: boolean;
  /** Walls that are not part of the design (a designed wall is drawn by `designed`). */
  walls: boolean;
}

/** Layers of a view. Without the ETABS geometry every view falls back to the designed walls. */
export function layersFor(o: ViewOptions, hasContext: boolean): Layers {
  const context = hasContext && o.mode !== "placas";
  return {
    designed: true,
    rebar: o.showRebar,
    columns: context,
    beams: context,
    walls: context,
    slabs: context && o.mode === "completo" && o.showSlabs,
  };
}

export const hasContext = (model: BuildingModel): boolean => !!model.context;

/** The whole-building view is the default once the ETABS geometry is there; without it only the plates exist. */
export const defaultView = (model: BuildingModel): ViewMode => (hasContext(model) ? "completo" : "placas");

export function viewsAvailable(model: BuildingModel): Record<ViewMode, boolean> {
  const ctx = hasContext(model);
  return { completo: ctx, placas: true, estructura: ctx };
}

/** Stories the cut slider walks through: the designed ones, plus the rest of the building in the context views.
 * A story both documents name keeps the elevation of the design. Lowest first. */
export function viewStories(model: BuildingModel, mode: ViewMode): Story[] {
  if (mode === "placas" || !model.context) return model.stories;
  const known = new Set(model.stories.map((s) => s.name));
  const all = [...model.stories, ...model.context.stories.filter((s) => !known.has(s.name))];
  return all.sort((a, b) => a.z_top - b.z_top || a.name.localeCompare(b.name));
}

/** What the camera frames: the designed walls alone in the plates view, the whole model otherwise. */
export function viewBounds(model: BuildingModel, mode: ViewMode): { min: Vec3; max: Vec3 } {
  if (mode === "placas" || !model.context) return model.bounds;
  const a = model.bounds, b = model.context.bounds;
  return { min: [0, 1, 2].map((i) => Math.min(a.min[i], b.min[i])) as Vec3, max: [0, 1, 2].map((i) => Math.max(a.max[i], b.max[i])) as Vec3 };
}

// ---- the folder the step starts from ----

export const LAST_FOLDER_KEY = "placaia.last-design-dir";

interface ReadStore { getItem(key: string): string | null }
interface WriteStore { setItem(key: string, value: string): void }

/** The folder of the design made in this session, else the one remembered from the last time. */
export function defaultFolder(session: string | null, remembered: string | null): string | null {
  return [session, remembered].map((p) => p?.trim() ?? "").find((p) => p !== "") ?? null;
}

export function readLastFolder(store: ReadStore): string | null {
  try { return store.getItem(LAST_FOLDER_KEY)?.trim() || null; } catch { return null; }
}

export function saveLastFolder(store: WriteStore, dir: string): void {
  try { if (dir.trim()) store.setItem(LAST_FOLDER_KEY, dir.trim()); } catch { /* private mode */ }
}
