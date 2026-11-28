import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CombosTable } from "./CombosTable";
import { InteractionChart } from "./InteractionChart";
import { SectionView } from "./SectionView";
import type { CheckRow, Diagram, SectionState, Wall } from "../types";

afterEach(cleanup);

// 30 x 300 cm wall, three bars along y; compression on the high-y end (y = 300)
const wall: Wall = {
  material: { fc: 350, fy: 4200 },
  polygon: [[0, 0], [30, 0], [30, 300], [0, 300]],
  section: {
    rects: [{ x: 0, y: 0, w: 30, h: 300 }],
    bars: [
      { x: 15, y: 290, area: 5.1, designation: '1"' },
      { x: 15, y: 150, area: 5.1, designation: '1"' },
      { x: 15, y: 10, area: 5.1, designation: '1"' },
    ],
  },
};
const state: SectionState = {
  end: "high", c: 100, a: 80, edge: 300, neutral_axis: 200, concrete_force: 120,
  bars: [
    { strain: 0.0027, stress: 4200, yielded: true },
    { strain: -0.0015, stress: -3000, yielded: false },
    { strain: -0.0084, stress: -4200, yielded: true },
  ],
};

const row = (over: Partial<CheckRow> = {}): CheckRow => ({
  story: "N1", combo: "Comb1", location: "Bottom", pu: 500, m3: 1000, m2: 5,
  dc_strong: 0.5, dc_weak: 0.1, passes: true, state, ...over,
});

describe("section state view", () => {
  it("draws the neutral axis, the compression block and each bar's state", () => {
    const { container } = render(<SectionView wall={wall} state={state} label="N1 · Comb1 · base" />);
    expect(container.querySelector("[data-neutral-axis]")).toBeTruthy();
    expect(container.querySelector("[data-block]")).toBeTruthy();
    const kinds = [...container.querySelectorAll("[data-bar]")].map((b) => b.getAttribute("data-state"));
    expect(kinds).toEqual(["compression", "tension", "tension"]);
    expect([...container.querySelectorAll("[data-bar][data-yielded=true]")]).toHaveLength(2);
    expect(screen.getByText(/c = 100 cm/)).toBeTruthy();
    expect(screen.getByText(/N1 · Comb1 · base/)).toBeTruthy();
  });

  it("puts the block between the neutral axis and the compressed edge (high y drawn on the right)", () => {
    const { container } = render(<SectionView wall={wall} state={state} />);
    const block = container.querySelector("[data-block]")!;
    const axisX = Number(container.querySelector("[data-neutral-axis]")!.getAttribute("x1"));
    const x = Number(block.getAttribute("x")), w = Number(block.getAttribute("width"));
    expect(w).toBeCloseTo(80); // a = β1·c
    expect(x).toBeGreaterThan(axisX); // block on the high side of the axis
    expect(x + w - axisX).toBeCloseTo(100); // reaches the edge: c from the axis
  });

  it("without a state it keeps the plain drawing", () => {
    const { container } = render(<SectionView wall={wall} />);
    expect(container.querySelector("[data-neutral-axis]")).toBeNull();
    expect([...container.querySelectorAll("[data-bar]")].every((b) => !b.getAttribute("data-state"))).toBe(true);
  });
});

describe("linked selection", () => {
  it("selecting a row in the table reports its index", () => {
    const onSelect = vi.fn();
    const rows = [row({ combo: "A", dc_strong: 0.3 }), row({ combo: "B", dc_strong: 0.9 })];
    render(<CombosTable rows={rows} selected={null} onSelect={onSelect} />);
    fireEvent.click(screen.getByText("A"));
    expect(onSelect).toHaveBeenCalledWith(0); // index in `rows`, not in the sorted view
    fireEvent.keyDown(screen.getByText("B").closest("tr")!, { key: "Enter" });
    expect(onSelect).toHaveBeenLastCalledWith(1);
  });

  it("marks the selected row", () => {
    const rows = [row({ combo: "A" }), row({ combo: "B" })];
    render(<CombosTable rows={rows} selected={1} onSelect={vi.fn()} />);
    expect(screen.getByText("B").closest("tr")!.getAttribute("aria-selected")).toBe("true");
  });

  it("the chart highlights the selected combination and draws its capacity at Pu", () => {
    const diagram: Diagram = {
      nominal: [[0, -100], [3000, 500], [0, 9000], [-3000, 500]],
      design: [[0, -90], [2000, 500], [0, 5000], [-2000, 500]],
      p0: 9000, pt: -100, phi_pn_max: 5000,
    };
    const onSelect = vi.fn();
    const rows = [row({ m3: 1000, dc_strong: 0.5 }), row({ combo: "X", m3: -400, dc_strong: 0.2 })];
    const { container } = render(<InteractionChart diagram={diagram} rows={rows} axis="strong" selected={0} onSelect={onSelect} />);
    expect(container.querySelectorAll("[data-selected]")).toHaveLength(1);
    expect(container.querySelector("[data-capacity-ray]")).toBeTruthy();
    expect(container.querySelector(".sel-label")!.textContent).toBe("D/C 0.50");
    fireEvent.click(container.querySelectorAll("[data-combo]")[1]);
    expect(onSelect).toHaveBeenCalledWith(1);
  });
});

describe("comparison with the original layout", () => {
  it("draws the original design curve behind the new one, labelled", () => {
    const now: Diagram = { nominal: [[0, -100], [3000, 500], [0, 9000], [-3000, 500]], design: [[0, -90], [2500, 500], [0, 5000], [-1500, 500]], p0: 9000, pt: -100, phi_pn_max: 5000 };
    const before: Diagram = { ...now, design: [[0, -90], [1800, 500], [0, 5000], [-2200, 500]] };
    const { container } = render(<InteractionChart diagram={now} compare={before} rows={[row()]} axis="strong" />);
    const ghost = container.querySelector("[data-curve=compare]")!;
    expect(ghost).toBeTruthy();
    const design = container.querySelector("[data-curve=design]")!;
    expect(ghost.compareDocumentPosition(design) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // drawn behind
    expect(container.querySelector("[data-curve=compare]")!.getAttribute("d")).not.toBe(design.getAttribute("d"));
  });

  it("without a comparison there is no ghost curve", () => {
    const d: Diagram = { nominal: [[0, -1], [1, 0], [0, 1], [-1, 0]], design: [[0, -1], [1, 0], [0, 1], [-1, 0]], p0: 1, pt: -1, phi_pn_max: 1 };
    const { container } = render(<InteractionChart diagram={d} rows={[row()]} axis="strong" />);
    expect(container.querySelector("[data-curve=compare]")).toBeNull();
  });
});
