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

describe("detail drawing diameters and core lengths", () => {
  const fills = (c: HTMLElement) => [...c.querySelectorAll<SVGCircleElement>(".ar-bar")].map((b) => b.style.fill);

  it("colours every bar by its diameter and lists each diameter with its count in a legend", () => {
    const c = draw();
    const f = fills(c);
    expect(f).toHaveLength(7);
    expect(f[0]).toBe(f[1]); // the 1" bars share a colour
    expect(f[3]).not.toBe(f[0]); // the 1/2" web bar has its own
    const legend = [...c.querySelectorAll(".ar-legend-item")].map((i) => i.textContent);
    expect(legend).toEqual(['1 × Ø1/2"', '6 × Ø1"']);
  });

  it("keeps a changed zone's bars in their diameter colour and marks them with an outline instead", () => {
    const c = render(<ArmadoDrawing wall={wall} section={wall.section} zones={zones} title="Placa P1" subtitle="(N1)" highlight={["low_end"]} />).container;
    const bars = [...c.querySelectorAll<SVGCircleElement>(".ar-bar")];
    expect(bars.filter((b) => b.classList.contains("ar-changed"))).toHaveLength(3);
    expect(new Set(bars.map((b) => b.style.fill)).size).toBe(2); // not repainted in one highlight colour
  });

  it("dimensions each confinement core along the wall in cm", () => {
    const c = draw();
    const dims = [...c.querySelectorAll(".ar-core-dim")];
    expect(dims.map((d) => d.textContent)).toEqual(["40 cm", "40 cm"]);
  });

  it("adds the length the boundary check requires at each end, when it is known", () => {
    const c = render(<ArmadoDrawing wall={wall} section={wall.section} zones={zones} title="Placa P1" subtitle="(N1)" ties={ties} required={{ low: 45.4 }} />).container;
    expect(c.textContent).toContain("Lb req = 45 cm");
    expect(c.querySelectorAll(".ar-core-req")).toHaveLength(1);
  });
});
