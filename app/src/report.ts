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
const thousands = (v: number) => Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
const where = (l: string) => (l === "Bottom" ? "Base" : l === "Top" ? "Tope" : l);
const figure = (key: string, caption: string) => `[[figura:${key}|${caption}]]`;

/** Matches a figure placeholder: key and caption. */
export const FIGURE = /\[\[figura:([a-z0-9-]+)\|([^\]]+)\]\]/g;

/** Figure placeholders as numbered captions, for the plain-text (.md) copy. */
export function figureText(md: string): string {
  let n = 0;
  return md.replace(FIGURE, (_, _k: string, c: string) => `*Figura ${++n} ${c}*`);
}

/** Calculation report of one wall (Markdown with figure placeholders), in the office's outline:
 * generalities, analysis criteria, design results, conclusions. */
export function buildReport(r: ReportInput): string {
  const { project: p, analysis: a } = r;
  const name = p.pier ?? p.name;
  const sec = p.wall.section;
  const ys = sec.rects.flatMap((x) => [x.y, x.y + x.h]);
  const length = Math.max(...ys) - Math.min(...ys);
  const thickness = Math.min(...sec.rects.map((x) => x.w));
  const bySize = new Map<string, number>();
  for (const b of sec.bars) bySize.set(inch(b.designation), (bySize.get(inch(b.designation)) ?? 0) + 1);
  const bars = [...bySize].map(([d, k]) => `${k} Ø${d}`).join(" + ");
  const stories = [...new Set(p.forces.map((f) => f.story))];
  const span = stories.length ? `${stories[0]} @ ${stories[stories.length - 1]}` : "";
  const combos = [...new Set(p.forces.map((f) => f.combo))].sort();
  const fc = p.wall.material.fc;
  const s = a.summary;
  const o: string[] = [];
  const para = (...t: string[]) => o.push(t.filter(Boolean).join(" "), "");

  o.push("# MEMORIA DE CÁLCULO ESTRUCTURAL", "", `**“DISEÑO DE PLACA ${name.toUpperCase()}”** · ${r.date}`, "");

  o.push("## 1 GENERALIDADES DEL PROYECTO", "");
  o.push("### 1.1 DESCRIPCIÓN DE LA ESTRUCTURA", "");
  para(`La presente memoria corresponde al diseño de la placa (muro estructural de concreto armado) ${name},`,
    `de ${n1(length)} cm de longitud y ${n1(thickness)} cm de espesor, parte del sistema resistente a fuerzas laterales.`,
    stories.length ? `Se diseña para los niveles ${stories.join(", ")}.` : "");
  o.push("### 1.2 ALCANCE DEL SERVICIO", "");
  para("Comprende el diseño de la placa por flexocompresión en ambas direcciones, por corte con consideraciones sísmicas,",
    "la verificación de elementos de borde y su confinamiento. El análisis sísmico global y la cimentación no forma parte",
    "de este documento: las fuerzas provienen del modelo estructural del proyectista.");
  o.push("### 1.3 NORMATIVA Y REFERENCIAS TÉCNICAS", "");
  o.push("- Norma E.020 – Cargas.", "- Norma E.030 – Diseño Sismorresistente.", "- Norma E.060 – Concreto Armado.", "");

  o.push("## 2 CRITERIOS DE ANÁLISIS Y MODELAMIENTO ESTRUCTURAL", "");
  o.push("### 2.1 PROPIEDADES DE LOS MATERIALES", "");
  o.push(`- Concreto: f'c = ${fc} kg/cm² · Ec = ${thousands(15000 * Math.sqrt(fc))} kg/cm² (15 000 √f'c, E.060 8.5.2) · ν = 0.20`);
  o.push(`- Acero Grado 60: fy = ${p.wall.material.fy} kg/cm² · Es = 2 000 000 kg/cm²`, "");
  o.push("### 2.2 CARGAS APLICADAS", "");
  para("Cargas muertas (CM), vivas (CV) y sismo (CS) asignadas en el modelo del proyectista (E.020, E.030). Fuerzas internas de:");
  o.push(`- Sección: ${p.sources.cdb.name} (SHA-256 ${p.sources.cdb.sha256.slice(0, 16)}…)`);
  o.push(`- Fuerzas: ${p.sources.etabs.name} (SHA-256 ${p.sources.etabs.sha256.slice(0, 16)}…)`, "");
  o.push("### 2.3 COMBINACIONES DE CARGA", "");
  para("Según E.060 9.2.1 y 9.2.3:");
  o.push("- U = 1,4 CM + 1,7 CV", "- U = 1,25 (CM + CV) ± CS", "- U = 0,9 CM ± CS", "");
  para(`Combinaciones del modelo (${s.combinations} casos verificados): ${combos.join(", ")}.`);
  o.push("### 2.4 MODELAMIENTO ESTRUCTURAL", "");
  para("Resistencia por compatibilidad de deformaciones (εcu = 0.003, bloque de Whitney) con el refuerzo colocado y φ según E.060 9.3.2.");
  o.push(`- Refuerzo longitudinal: ${bars} · As = ${n1(s.steel_area)} cm² · ρ = ${(s.rho * 100).toFixed(2)} %`);
  o.push(`- Convención de signo: M3 positivo de ETABS comprime el extremo ${r.sign === "as_exported" ? "derecho" : "izquierdo"} (confirmada por el ingeniero)`);
  if (p.revision != null) o.push(`- Armado: revisión ${p.revision} del motor, aceptada por el ingeniero (ver 3.5)`);
  o.push("", figure("detalle", `Características geométricas de Placa ${name}`), "");

  o.push("## 3 RESULTADOS DE DISEÑO", "");
  o.push("### 3.1 DISEÑO POR FLEXOCOMPRESIÓN", "");
  o.push(`**PLACA ${name.toUpperCase()}${span ? ` (${span})` : ""}**`, "");
  para(s.passes
    ? "Todos los puntos de demanda están dentro de las superficies de resistencia de diseño: se verifica la capacidad de la sección."
    : `${s.failures} de ${s.combinations} combinaciones quedan fuera del diagrama de diseño: la sección no tiene la capacidad requerida.`);
  o.push(`- D/C máximo: ${n2(s.max_demand_capacity)} · Resultado: **${s.passes ? "CUMPLE" : "NO CUMPLE"}**`, "");
  o.push(figure("diagrama-0", `Diagrama de interacción a 0º de Placa ${name}`), "");
  o.push(figure("diagrama-90", `Diagrama de interacción a 90º de Placa ${name}`), "");
  const top = [...a.checks].sort((x, y) => Math.max(y.dc_strong, y.dc_weak) - Math.max(x.dc_strong, x.dc_weak)).slice(0, 10);
  o.push("| Piso | Combinación | Ubic. | Pu (t) | M3 (t·m) | M2 (t·m) | D/C |", "|---|---|---|---:|---:|---:|---:|");
  for (const c of top) o.push(`| ${c.story} | ${c.combo} | ${where(c.location)} | ${n1(c.pu)} | ${n1(c.m3)} | ${n1(c.m2)} | ${n2(Math.max(c.dc_strong, c.dc_weak))} |`);
  o.push("");

  o.push("### 3.2 DISEÑO POR CORTE CON CONSIDERACIONES SÍSMICAS", "");
  para("φVn ≥ Vu con φ = 0,85 (E.060 9.3.2.3) y Vn = Vc + Vs; Vu ≥ Vua (Mn/Mua), con Mn/Mua ≤ R (E.060 21.9.5.3).");
  if (r.shear) {
    const v = r.shear.result;
    o.push(`- Gobierna: ${r.shear.governing.story} ${r.shear.governing.combo} ${where(r.shear.governing.location)}`);
    o.push(`- Amplificación Mn/Mua = ${v.amplification.toFixed(2)} · Vu = ${n1(v.vu)} t`);
    o.push(`- Vc = ${n1(v.vc)} t · Vs = ${n1(v.vs)} t · ρh = ${v.rho_h.toFixed(4)}`);
    o.push(`- Refuerzo horizontal: ${v.spacing} cm (requerido ${n1(v.spacing_required)} cm, máximo ${n1(v.spacing_max)} cm)`);
    o.push(`- Resistencia máxima al corte: ${v.within_max_strength ? "dentro del límite" : "**excedida**"}`, "");
  } else {
    o.push("No verificado en esta memoria: faltan hm, R y el refuerzo horizontal.", "");
  }

  o.push("### 3.3 ELEMENTOS DE BORDE Y CONFINAMIENTO", "");
  para("Necesidad según E.060 21.9.7; refuerzo transversal según 21.9.7.6: estribos y grapas (21.6.4.1(c)) a ≤ 350 mm",
    "(21.6.4.3), diámetro por (d) y espaciamiento ≤ 10 db, la menor dimensión del elemento y 250 mm (e).");
  if (r.boundary?.length) {
    for (const e of r.boundary) {
      const needs = e.needs_by_displacement || e.needs_by_stress;
      o.push(`**Extremo ${e.end === "low" ? "izquierdo" : "derecho"}: ${needs ? "Necesita elemento de borde" : "No necesita elemento de borde"}**`, "");
      o.push(`- c máx = ${n1(e.c_max)} cm · c lím = ${n1(e.c_limit)} cm${e.needs_by_displacement ? " → por desplazamiento" : ""}`);
      o.push(`- σ máx = ${n1(e.stress_max)} kg/cm²${e.needs_by_stress ? " → por esfuerzo (> 0.2 f'c)" : ""}`);
      if (needs) o.push(`- Longitud del borde: ${n1(e.length)} cm`);
      o.push(`- ρ en 0.15·lm: ${(e.rho_end * 100).toFixed(2)} % ${e.rho_ok ? "≥ mínimo" : "< mínimo"}`, "");
    }
  } else {
    o.push("Necesidad de elementos de borde no verificada (faltan hm y δu); se detalla el confinamiento de elemento de borde.", "");
  }
  for (const t of a.ties ?? []) {
    const end = t.zone === "low_end" ? "low" : "high";
    const detail = r.boundary?.find((e) => e.end === end)?.detail ?? "special";
    const legs = t.pieces.map((q) => `${q.legs_l} ramas en ${n1(q.l)} cm`).join(" + ");
    o.push(`- Confinamiento extremo ${end === "low" ? "izquierdo" : "derecho"}: ${tieLabel(t, detail) ?? "solo el refuerzo horizontal"}${detail === "special" ? ` (${legs})` : ""}`);
  }
  o.push("");

  o.push("### 3.4 DISTRIBUCIÓN FINAL DEL REFUERZO", "");
  o.push(figure("detalle", `Distribución final por flexocompresión y por corte de Placa ${name}`), "");

  o.push("### 3.5 CAMBIOS DE ARMADO", "");
  const revs = r.revisions ?? [];
  if (!revs.length) o.push("Armado tal como viene en el archivo de sección; el motor no lo modificó.", "");
  for (const v of revs) {
    o.push(`**Revisión ${v.id}** (${v.created_at}): As ${n1(v.before.steel_area)} → ${n1(v.after.steel_area)} cm² · D/C ${n2(v.before.max_demand_capacity)} → ${n2(v.after.max_demand_capacity)} · fuera ${v.before.failures} → ${v.after.failures}`, "");
    for (const st of v.steps.steps) {
      const what = st.action === "upsize" ? "sube" : st.action === "downsize" ? "baja" : "cambia la longitud";
      o.push(`- ${ZONE[st.zone] ?? st.zone} (${what}): ${st.changes.map((c) => `${c.count} Ø${inch(c.from)} → Ø${inch(c.to)}`).join(", ")}`);
    }
    o.push("");
  }
  if (r.notes?.trim()) {
    o.push("**Observaciones del asistente**", "", "_Texto redactado por el asistente de IA; las cifras de esta memoria vienen del motor de cálculo._", "", r.notes.trim(), "");
  }

  o.push("## 4 CONCLUSIONES", "");
  para(s.passes
    ? `La placa ${name} cumple por flexocompresión en las ${s.combinations} combinaciones verificadas (D/C máximo ${n2(s.max_demand_capacity)}).`
    : `La placa ${name} no cumple por flexocompresión (${s.failures} de ${s.combinations} combinaciones fuera del diagrama); debe modificarse el armado.`);
  if (r.approval) {
    const ap = r.approval;
    o.push(`Aprobado por ${ap.engineer}${ap.cip ? ` · CIP ${ap.cip}` : ""} · ${ap.created_at} · registro ${ap.id}`);
    if (ap.notes) o.push("", `Notas: ${ap.notes}`);
  } else {
    o.push("Pendiente de firma del ingeniero responsable.");
  }
  o.push("");
  return o.join("\n");
}
