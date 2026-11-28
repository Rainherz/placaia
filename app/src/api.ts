// Backend access. In the desktop app it calls the Rust commands; in a plain browser it serves
// the P1A demo, which was produced by the same engine (see src-tauri/examples/demo_data.rs).
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Analysis, Project, Sign } from "./types";

export const desktop = isTauri();

type Demo = { project: Project; analyses: Record<Sign, Analysis> };
let demo: Promise<Demo> | null = null;
const loadDemo = () =>
  (demo ??= fetch(`${import.meta.env.BASE_URL}demo/p1a.json`).then((r) => {
    if (!r.ok) throw new Error("No se encontraron los datos de demostración.");
    return r.json() as Promise<Demo>;
  }));

export async function pickFile(title: string, extensions: string[]): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const path = await open({ title, multiple: false, filters: [{ name: title, extensions }] });
  return typeof path === "string" ? path : null;
}

export async function openProject(cdbPath: string, etabsPath: string, pier?: string): Promise<Project> {
  return invoke<Project>("open_project", { cdbPath, etabsPath, pier: pier ?? null });
}

export async function openDemo(): Promise<Project> {
  return (await loadDemo()).project;
}

export async function analyze(sign: Sign): Promise<Analysis> {
  if (!desktop) return (await loadDemo()).analyses[sign];
  return invoke<Analysis>("analyze", { sign });
}
