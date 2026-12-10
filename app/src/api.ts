// Backend access. The desktop app calls the Rust commands. The bundled P1A example (also used in a
// plain browser) was produced by the same engine; see src-tauri/examples/demo_data.rs.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { stampEvent, type LaunchInfo, type LiveEvent, type LiveRequest } from "./live";
import { DEFAULT_PRECIOS } from "./budget";
import type { BuildingModel, ContextInfo, IfcExport, IfcFile } from "./model3d/types";
import type { Analysis, ApprovalRecord, ApprovalRequest, AutocadItem, AutocadOutcome, BiaxialReport, BoundaryParams, CliInfo, EndCheck, EtabsDesign, EtabsDesignRequest, EtabsDisplacement, EtabsImproveRequest, EtabsImprovement, EtabsStatus, LastUsed, Project, ShearParams, Sign, SignRequest, WallShear, Proposal, RedesignOptions, Revision, Zone, SavedDesign, Precios } from "./types";

export const desktop = isTauri();

type PerSign = {
  analysis: Analysis; shear: WallShear; boundary: EndCheck[];
  /** Engine proposals keyed by the zone kept as it is ("none": free). */
  proposals: Record<"none" | Zone | "cores_150", Proposal>;
};
type Demo = { project: Project; example: { shear: ShearParams; boundary: BoundaryParams }; biaxial: BiaxialReport; signs: Record<Sign, PerSign> };

let demo: Promise<Demo> | null = null;
let usingDemo = false;
// demo: engine revision applied, kept on this computer so it survives closing the app
const DEMO_APPLIED = "placaia.demo-applied";
let demoApplied: { sign: Sign; id: number } | null = null;
let demoRestored = false; // the kept revision is handed back once per session
const keepDemoApplied = (v: typeof demoApplied) => {
  demoApplied = v;
  try { if (v) localStorage.setItem(DEMO_APPLIED, JSON.stringify(v)); else localStorage.removeItem(DEMO_APPLIED); } catch { /* private mode */ }
};
const readDemoApplied = (): typeof demoApplied => {
  try { return JSON.parse(localStorage.getItem(DEMO_APPLIED) ?? "null"); } catch { return null; }
};
const loadDemo = () =>
  (demo ??= fetch(`${import.meta.env.BASE_URL}demo/p1a.json`).then((r) => {
    if (!r.ok) throw new Error("No se encontraron los archivos de ejemplo.");
    return r.json() as Promise<Demo>;
  }));
const demoMode = () => usingDemo || !desktop;

export const isDemo = demoMode;

export async function pickFile(title: string, extensions: string[]): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const path = await open({ title, multiple: false, filters: [{ name: title, extensions }] });
  return typeof path === "string" ? path : null;
}

/** `etabsPath` may be null when the section is a PlacaIA .json that carries its own forces. */
export async function openProject(cdbPath: string, etabsPath: string | null, pier?: string): Promise<Project> {
  const project = await invoke<Project>("open_project", { cdbPath, etabsPath, pier: pier ?? null });
  usingDemo = false;
  return project;
}

export async function openDemo(): Promise<Project> {
  const project = (await loadDemo()).project;
  usingDemo = true;
  demoApplied = readDemoApplied();
  demoRestored = false;
  return project;
}

/** Example inputs (from the office template) when running the demo, otherwise null. */
export async function exampleInputs(): Promise<Demo["example"] | null> {
  return demoMode() ? (await loadDemo()).example : null;
}

export async function analyze(sign: Sign): Promise<Analysis> {
  if (demoMode()) {
    const d = (await loadDemo()).signs[sign];
    const applied = demoApplied?.sign === sign ? demoProposal(d, demoApplied.id) : undefined;
    return applied ? applied.analysis_after : d.analysis;
  }
  return invoke<Analysis>("analyze", { sign });
}

/** Flexure check with some bar diameters swapped. Needs the engine, so desktop only. */
export async function alternative(sign: Sign, replace: Record<string, string>): Promise<Analysis> {
  if (demoMode()) throw new Error("Verificar armados alternativos está disponible en la app de escritorio con tus archivos.");
  return invoke<Analysis>("analyze_alternative", { sign, replace });
}

export async function shear(sign: Sign, params: ShearParams): Promise<WallShear> {
  if (demoMode()) return (await loadDemo()).signs[sign].shear;
  return invoke<WallShear>("shear", { sign, params });
}

export async function boundary(sign: Sign, params: BoundaryParams): Promise<EndCheck[]> {
  if (demoMode()) return (await loadDemo()).signs[sign].boundary;
  return invoke<EndCheck[]>("boundary", { sign, params });
}

/** Biaxial check; "both" evaluates the two sign conventions and reports them side by side. */
export async function checkBiaxial(sign: SignRequest): Promise<BiaxialReport> {
  if (demoMode()) {
    const { biaxial } = await loadDemo();
    return { ...biaxial, signs: biaxial.signs.filter((s) => sign === "both" || s.sign === sign) };
  }
  return invoke<BiaxialReport>("check_biaxial", { sign });
}

/** Ask where to save and write the DXF. Returns the path, or null if the engineer cancelled. */
export async function exportDxf(name: string, required: { low?: number; high?: number } = {}): Promise<string | null> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  const path = await save({ title: "Guardar plano DXF", defaultPath: `${name}.dxf`, filters: [{ name: "DXF", extensions: ["dxf"] }] });
  if (!path) return null;
  await invoke("export_dxf", { path, required });
  return path;
}

/** Record the engineer's approval; the backend re-verifies before saving. Desktop only. */
export async function approve(sign: Sign, request: ApprovalRequest): Promise<ApprovalRecord> {
  if (demoMode()) throw new Error("La aprobación se registra en la app de escritorio.");
  return invoke<ApprovalRecord>("approve", { sign, request });
}

/** One signature over several story groups; each group is re-verified and recorded as its own approval. */
export async function approveGroups(sign: Sign, request: ApprovalRequest, sections: string[]): Promise<ApprovalRecord[]> {
  needDesktop(APPROVE_DESKTOP);
  return invoke<ApprovalRecord[]>("approve_groups", { sign, request, sections });
}

/** Send approved groups to the open AutoCAD (a DXF when it is closed). Never draws without a signature. */
export async function autocadDraw(items: AutocadItem[]): Promise<AutocadOutcome> {
  needDesktop(AUTOCAD_DESKTOP);
  return invoke<AutocadOutcome>("autocad_draw", { items });
}

/** Draw section files as an unsigned DRAFT ("BORRADOR - SIN APROBAR"): no name, CIP or approval. */
export async function autocadDrawDraft(sections: string[]): Promise<AutocadOutcome> {
  needDesktop(AUTOCAD_DESKTOP);
  return invoke<AutocadOutcome>("autocad_draw_draft", { sections });
}

export async function listApprovals(): Promise<ApprovalRecord[]> {
  if (demoMode()) return [];
  return invoke<ApprovalRecord[]>("list_approvals");
}

// ---- "Desde ETABS": the backend runs the PlacaIA command line against the model open in ETABS ----

const NEEDS_DESKTOP = "Leer ETABS está disponible en la app de escritorio, con ETABS abierto en este equipo.";
const APPROVE_DESKTOP = "La aprobación se registra en la app de escritorio.";
const AUTOCAD_DESKTOP = "Dibujar en AutoCAD está disponible en la app de escritorio, con AutoCAD abierto en este equipo.";
function needDesktop(message: string = NEEDS_DESKTOP): void { if (!desktop) throw new Error(message); }

/** Where the `placaia` command line is looked for (env PLACAIA_CLI, saved setting, or PATH). */
export async function etabsCliInfo(): Promise<CliInfo> {
  needDesktop();
  return invoke<CliInfo>("etabs_cli_info");
}

/** Save the path of the command line; blank clears it. */
export async function etabsCliSet(path: string | null): Promise<CliInfo> {
  needDesktop();
  return invoke<CliInfo>("etabs_cli_set", { path });
}

/** Model open in ETABS: file, analysed?, piers, stories and combinations. */
export async function etabsStatus(): Promise<EtabsStatus> {
  needDesktop();
  return invoke<EtabsStatus>("etabs_status");
}

/** R and the δu factor last used with this model file (null if never designed). */
export async function etabsLastUsed(model: string): Promise<LastUsed | null> {
  needDesktop();
  return invoke<LastUsed | null>("etabs_last_used_get", { model });
}

/** Remember R and the δu factor of a design for next time. */
export async function etabsSaveLastUsed(model: string, used: LastUsed): Promise<void> {
  needDesktop();
  return invoke<void>("etabs_last_used_set", { model, used });
}

/** hm and elastic top displacement of one wall for the seismic cases the engineer names. */
export async function etabsDisplacement(pier: string, cases: string[]): Promise<EtabsDisplacement> {
  needDesktop();
  return invoke<EtabsDisplacement>("etabs_displacement", { pier, cases });
}

/** Design one wall (or all of them) with the open model. Takes minutes; the UI shows it running. */
export async function etabsDesign(request: EtabsDesignRequest): Promise<EtabsDesign> {
  needDesktop();
  return invoke<EtabsDesign>("etabs_design", { request });
}

// ---- "Modo en vivo": `placaia watch` as a long-lived child; its lines arrive as "live-event" ----

/** Start (or restart with the form's current values) the live watcher. It only reads ETABS. */
export async function liveStart(request: LiveRequest): Promise<LaunchInfo> {
  needDesktop();
  return invoke<LaunchInfo>("live_start", { request });
}

export async function liveStop(): Promise<void> {
  needDesktop();
  await invoke("live_stop");
}

/** Subscribe to the watcher's events; resolves to the function that unsubscribes. */
export async function liveListen(onEvent: (event: LiveEvent) => void): Promise<() => void> {
  needDesktop();
  const { listen } = await import("@tauri-apps/api/event");
  return listen<LiveEvent>("live-event", (e) => {
    if (typeof e.payload?.event === "string") onEvent(stampEvent(e.payload));
  });
}

/** Alternatives to a designed wall, evaluated by the engine (minutes). Nothing is applied or approved. */
export async function etabsImprove(request: EtabsImproveRequest): Promise<EtabsImprovement> {
  needDesktop();
  return invoke<EtabsImprovement>("etabs_improve", { request });
}

// ---- "Zapatas": a separate footing program, shown in an iframe; the backend only checks, starts and stops it ----

const ZAPATAS_DESKTOP = "El programa de zapatas se maneja desde la app de escritorio.";
export interface ZapatasConfig { url: string; dir: string }

/** Saved address and project folder of the footing program (the defaults when nothing was saved). */
export async function zapatasConfig(): Promise<ZapatasConfig> {
  needDesktop(ZAPATAS_DESKTOP);
  return invoke<ZapatasConfig>("zapatas_config_get");
}

/** Save the address and the folder (blank clears either); the backend refuses non-local addresses. */
export async function zapatasSaveConfig(url: string, dir: string): Promise<ZapatasConfig> {
  needDesktop(ZAPATAS_DESKTOP);
  return invoke<ZapatasConfig>("zapatas_config_set", { url, dir });
}

/** True when something answers HTTP at the address. */
export async function zapatasStatus(url: string): Promise<boolean> {
  needDesktop(ZAPATAS_DESKTOP);
  return invoke<boolean>("zapatas_status", { url });
}

/** Start the program from the saved folder and wait (up to 30 s) until it answers. */
export async function zapatasStart(): Promise<void> {
  needDesktop(ZAPATAS_DESKTOP);
  return invoke<void>("zapatas_start");
}

/** Stop the program if PlacaIA started it. */
export async function zapatasStop(): Promise<void> {
  needDesktop(ZAPATAS_DESKTOP);
  return invoke<void>("zapatas_stop");
}

export async function zapatasOpenBrowser(url: string): Promise<void> {
  needDesktop(ZAPATAS_DESKTOP);
  return invoke<void>("zapatas_open_browser", { url });
}

/** Ask for the output folder. Returns the path, or null if the engineer cancelled. */
export async function pickFolder(title: string, defaultPath?: string | null): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const path = await open({ title, directory: true, multiple: false, ...(defaultPath ? { defaultPath } : {}) });
  return typeof path === "string" ? path : null;
}

const demoProposal = (d: PerSign, id: number) => Object.values(d.proposals).find((p) => p.revision.id === id);

/** Engine proposal: correct where loads stick out, lighten where there is margin, never touching
 * the `locked` zones. Stored as a revision with the analysis of its layout. */
export async function proposeRedesign(sign: Sign, options: RedesignOptions = { locked: [] }): Promise<Proposal> {
  if (demoMode()) {
    const { locked } = options;
    if (options.core_min_size || options.max_size) {
      throw new Error("En la demostración no están calculados los límites de diámetro; en la app de escritorio, sí.");
    }
    const cores = options.core_length_low ?? options.core_length_high ?? null;
    let key: "none" | Zone | "cores_150";
    if (cores !== null) {
      if (cores !== 150 || options.core_length_low !== options.core_length_high || locked.length) {
        throw new Error("En la demostración solo está calculado igualar ambos núcleos a 150 cm; en la app de escritorio, cualquier longitud.");
      }
      key = "cores_150";
    } else if (locked.length > 1) {
      throw new Error("En la demostración se puede fijar una zona a la vez; en la app de escritorio, varias.");
    } else {
      key = locked[0] ?? "none";
    }
    const p = (await loadDemo()).signs[sign].proposals[key];
    return { ...p, revision: { ...p.revision, applied: demoApplied?.sign === sign && demoApplied.id === p.revision.id } };
  }
  return invoke<Proposal>("propose_redesign", { sign, options });
}

/** Use the revision's layout; returns the project with it. */
export async function applyRevision(id: number, sign: Sign): Promise<Project> {
  if (demoMode()) {
    const d = await loadDemo();
    const p = demoProposal(d.signs[sign], id);
    if (!p) throw new Error(`No existe la revisión ${id}.`);
    keepDemoApplied({ sign, id });
    demoRestored = true; // already on screen in this session
    return { ...d.project, wall: { ...d.project.wall, section: p.revision.section_after }, revision: id };
  }
  return invoke<Project>("apply_revision", { id });
}

/** Layout accepted earlier for this wall and sign, re-applied when the wall is opened again. */
export async function restoreRevision(sign: Sign): Promise<{ project: Project; revision: Revision } | null> {
  if (demoMode()) {
    if (demoRestored || demoApplied?.sign !== sign) return null;
    const d = await loadDemo();
    const p = demoProposal(d.signs[sign], demoApplied.id);
    if (!p) return null;
    demoRestored = true;
    return {
      project: { ...d.project, wall: { ...d.project.wall, section: p.revision.section_after }, revision: p.revision.id },
      revision: { ...p.revision, applied: true },
    };
  }
  const r = await invoke<[Project, Revision] | null>("restore_revision", { sign });
  return r && { project: r[0], revision: r[1] };
}

/** Go back to the layout the revision started from. */
export async function revertRevision(id: number): Promise<Project> {
  if (demoMode()) {
    keepDemoApplied(null);
    return (await loadDemo()).project;
  }
  return invoke<Project>("revert_revision", { id });
}

// ---- "Modelo 3D": the command line assembles the building from a design output folder (no ETABS needed) ----

/** The whole designed building placed in 3D, read from the output folder of a design. */
export async function model3dLoad(dir: string): Promise<BuildingModel> {
  needDesktop();
  return invoke<BuildingModel>("model3d_load", { dir });
}

/** Write one IFC4 file for the whole building (Revit opens it). With `withContext` the ETABS columns, beams and slabs are included. */
export async function model3dExportIfc(dir: string, out: string, withContext = false): Promise<IfcExport> {
  needDesktop();
  return invoke<IfcExport>("model3d_export_ifc", { dir, out, withContext });
}

/** Text of an IFC for the viewer: `path` (default `<dir>/edificio_completo.ifc`) must be an .ifc of the design folder or one chosen with `model3dPickIfc`. */
export async function model3dReadIfc(dir: string, path?: string | null): Promise<IfcFile> {
  needDesktop();
  return invoke<IfcFile>("model3d_read_ifc", { dir, path: path ?? null });
}

/** Ask for an .ifc file (the backend opens the dialog, so it knows the choice). Null when cancelled. */
export async function model3dPickIfc(dir?: string | null): Promise<string | null> {
  needDesktop();
  return invoke<string | null>("model3d_pick_ifc", { dir: dir ?? null });
}

/** Write the interaction diagrams of a design folder; resolves to the path of the index page (`diagramas_interaccion.html`). */
export async function etabsDiagrams(dir: string): Promise<string> {
  needDesktop();
  return invoke<string>("etabs_diagrams", { dir });
}

/** Open a generated `.html` page with the system's default program. */
export async function openReportPage(path: string): Promise<void> {
  needDesktop();
  return invoke<void>("open_report_page", { path });
}

/** Open a file of the design folder (.html, .dxf, .ifc) with the system's default program, or show it in the file manager. */
export async function openDesignFile(dir: string, path: string, reveal = false): Promise<void> {
  needDesktop();
  return invoke<void>("open_design_file", { dir, path, reveal });
}

/** The last building design read back from its folder (the remembered one, else `fallback`); null when there is none. No ETABS needed. */
export async function savedDesignLoad(fallback: string | null): Promise<SavedDesign | null> {
  needDesktop();
  return invoke<SavedDesign | null>("saved_design_load", { fallback });
}

/** Unit prices of the budget card (the reference values until edited). */
export async function preciosGet(): Promise<Precios> {
  if (!desktop) return DEFAULT_PRECIOS;
  return invoke<Precios>("precios_get");
}

export async function preciosSet(precios: Precios): Promise<void> {
  if (!desktop) return;
  return invoke<void>("precios_set", { precios });
}

/** Read the geometry and the seismic response of the whole open ETABS model into the design folder (`modelo_etabs.json`).
 * Read-only on the model. `driftFactor`: inelastic factor of the drift check (the designs of the folder give it when omitted). */
export async function model3dLoadContext(dir: string, driftFactor?: number): Promise<ContextInfo> {
  needDesktop();
  return invoke<ContextInfo>("model3d_load_context", { dir, driftFactor });
}

/** Ask where to save a file. Returns the path, or null if the engineer cancelled. */
export async function pickSavePath(title: string, defaultPath: string, label: string, extensions: string[]): Promise<string | null> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  const path = await save({ title, defaultPath, filters: [{ name: label, extensions }] });
  return path ?? null;
}

/** Save a text file the user names (desktop: save dialog; browser: a download). Returns where. */
export async function saveText(title: string, defaultName: string, label: string, extension: string, contents: string): Promise<string | null> {
  if (desktop) { // also in the demo: the desktop window has no browser downloads
    const path = await pickSavePath(title, defaultName, label, [extension]);
    if (!path) return null;
    await invoke("save_text", { path, contents });
    return path;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([contents], { type: "text/markdown;charset=utf-8" }));
  a.download = defaultName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return defaultName;
}
