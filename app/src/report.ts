import { tieLabel } from "./components/ArmadoDrawing";
import type { Analysis, ApprovalRecord, EndCheck, Project, Revision, Sign, WallShear } from "./types";

/** What the calculation report is made of. Every number comes from the engine; `notes` is the
 * assistant's own text and is labelled as such. */
export interface ReportInput {
  project: Project;
  sign: Sign;
  analysis: Analysis;
  date: string;
  boundary?: EndCheck[] | null;
  shear?: WallShear | null;
  /** Engine revisions applied to the layout, oldest first. */
  revisions?: Revision[];
  approval?: ApprovalRecord | null;
  notes?: string | null;
}

const INCH: Record<string, string> = { "#3": '3/8"', "#4": '1/2"', "#5": '5/8"', "#6": '3/4"', "#8": '1"', "#11": '1 3/8"' };
const inch = (d: string) => INCH[d] ?? d;
const ZONE: Record<string, string> = { low_end: "extremo izquierdo", web: "alma", high_end: "extremo derecho" };
const n1 = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const n2 = (v: number) => (v >= 999 ? "> 99" : v.toFixed(2));
const where = (l: string) => (l === "Bottom" ? "Base" : l === "Top" ? "Tope" : l);

/** Calculation report of one wall (Markdown), per E.060. */
export function buildReport(r: ReportInput): string {
  const { project: p, analysis: a } = r;
  const sec = p.wall.section;
  const ys = sec.rects.flatMap((x) => [x.y, x.y + x.h]);
  const length = Math.max(...ys) - Math.min(...ys);
  const thickness = Math.min(...sec.rects.map((x) => x.w));
  const bySize = new Map<string, number>();
  for (const b of sec.bars) bySize.set(inch(b.designation), (bySize.get(inch(b.designation)) ?? 0) + 1);
  const bars = [...bySize].map(([d, k]) => `${k} Ø${d}`).join(" + ");
  const s = a.summary;
  const out: string[] = [];

  out.push(`# Memoria de cálculo · Placa ${p.pier ?? p.name}`, "");
  out.push(`Norma E.060 Concreto Armado · ${r.date} · generada por PlacaIA`, "");

  out.push("## 1. Datos", "");
  out.push(`- Sección: ${p.sources.cdb.name} (SHA-256 ${p.sources.cdb.sha256.slice(0, 16)}…)`);
  out.push(`- Fuerzas: ${p.sources.etabs.name} (SHA-256 ${p.sources.etabs.sha256.slice(0, 16)}…)`);
  out.push(`- Materiales: f'c = ${p.wall.material.fc} kg/cm² · fy = ${p.wall.material.fy} kg/cm²`);
  out.push(`- Geometría: longitud ${n1(length)} cm · espesor ${n1(thickness)} cm`);
  out.push(`- Refuerzo longitudinal: ${bars} · As = ${n1(s.steel_area)} cm² · ρ = ${(s.rho * 100).toFixed(2)} %`);
  if (p.revision != null) out.push(`- Armado: revisión ${p.revision} del motor, aceptada por el ingeniero (ver sección 5)`);
  out.push(`- Convención de signo: M3 positivo de ETABS comprime el extremo ${r.sign === "as_exported" ? "derecho" : "izquierdo"} (elegida por el ingeniero)`, "");

  out.push("## 2. Flexocompresión", "");
  out.push("Diagrama de interacción por compatibilidad de deformaciones (εcu = 0.003, bloque de Whitney) con φ según E.060 9.3.2, en ambas direcciones.", "");
  out.push(`- Combinaciones verificadas: ${s.combinations}`);
  out.push(`- Fuera del diagrama: ${s.failures}`);
  out.push(`- D/C máximo: ${n2(s.max_demand_capacity)}`);
  out.push(`- Resultado: **${s.passes ? "CUMPLE" : "NO CUMPLE"}**`, "");
  const top = [...a.checks].sort((x, y) => Math.max(y.dc_strong, y.dc_weak) - Math.max(x.dc_strong, x.dc_weak)).slice(0, 10);
  out.push("Combinaciones más exigidas:", "");
  out.push("| Piso | Combinación | Ubic. | Pu (t) | M3 (t·m) | M2 (t·m) | D/C |", "|---|---|---|---:|---:|---:|---:|");
  for (const c of top) {
    out.push(`| ${c.story} | ${c.combo} | ${where(c.location)} | ${n1(c.pu)} | ${n1(c.m3)} | ${n1(c.m2)} | ${n2(Math.max(c.dc_strong, c.dc_weak))} |`);
  }
  out.push("");

  out.push("## 3. Elementos de borde (E.060 21.9.7)", "");
  if (r.boundary?.length) {
    for (const e of r.boundary) {
      const needs = e.needs_by_displacement || e.needs_by_stress;
      out.push(`**Extremo ${e.end === "low" ? "izquierdo" : "derecho"}: ${needs ? "Necesita elemento de borde" : "No necesita elemento de borde"}**`, "");
      out.push(`- c máx = ${n1(e.c_max)} cm · c lím = ${n1(e.c_limit)} cm${e.needs_by_displacement ? " → por desplazamiento" : ""}`);
      out.push(`- σ máx = ${n1(e.stress_max)} kg/cm²${e.needs_by_stress ? " → por esfuerzo (> 0.2 f'c)" : ""}`);
      if (needs) out.push(`- Longitud del borde: ${n1(e.length)} cm`);
      out.push(`- ρ en 0.15·lm: ${(e.rho_end * 100).toFixed(2)} % ${e.rho_ok ? "≥ mínimo" : "< mínimo"}`);
      if (e.governing) out.push(`- Gobierna: ${e.governing}`);
      out.push("");
    }
  } else {
    out.push("No verificado en esta memoria: ingresa hm y δu del modelo en la pestaña Elementos de borde.", "");
  }

  if (a.ties?.length) {
    out.push("Refuerzo transversal de los núcleos (E.060 21.9.7.6 / 21.6.4):", "");
    for (const t of a.ties) {
      const end = t.zone === "low_end" ? "low" : "high";
      const detail = r.boundary?.find((e) => e.end === end)?.detail ?? "special";
      const label = tieLabel(t, detail);
      const legs = t.pieces.map((p) => `${p.legs_l} ramas en ${n1(p.l)} cm`).join(" + ");
      out.push(`- Extremo ${end === "low" ? "izquierdo" : "derecho"}: ${label ?? "solo el refuerzo horizontal del alma"}${detail === "special" ? ` (${legs}; hx ${t.hx_ok ? "≤" : ">"} máximo)` : ""}`);
    }
    out.push("");
  }

  out.push("## 4. Corte (E.060 21.9)", "");
  if (r.shear) {
    const v = r.shear.result;
    out.push(`- Gobierna: ${r.shear.governing.story} ${r.shear.governing.combo} ${where(r.shear.governing.location)}`);
    out.push(`- Amplificación Mn/Mua = ${v.amplification.toFixed(2)} · Vu = ${n1(v.vu)} t`);
    out.push(`- Vc = ${n1(v.vc)} t · Vs = ${n1(v.vs)} t · ρh = ${v.rho_h.toFixed(4)}`);
    out.push(`- Espaciamiento: ${v.spacing} cm (requerido ${n1(v.spacing_required)} cm, máximo ${n1(v.spacing_max)} cm)`);
    out.push(`- Resistencia máxima al corte: ${v.within_max_strength ? "dentro del límite" : "**excedida**"}`, "");
  } else {
    out.push("No verificado en esta memoria: ingresa hm, R y el refuerzo horizontal en la pestaña Corte.", "");
  }

  out.push("## 5. Cambios de armado", "");
  const revs = r.revisions ?? [];
  if (revs.length) {
    for (const v of revs) {
      out.push(`**Revisión ${v.id}** (${v.created_at}): As ${n1(v.before.steel_area)} → ${n1(v.after.steel_area)} cm² · D/C ${n2(v.before.max_demand_capacity)} → ${n2(v.after.max_demand_capacity)} · fuera ${v.before.failures} → ${v.after.failures}`, "");
      for (const st of v.steps.steps) {
        const arrow = st.action === "upsize" ? "sube" : st.action === "downsize" ? "baja" : "cambia la longitud";
        out.push(`- ${ZONE[st.zone] ?? st.zone} (${arrow}): ${st.changes.map((c) => `${c.count} Ø${inch(c.from)} → Ø${inch(c.to)}`).join(", ")}`);
      }
      out.push("");
    }
  } else {
    out.push("Armado tal como viene en el archivo de sección; el motor no lo modificó.", "");
  }

  if (r.notes?.trim()) {
    out.push("## 6. Observaciones del asistente", "");
    out.push("_Texto redactado por el asistente de IA; las cifras de las secciones anteriores vienen del motor de cálculo._", "");
    out.push(r.notes.trim(), "");
  }

  out.push("## Aprobación", "");
  if (r.approval) {
    const ap = r.approval;
    out.push(`Aprobado por ${ap.engineer}${ap.cip ? ` · CIP ${ap.cip}` : ""} · ${ap.created_at} · registro ${ap.id}`);
    if (ap.notes) out.push("", `Notas: ${ap.notes}`);
  } else {
    out.push("Pendiente de firma del ingeniero responsable.");
  }
  out.push("");
  return out.join("\n");
}
