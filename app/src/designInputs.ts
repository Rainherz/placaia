/** The δu factor and the basements are the engineer's choices: this holds the pure rules that turn them into numbers. */

export type Regularity = "regular" | "irregular";

export const REGULARITY_LABEL: Record<Regularity, string> = { regular: "Regular", irregular: "Irregular" };

/** E.030 Art. 31: the design displacement is 0.75 R times the elastic one for a regular building, 0.85 R for an irregular one. */
const FACTOR_OF_R: Record<Regularity, number> = { regular: 0.75, irregular: 0.85 };

/** δu factor for the chosen regularity; null while it is not chosen or R is not a valid coefficient (R ≥ 1). */
export function driftFactorOf(r: number, regularity: Regularity | ""): number | null {
  if (regularity === "" || !(r >= 1)) return null;
  return FACTOR_OF_R[regularity] * r;
}

/** "δu = 4.50 × Δe": the factor shown next to the selector (at least 2 and at most 3 decimals). */
export function factorLabel(factor: number | null): string {
  if (factor === null) return "";
  return `δu = ${factor.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 })} × Δe`;
}

/** The regularity a factor stands for at this R, or null when it is neither 0.75 R nor 0.85 R. */
export function regularityOfFactor(r: number, factor: number): Regularity | null {
  for (const g of ["regular", "irregular"] as const) {
    const f = driftFactorOf(r, g);
    if (f !== null && Math.abs(f - factor) < 1e-6) return g;
  }
  return null;
}

/** Numbers of basements that make sense for a building of `stories` stories: at least one story stays above them. */
export function basementOptions(stories: number): number[] {
  return Array.from({ length: Math.max(1, stories) }, (_, i) => i);
}

export const isRegularity = (v: unknown): v is Regularity => v === "regular" || v === "irregular";
