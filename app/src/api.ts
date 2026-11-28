// Backend access. The desktop app calls the Rust commands. The bundled P1A example (also used in a
// plain browser) was produced by the same engine; see src-tauri/examples/demo_data.rs.
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Analysis, ApprovalRecord, ApprovalRequest, BiaxialReport, BoundaryParams, CliInfo, EndCheck, EtabsDesign, EtabsDesignRequest, EtabsDisplacement, EtabsStatus, Project, ShearParams, Sign, SignRequest, WallShear, Revision } from "./types";

export const desktop = isTauri();

type PerSign = {
  analysis: Analysis; shear: WallShear; boundary: EndCheck[];
  redesign: { revision: Revision; analysis_after: Analysis };
};
type Demo = { project: Project; example: { shear: ShearParams; boundary: BoundaryParams }; biaxial: BiaxialReport; signs: Record<Sign, PerSign> };

let demo: Promise<Demo> | null = null;
let usingDemo = false;
let demoApplied: Sign | null = null; // demo: sign whose engine revision is applied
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
  demoApplied = null;
  return project;
}

/** Example inputs (from the office template) when running the demo, otherwise null. */
export async function exampleInputs(): Promise<Demo["example"] | null> {
  return demoMode() ? (await loadDemo()).example : null;
}

export async function analyze(sign: Sign): Promise<Analysis> {
  if (demoMode()) {
    const d = (await loadDemo()).signs[sign];
    return demoApplied === sign ? d.redesign.analysis_after : d.analysis;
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
export async function exportDxf(name: string): Promise<string | null> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  const path = await save({ title: "Guardar plano DXF", defaultPath: `${name}.dxf`, filters: [{ name: "DXF", extensions: ["dxf"] }] });
  if (!path) return null;
  await invoke("export_dxf", { path });
  return path;
}

/** Record the engineer's approval; the backend re-verifies before saving. Desktop only. */
export async function approve(sign: Sign, request: ApprovalRequest): Promise<ApprovalRecord> {
  if (demoMode()) throw new Error("La aprobación se registra en la app de escritorio.");
  return invoke<ApprovalRecord>("approve", { sign, request });
}

export async function listApprovals(): Promise<ApprovalRecord[]> {
  if (demoMode()) return [];
  return invoke<ApprovalRecord[]>("list_approvals");
}

// ---- "Desde ETABS": the backend runs the PlacaIA command line against the model open in ETABS ----

const NEEDS_DESKTOP = "Leer ETABS está disponible en la app de escritorio, con ETABS abierto en este equipo.";
const needDesktop = () => { if (!desktop) throw new Error(NEEDS_DESKTOP); };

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

/** Ask for the output folder. Returns the path, or null if the engineer cancelled. */
export async function pickFolder(title: string): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const path = await open({ title, directory: true, multiple: false });
  return typeof path === "string" ? path : null;
}

/** Engine proposal: correct where loads stick out, lighten where there is margin (stored as a revision). */
export async function proposeRedesign(sign: Sign): Promise<Revision> {
  if (demoMode()) return { ...(await loadDemo()).signs[sign].redesign.revision, applied: demoApplied === sign };
  return invoke<Revision>("propose_redesign", { sign });
}

/** Use the revision's layout; returns the project with it. */
export async function applyRevision(id: number, sign: Sign): Promise<Project> {
  if (demoMode()) {
    const d = await loadDemo();
    demoApplied = sign;
    const rev = d.signs[sign].redesign.revision;
    return { ...d.project, wall: { ...d.project.wall, section: rev.section_after }, revision: id };
  }
  return invoke<Project>("apply_revision", { id });
}

/** Go back to the layout the revision started from. */
export async function revertRevision(id: number): Promise<Project> {
  if (demoMode()) {
    demoApplied = null;
    return (await loadDemo()).project;
  }
  return invoke<Project>("revert_revision", { id });
}
