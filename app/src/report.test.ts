import { describe, expect, it } from "vitest";
import { buildReport, figureText } from "./report";
import type { Analysis, ApprovalRecord, EndCheck, Project, Revision, WallShear } from "./types";

const project = {
  name: "P1A", pier: "P1a", piers: ["P1a"],
  forces: [
    { story: "N1", pier: "P1a", combo: "Comb4 Max", location: "Bottom", p: -390.7, v2: 0, v3: 0, t: 0, m2: 2.9, m3: 2849.6 },
    { story: "N2", pier: "P1a", combo: "Comb2 Min", location: "Top", p: -100, v2: 0, v3: 0, t: 0, m2: 1, m3: 500 },
  ],
  sources: { cdb: { name: "P1A.CDB", sha256: "a".repeat(64) }, etabs: { name: "fuerzas.xlsx", sha256: "b".repeat(64) } },
  wall: {
    material: { fc: 350, fy: 4200 }, polygon: [],
    section: {
      rects: [{ x: 0, y: 0, w: 25, h: 595 }],
      bars: [{ x: 5, y: 5, area: 2.84, designation: "#6" }, { x: 5, y: 10, area: 2.84, designation: "#6" }, { x: 5, y: 300, area: 1.29, designation: "#4" }],
    },
  },
} as unknown as Project;

const analysis = {
  sign: "as_exported",
  summary: { passes: false, combinations: 90, failures: 2, max_demand_capacity: 1.59, steel_area: 351.9, rho: 0.0144 },
  checks: [
    { story: "N1", combo: "Comb4 Max", location: "Bottom", pu: 390.7, m3: 2849.6, m2: 2.9, dc_strong: 1.59, dc_weak: 0.1, passes: false },
    { story: "N2", combo: "Comb2 Min", location: "Top", pu: 100, m3: 500, m2: 1, dc_strong: 0.3, dc_weak: 0.1, passes: true },
  ],
} as unknown as Analysis;

const ties = [{ zone: "low_end", tie: '3/8"', s: 17.5, hx_ok: true, legs_fit: true, smallest_bar: '3/4"', pieces: [{ x: 0, y: 0, w: 30, h: 120, b: 30, l: 120, hx: 27.5, hx_ok: true, s: 17.5, legs_b: 2, legs_l: 5, rows_b: 3, rows_l: 12 }] }];

describe("calculation report, in the office format", () => {
  const md = buildReport({ project, sign: "as_exported", analysis: { ...analysis, ties } as unknown as Analysis, date: "2026-11-28" });

  it("follows the office outline: generalities, criteria, design results", () => {
    const heads = md.split("\n").filter((l) => /^#{1,3} /.test(l));
    const order = [
      "# MEMORIA DE CÁLCULO ESTRUCTURAL",
      "## 1 GENERALIDADES DEL PROYECTO", "### 1.1 DESCRIPCIÓN DE LA ESTRUCTURA", "### 1.2 ALCANCE DEL SERVICIO", "### 1.3 NORMATIVA Y REFERENCIAS TÉCNICAS",
      "## 2 CRITERIOS DE ANÁLISIS Y MODELAMIENTO ESTRUCTURAL", "### 2.1 PROPIEDADES DE LOS MATERIALES", "### 2.2 CARGAS APLICADAS", "### 2.3 COMBINACIONES DE CARGA", "### 2.4 MODELAMIENTO ESTRUCTURAL",
      "## 3 RESULTADOS DE DISEÑO", "### 3.1 DISEÑO POR FLEXOCOMPRESIÓN", "### 3.2 DISEÑO POR CORTE CON CONSIDERACIONES SÍSMICAS", "### 3.3 ELEMENTOS DE BORDE Y CONFINAMIENTO", "### 3.4 DISTRIBUCIÓN FINAL DEL REFUERZO", "### 3.5 CAMBIOS DE ARMADO",
      "## 4 CONCLUSIONES",
    ];
    let at = -1;
    for (const h of order) {
      const i = heads.indexOf(h);
      expect(i, h).toBeGreaterThan(at);
      at = i;
    }
  });

  it("states the codes and articles it applies, as in the E.060", () => {
    expect(md).toContain("Norma E.060 – Concreto Armado");
    expect(md).toContain("Norma E.030 – Diseño Sismorresistente");
    expect(md).toContain("U = 1,4 CM + 1,7 CV");
    expect(md).toContain("U = 1,25 (CM + CV) ± CS");
    expect(md).toContain("U = 0,9 CM ± CS");
    expect(md).toContain("Ec = 280 624 kg/cm²"); // 15 000 √350
    expect(md).toContain("Comb2 Min, Comb4 Max"); // the model's combinations
    expect(md).toMatch(/cimentación[^\n]*no forma parte/i);
  });

  it("places numbered figures where the office puts them", () => {
    const figs = [...md.matchAll(/\[\[figura:([a-z0-9-]+)\|([^\]]+)\]\]/g)].map((m) => [m[1], m[2]]);
    expect(figs).toEqual([
      ["detalle", "Características geométricas de Placa P1a"],
      ["diagrama-0", "Diagrama de interacción a 0º de Placa P1a"],
      ["diagrama-90", "Diagrama de interacción a 90º de Placa P1a"],
      ["detalle", "Distribución final por flexocompresión y por corte de Placa P1a"],
    ]);
    expect(figureText(md)).toContain("*Figura 2 Diagrama de interacción a 0º de Placa P1a*");
  });

  it("gives the verdict, the most demanding combinations and the ties", () => {
    expect(md).toContain("**NO CUMPLE**");
    expect(md).toMatch(/\| N1 \| Comb4 Max \| Base \| 390\.7 \| 2,849\.6 \| 2\.9 \| 1\.59 \|/);
    expect(md.indexOf("| Comb4 Max |")).toBeLessThan(md.indexOf("| Comb2 Min |"));
    expect(md).toContain('□Ø3/8": 1@.05, r@.175');
    expect(md).toContain("SHA-256 aaaaaaaaaaaaaaaa");
    expect(md).toContain("M3 positivo de ETABS comprime el extremo derecho");
  });

  it("says plainly what was not checked and that the signature is pending", () => {
    expect(md).toMatch(/3\.2 DISEÑO POR CORTE[\s\S]*No verificado/);
    expect(md).toContain("Pendiente de firma del ingeniero responsable");
  });

  it("includes shear, boundary elements, layout changes, notes and the approval when given", () => {
    const boundary: EndCheck[] = [{ end: "low", c_max: 206.7, governing: "N1 Comb3 Min base", c_limit: 173.9, needs_by_displacement: true, stress_max: 173.7, needs_by_stress: true, length: 147.2, rho_end: 0.0276, rho_ok: true, detail: "special" }];
    const shear = {
      governing: { story: "N1", pier: "P1a", combo: "Comb4 Max", location: "Bottom", p: 0, v2: 0, v3: 0, t: 0, m2: 0, m3: 0 },
      mn: 5000, lm: 595, thickness: 30,
      result: { amplification: 1.85, vu: 210.4, alpha_c: 0.53, vc: 95.2, vs: 160.1, rho_h: 0.0032, spacing_required: 19.7, spacing_max: 40, spacing: 15, within_max_strength: true },
    } as unknown as WallShear;
    const revision = {
      id: 5, created_at: "2026-11-28 10:00", applied: true,
      before: { steel_area: 351.9, max_demand_capacity: 1.59, failures: 2, passes: false },
      after: { steel_area: 291.4, max_demand_capacity: 0.94, failures: 0, passes: true, zones: [] },
      steps: { locked: [], steps: [{ action: "upsize", zone: "low_end", changes: [{ from: '3/4"', to: '1"', count: 37 }], reason: "r", steel_area: 1, max_demand_capacity: 1, failures: 0 }] },
    } as unknown as Revision;
    const approval = { id: 1, engineer: "Ing. Pérez", cip: "12345", created_at: "2026-11-28 11:00", notes: "ok" } as unknown as ApprovalRecord;
    const full = buildReport({ project, sign: "as_exported", analysis, date: "2026-11-28", boundary, shear, revisions: [revision], approval, notes: "Gobierna el extremo izquierdo." });
    expect(full).toContain("Mn/Mua = 1.85");
    expect(full).toContain("Vu = 210.4 t");
    expect(full).toContain("15 cm (requerido 19.7 cm, máximo 40.0 cm)");
    expect(full).toContain("Necesita elemento de borde");
    expect(full).toContain("147.2 cm");
    expect(full).toContain("Revisión 5");
    expect(full).toContain("351.9 → 291.4 cm²");
    expect(full).toContain('37 Ø3/4" → Ø1"');
    expect(full).toMatch(/Observaciones del asistente[\s\S]*las cifras[\s\S]*Gobierna el extremo izquierdo/);
    expect(full).toContain("Ing. Pérez");
    expect(full).toContain("CIP 12345");
    expect(full).not.toContain("Pendiente de firma");
  });
});
