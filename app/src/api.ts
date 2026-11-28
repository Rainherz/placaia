// Backend access. The desktop app calls the Rust commands. The bundled P1A example (also used in a
// plain browser) was produced by the same engine; see src-tauri/examples/demo_data.rs.
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Analysis, ApprovalRecord, ApprovalRequest, BiaxialReport, BoundaryParams, EndCheck, Project, ShearParams, Sign, SignRequest, WallShear } from "./types";

export const desktop = isTauri();

type PerSign = { analysis: Analysis; shear: WallShear; boundary: EndCheck[] };
type Demo = { project: Project; example: { shear: ShearParams; boundary: BoundaryParams }; biaxial: BiaxialReport; signs: Record<Sign, PerSign> };

let demo: Promise<Demo> | null = null;
let usingDemo = false;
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
  return project;
}

/** Example inputs (from the office template) when running the demo, otherwise null. */
export async function exampleInputs(): Promise<Demo["example"] | null> {
  return demoMode() ? (await loadDemo()).example : null;
}

export async function analyze(sign: Sign): Promise<Analysis> {
  if (demoMode()) return (await loadDemo()).signs[sign].analysis;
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
