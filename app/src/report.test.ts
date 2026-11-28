import { describe, expect, it } from "vitest";
import { buildReport } from "./report";
import type { Analysis, ApprovalRecord, EndCheck, Project, Revision } from "./types";

const project = {
  name: "P1A", pier: "P1a", piers: ["P1a"], forces: [],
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

describe("calculation report", () => {
  it("states the data, the verdict and the most demanding combinations, from the engine", () => {
    const md = buildReport({ project, sign: "as_exported", analysis, date: "2026-11-28" });
    expect(md).toMatch(/^# Memoria de cálculo · Placa P1a/);
    expect(md).toContain("f'c = 350 kg/cm²");
    expect(md).toContain('2 Ø3/4"');
    expect(md).toContain('1 Ø1/2"');
    expect(md).toContain("M3 positivo de ETABS comprime el extremo derecho");
    expect(md).toContain("**NO CUMPLE**");
    expect(md).toMatch(/\| N1 \| Comb4 Max \| Base \| 390\.7 \| 2,849\.6 \| 2\.9 \| 1\.59 \|/);
    expect(md.indexOf("Comb4 Max")).toBeLessThan(md.indexOf("Comb2 Min")); // most demanding first
    expect(md).toContain("SHA-256 aaaaaaaaaaaaaaaa");
  });

  it("says plainly what was not checked and that the signature is pending", () => {
    const md = buildReport({ project, sign: "inverted", analysis, date: "2026-11-28" });
    expect(md).toMatch(/Elementos de borde[\s\S]*No verificado/);
    expect(md).toContain("Pendiente de firma del ingeniero responsable");
  });

  it("includes boundary elements, the layout changes, the assistant's notes and the approval", () => {
    const boundary: EndCheck[] = [{ end: "low", c_max: 206.7, governing: "N1 Comb3 Min base", c_limit: 173.9, needs_by_displacement: true, stress_max: 173.7, needs_by_stress: true, length: 147.2, rho_end: 0.0276, rho_ok: true }];
    const revision = {
      id: 5, created_at: "2026-11-28 10:00", applied: true,
      before: { steel_area: 351.9, max_demand_capacity: 1.59, failures: 2, passes: false },
      after: { steel_area: 291.4, max_demand_capacity: 0.94, failures: 0, passes: true, zones: [] },
      steps: { locked: [], steps: [{ action: "upsize", zone: "low_end", changes: [{ from: '3/4"', to: '1"', count: 37 }], reason: "r", steel_area: 1, max_demand_capacity: 1, failures: 0 }] },
    } as unknown as Revision;
    const approval = { id: 1, engineer: "Ing. Pérez", cip: "12345", created_at: "2026-11-28 11:00", notes: "ok" } as unknown as ApprovalRecord;
    const md = buildReport({ project, sign: "as_exported", analysis, date: "2026-11-28", boundary, revisions: [revision], approval, notes: "La placa queda gobernada por el extremo izquierdo." });
    expect(md).toContain("Necesita elemento de borde");
    expect(md).toContain("147.2 cm");
    expect(md).toContain("Revisión 5");
    expect(md).toContain("351.9 → 291.4 cm²");
    expect(md).toContain('37 Ø3/4" → Ø1"');
    expect(md).toMatch(/Observaciones del asistente[\s\S]*las cifras[\s\S]*gobernada por el extremo izquierdo/);
    expect(md).toContain("Ing. Pérez");
    expect(md).toContain("CIP 12345");
    expect(md).not.toContain("Pendiente de firma");
  });

  it("reports the shear design when it was verified", () => {
    const shear = {
      governing: { story: "N1", pier: "P1a", combo: "Comb4 Max", location: "Bottom", p: 0, v2: 0, v3: 0, t: 0, m2: 0, m3: 0 },
      mn: 5000, lm: 595, thickness: 30,
      result: { amplification: 1.85, vu: 210.4, alpha_c: 0.53, vc: 95.2, vs: 160.1, rho_h: 0.0032, spacing_required: 19.7, spacing_max: 40, spacing: 15, within_max_strength: true },
    } as unknown as import("./types").WallShear;
    const md = buildReport({ project, sign: "as_exported", analysis, date: "2026-11-28", shear });
    expect(md).not.toMatch(/Corte[^\n]*\n\nNo verificado/);
    expect(md).toContain("N1 Comb4 Max Base");
    expect(md).toContain("Mn/Mua = 1.85");
    expect(md).toContain("Vu = 210.4 t");
    expect(md).toContain("15 cm (requerido 19.7 cm, máximo 40.0 cm)");
  });

  it("lists the core ties in the office format", () => {
    const withTies = { ...analysis, ties: [{ zone: "low_end", tie: '1/2"', s: 10, hx_ok: true, legs_fit: true, smallest_bar: '3/4"', pieces: [{ x: 0, y: 0, w: 30, h: 120, b: 30, l: 120, hx: 10, hx_ok: true, s: 10, legs_b: 2, legs_l: 7, rows_b: 3, rows_l: 12 }] }] } as unknown as Analysis;
    const md = buildReport({ project, sign: "as_exported", analysis: withTies, date: "2026-11-28" });
    expect(md).toContain('Extremo izquierdo: □Ø1/2": 1@.05, r@.10 (7 ramas en 120.0 cm');
  });
});
