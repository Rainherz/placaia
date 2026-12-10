import { describe, expect, it } from "vitest";
import { basementOptions, driftFactorOf, factorLabel, regularityOfFactor } from "./designInputs";

describe("δu factor from the regularity (E.030 Art. 31)", () => {
  it("is 0.75 R for a regular building and 0.85 R for an irregular one", () => {
    expect(driftFactorOf(6, "regular")).toBeCloseTo(4.5, 9);
    expect(driftFactorOf(6, "irregular")).toBeCloseTo(5.1, 9);
    expect(driftFactorOf(4.86, "regular")).toBeCloseTo(3.645, 9);
  });

  it("is unknown until the regularity is chosen and R is valid", () => {
    expect(driftFactorOf(6, "")).toBeNull();
    expect(driftFactorOf(0.5, "regular")).toBeNull();
    expect(driftFactorOf(NaN, "irregular")).toBeNull();
  });

  it("is shown next to the selector as δu = factor × Δe", () => {
    expect(factorLabel(4.5)).toBe("δu = 4.50 × Δe");
    expect(factorLabel(3.645)).toBe("δu = 3.645 × Δe");
    expect(factorLabel(null)).toBe("");
  });

  it("recognises which regularity a given factor corresponds to (when the chat agent supplies a factor)", () => {
    expect(regularityOfFactor(6, 4.5)).toBe("regular");
    expect(regularityOfFactor(6, 5.1)).toBe("irregular");
    expect(regularityOfFactor(6, 4.131)).toBeNull();
  });
});

describe("basements", () => {
  it("can be 0 up to one less than the number of stories", () => {
    expect(basementOptions(4)).toEqual([0, 1, 2, 3]);
    expect(basementOptions(1)).toEqual([0]);
    expect(basementOptions(0)).toEqual([0]);
  });
});
