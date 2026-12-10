import { describe, expect, it } from "vitest";
import { barLegend, colorOfBar, coreExtents, diameterOf, requiredLengths } from "./barStyle";
import type { Bar, CoreTies, EndCheck, Zone } from "./types";

const bar = (designation: string, x = 0, y = 0): Bar => ({ x, y, area: 1, designation });

describe("bar diameters", () => {
  it("reads inches and mixed fractions", () => {
    expect(diameterOf('3/8"')).toBeCloseTo(0.375, 9);
    expect(diameterOf('1"')).toBe(1);
    expect(diameterOf('1 3/8"')).toBeCloseTo(1.375, 9);
    expect(diameterOf("Ø12")).toBe(Infinity); // unknown: last
  });
});

describe("one colour per diameter", () => {
  const sizes = ['3/8"', '1/2"', '5/8"', '3/4"', '1"', '1 3/8"'];

  it("gives every commercial diameter its own colour, always the same one", () => {
    const colors = sizes.map(colorOfBar);
    expect(new Set(colors).size).toBe(sizes.length);
    expect(sizes.map(colorOfBar)).toEqual(colors);
    expect(colors.every((c) => /^#[0-9a-f]{6}$/i.test(c))).toBe(true);
  });

  it("falls back to a neutral grey for a designation it does not know", () => {
    expect(colorOfBar("Ø12")).toBe("#9ca3af");
  });

  it("lists the diameters present, thinnest first, with their count and colour", () => {
    const legend = barLegend([bar('1"'), bar('1/2"'), bar('1"'), bar('5/8"'), bar('1"')]);
    expect(legend.map((l) => [l.designation, l.count])).toEqual([['1/2"', 1], ['5/8"', 1], ['1"', 3]]);
    expect(legend[2].color).toBe(colorOfBar('1"'));
  });
});

describe("core extents", () => {
  const zones: Zone[] = ["low_end", "low_end", "web", "high_end"];
  const bars = [bar('1"', 6, 6), bar('1"', 6, 40), bar('1/2"', 6, 150), bar('1"', 6, 290)];
  const core = (zone: Zone, ...pieces: [number, number][]): CoreTies => ({
    zone, smallest_bar: '1"', tie: '3/8"', s: 10, hx_ok: true, legs_fit: true,
    pieces: pieces.map(([y, h]) => ({ x: 0, y, w: 30, h, b: 30, l: h, hx: 18, hx_ok: true, s: 10, legs_b: 2, legs_l: 2, rows_b: 1, rows_l: 1 })),
  });

  it("measures each core along the wall from the engine's stretches", () => {
    const e = coreExtents([core("low_end", [0, 45]), core("high_end", [255, 20], [275, 25])], zones, bars);
    expect(e).toEqual([
      { zone: "low_end", from: 0, to: 45, length: 45 },
      { zone: "high_end", from: 255, to: 300, length: 45 },
    ]);
  });

  it("falls back to the bars of the zone, with the cover on each side, when the engine gave no stretches", () => {
    const e = coreExtents(undefined, zones, bars);
    expect(e.map((x) => [x.zone, x.length])).toEqual([["low_end", 42], ["high_end", 8]]);
  });

  it("has no extent for an end without bars", () => {
    expect(coreExtents(undefined, ["web"], [bar('1"')])).toEqual([]);
  });
});

describe("required boundary length per end", () => {
  const end = (e: "low" | "high", length: number, needs: boolean): EndCheck => ({
    end: e, c_max: 0, governing: null, c_limit: 0, needs_by_displacement: needs, stress_max: 0, needs_by_stress: false, length, rho_end: 0, rho_ok: true,
  });

  it("uses the length the engine checked at each end that needs a special boundary element", () => {
    expect(requiredLengths([end("low", 62, true), end("high", 30, false)], null)).toEqual({ low: 62 });
  });

  it("falls back to the group's boundary_needed_cm on both ends when no check was run", () => {
    expect(requiredLengths(null, 45)).toEqual({ low: 45, high: 45 });
    expect(requiredLengths([], 0)).toEqual({});
    expect(requiredLengths(null, null)).toEqual({});
  });
});
