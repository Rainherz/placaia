import { describe, expect, it } from "vitest";
import { budgetOf, DEFAULT_PRECIOS, quantitiesOf, soles } from "./budget";
import type { EtabsDesign, EtabsGroup, EtabsPier } from "./types";

const group = (kg: number, m3: number | null | undefined, found = true): EtabsGroup =>
  ({ stories: ["N1"], found, steel: { total_kg: kg, concrete_m3: m3 } }) as unknown as EtabsGroup;
const pier = (name: string, groups: EtabsGroup[]): EtabsPier => ({ pier: name, groups, steel_total_kg: 0 }) as unknown as EtabsPier;
const design = (piers: EtabsPier[], total = 0): EtabsDesign => ({ out_dir: "x", piers, skipped: {}, takeoff: null, steel_total_kg: total, complete: true });

describe("budget quantities", () => {
  it("sums steel and concrete over every designed group, skipping groups without a layout", () => {
    const q = quantitiesOf(design([pier("A", [group(1000, 1.5), group(500, 2.5)]), pier("B", [group(250, 1), group(999, 9, false)])]));
    expect(q).toEqual({ steelKg: 1750, concreteM3: 5 });
  });

  it("has no concrete when no group reported it, and falls back to the design steel total", () => {
    expect(quantitiesOf(design([pier("A", [group(0, undefined, false)])], 800))).toEqual({ steelKg: 800, concreteM3: null });
  });
});

describe("budget math", () => {
  const q = { steelKg: 10000, concreteM3: 50 };

  it("prices steel and concrete with the reference prices; pumping is off by default", () => {
    const b = budgetOf(q, DEFAULT_PRECIOS);
    expect(b.steel).toBeCloseTo(41000, 6); // 10 000 kg x 4.10
    expect(b.concrete).toBeCloseTo(14750, 6); // 50 m3 x 295
    expect(b.pump).toBe(0);
    expect(b.total).toBeCloseTo(55750, 6);
  });

  it("adds pumping per m3 only when it is on", () => {
    const b = budgetOf(q, { ...DEFAULT_PRECIOS, bombeo_on: true });
    expect(b.pump).toBeCloseTo(1900, 6);
    expect(b.total).toBeCloseTo(57650, 6);
  });

  it("leaves concrete and pumping out when the volume is unknown, and treats bad prices as 0", () => {
    const b = budgetOf({ steelKg: 100, concreteM3: null }, { acero: 5, concreto: 295, bombeo: 38, bombeo_on: true });
    expect(b).toEqual({ steel: 500, concrete: null, pump: 0, total: 500 });
    expect(budgetOf(q, { ...DEFAULT_PRECIOS, acero: NaN }).steel).toBe(0);
    expect(budgetOf(q, { ...DEFAULT_PRECIOS, acero: -3 }).steel).toBe(0);
  });

  it("formats soles with thousands separators", () => {
    expect(soles(55750)).toMatch(/^S\/\s55[\s ,.]750$/);
    expect(soles(12.5)).toMatch(/^S\/\s12[.,]50$/);
  });
});
