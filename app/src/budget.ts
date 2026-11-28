import type { EtabsDesign, Precios } from "./types";

/** Reference unit prices (S/), Peru 2026. Editable on the home screen; only used to multiply the engine's quantities. */
export const DEFAULT_PRECIOS: Precios = { acero: 4.1, concreto: 295, bombeo: 38, bombeo_on: false };

export const PRECIO_FUENTES = {
  acero: "Referencia: varilla corrugada Aceros Arequipa de 9 m en ferreterías, mayo 2026, con IGV, solo material.",
  concreto: "Referencia: concreteras.pe 2026, Lima, concreto f'c 280 puesto en obra sin bomba, con IGV.",
  bombeo: "Servicio de bombeo por m³ colocado (opcional).",
} as const;

export interface Quantities {
  steelKg: number;
  /** null when no group reported its concrete volume. */
  concreteM3: number | null;
}

/** Steel and concrete of the design: the sum over every designed group. Steel falls back to the wall totals. */
export function quantitiesOf(d: EtabsDesign): Quantities {
  let steel = 0;
  let concrete = 0;
  let anyConcrete = false;
  for (const p of d.piers) {
    for (const g of p.groups) {
      if (!g.found || !g.steel) continue;
      steel += g.steel.total_kg;
      if (typeof g.steel.concrete_m3 === "number" && Number.isFinite(g.steel.concrete_m3)) {
        concrete += g.steel.concrete_m3;
        anyConcrete = true;
      }
    }
  }
  return { steelKg: steel > 0 ? steel : d.steel_total_kg, concreteM3: anyConcrete ? concrete : null };
}

export interface Budget {
  steel: number;
  concrete: number | null;
  pump: number;
  total: number;
}

const money = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);

/** Subtotals and total in S/. Without a concrete volume the concrete and pumping lines are left out (null / 0). */
export function budgetOf(q: Quantities, p: Precios): Budget {
  const steel = q.steelKg * money(p.acero);
  const concrete = q.concreteM3 === null ? null : q.concreteM3 * money(p.concreto);
  const pump = p.bombeo_on && q.concreteM3 !== null ? q.concreteM3 * money(p.bombeo) : 0;
  return { steel, concrete, pump, total: steel + (concrete ?? 0) + pump };
}

/** "S/ 12,345" with thousands separators (no cents above S/ 1000). */
export function soles(v: number): string {
  const digits = Math.abs(v) >= 1000 ? 0 : 2;
  return `S/ ${v.toLocaleString("es-PE", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
