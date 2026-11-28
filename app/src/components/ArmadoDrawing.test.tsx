import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ArmadoDrawing } from "./ArmadoDrawing";
import type { CoreTies, Wall, Zone } from "../types";

afterEach(cleanup);

// 30 x 300 cm wall: three bars at each end (1"), a web bar in the middle
const wall: Wall = {
  material: { fc: 350, fy: 4200 },
  polygon: [[0, 0], [30, 0], [30, 300], [0, 300]],
  section: {
    rects: [{ x: 0, y: 0, w: 30, h: 300 }],
    bars: [
      { x: 6, y: 6, area: 5.1, designation: '1"' }, { x: 24, y: 6, area: 5.1, designation: '1"' }, { x: 6, y: 30, area: 5.1, designation: '1"' },
      { x: 6, y: 150, area: 1.29, designation: '1/2"' },
      { x: 6, y: 294, area: 5.1, designation: '1"' }, { x: 24, y: 294, area: 5.1, designation: '1"' }, { x: 6, y: 270, area: 5.1, designation: '1"' },
    ],
  },
};
const zones: Zone[] = ["low_end", "low_end", "low_end", "web", "high_end", "high_end", "high_end"];
const core = (zone: Zone, y: number): CoreTies => ({
  zone, smallest_bar: '1"', tie: '1/2"', s: 10, hx_ok: true, legs_fit: true,
  pieces: [{ x: 0, y, w: 30, h: 40, b: 30, l: 40, hx: 18, hx_ok: true, s: 10, legs_b: 2, legs_l: 4, rows_b: 2, rows_l: 2 }],
});
const ties = [core("low_end", 0), core("high_end", 260)];
const draw = (ends?: { low?: "special" | "ordinary" | "none"; high?: "special" | "ordinary" | "none" }) =>
  render(<ArmadoDrawing wall={wall} section={wall.section} zones={zones} title="Placa P1" subtitle="(N1)" ties={ties} ends={ends} />).container;

describe("detail drawing ties", () => {
  it("draws the hoop and crossties of each core with the office label", () => {
    const c = draw();
    expect(c.querySelectorAll(".ar-tie-hoop")).toHaveLength(2);
    expect(c.querySelectorAll(".ar-tie-cross")).toHaveLength(4); // 4 legs = hoop's 2 + 2 crossties, per core
    const text = c.textContent!;
    expect(text.match(/□Ø1\/2": 1@\.05, r@\.10/g)).toHaveLength(2);
  });

  it("an end without a boundary element gets ordinary ties or none, as E.060 21.9.7.6 says", () => {
    const c = draw({ low: "ordinary", high: "none" });
    expect(c.querySelectorAll(".ar-tie-hoop")).toHaveLength(1);
    expect(c.querySelectorAll(".ar-tie-cross")).toHaveLength(0);
    expect(c.textContent).toContain('□Ø3/8"@.20');
    expect(c.textContent).not.toContain("1@.05");
  });

  it("without ties, the drawing is as before", () => {
    const c = render(<ArmadoDrawing wall={wall} section={wall.section} zones={zones} title="Placa P1" subtitle="(N1)" />).container;
    expect(c.querySelector(".ar-tie-hoop")).toBeNull();
  });
});
