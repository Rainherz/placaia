import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CombosTable } from "./CombosTable";
import { InteractionChart } from "./InteractionChart";
import { SectionView } from "./SectionView";
import { TitleBlock } from "./TitleBlock";
import type { CheckRow, CoreTies, Diagram, SectionState, Summary, Wall, Zone } from "../types";

afterEach(cleanup);

const row = (over: Partial<CheckRow>): CheckRow => ({
  story: "N1", combo: "Comb1", location: "Bottom", pu: 500, m3: 100, m2: 5,
  dc_strong: 0.4, dc_weak: 0.1, passes: true, ...over,
});

const rows: CheckRow[] = [
  row({ story: "N2", combo: "Comb1", dc_strong: 0.3 }),
  row({ combo: "Comb4 Max", pu: -390.7, m3: 2849.6, dc_strong: 1.59, passes: false }),
  row({ combo: "Comb2 Max", pu: -204.4, m3: 2882.9, dc_strong: 1.26, passes: false }),
];

const diagram: Diagram = {
  nominal: [[0, -1400], [3000, 500], [0, 9000], [-3000, 500]],
  design: [[0, -1300], [2500, 400], [0, 5000], [-2500, 400]],
  p0: 9000, pt: -1400, phi_pn_max: 5000,
};

const summary = (over: Partial<Summary> = {}): Summary => ({
  passes: false, combinations: 90, failures: 2, max_demand_capacity: 1.591,
  steel_area: 351.9, rho: 0.01744, ...over,
});

describe("CombosTable", () => {
  it("lists failing combinations first, flagged, with their D/C", () => {
    render(<CombosTable rows={rows} />);
    const body = screen.getAllByRole("row").slice(1);
    expect(within(body[0]).getByText("Comb4 Max")).toBeTruthy();
    expect(body[0].dataset.state).toBe("fail");
    expect(within(body[0]).getByText("1.59")).toBeTruthy();
    expect(body[2].dataset.state).toBe("pass");
  });

  it("filters by story", () => {
    render(<CombosTable rows={rows} />);
    fireEvent.click(screen.getByRole("button", { name: "N2" }));
    expect(screen.getAllByRole("row")).toHaveLength(2);
  });
});

describe("InteractionChart", () => {
  it("draws both curves and one marker per combination, failures marked", () => {
    const { container } = render(<InteractionChart diagram={diagram} rows={rows} axis="strong" />);
    expect(container.querySelector("[data-curve=design]")).toBeTruthy();
    expect(container.querySelector("[data-curve=nominal]")).toBeTruthy();
    expect(container.querySelectorAll("[data-combo]")).toHaveLength(3);
    expect(container.querySelectorAll("[data-combo][data-state=fail]")).toHaveLength(2);
  });
});

describe("SectionView", () => {
  it("draws the outline and every bar", () => {
    const wall: Wall = {
      material: { fc: 350, fy: 4200 },
      polygon: [[0, 0], [30, 0], [30, 300], [0, 300]],
      section: {
        rects: [{ x: 0, y: 0, w: 30, h: 300 }],
        bars: [
          { x: 5, y: 5, area: 5.1, designation: '1"' },
          { x: 25, y: 5, area: 5.1, designation: '1"' },
          { x: 5, y: 150, area: 1.29, designation: '1/2"' },
        ],
      },
    };
    const { container } = render(<SectionView wall={wall} />);
    expect(container.querySelector("[data-outline]")).toBeTruthy();
    expect(container.querySelectorAll("[data-bar]")).toHaveLength(3);
    expect(screen.getByText(/2 Ø1"/)).toBeTruthy();
  });

  it("keeps the DXF orientation: the bar at the low CSiCOL x is drawn at the top", () => {
    const wall: Wall = {
      material: { fc: 350, fy: 4200 },
      polygon: [[0, 0], [30, 0], [30, 300], [0, 300]],
      section: {
        rects: [{ x: 0, y: 0, w: 30, h: 300 }],
        bars: [{ x: 5, y: 5, area: 5.1, designation: '1"' }, { x: 25, y: 5, area: 5.1, designation: '1"' }],
      },
    };
    const { container } = render(<SectionView wall={wall} />);
    const [low, high] = [...container.querySelectorAll("[data-bar]")].map((c) => Number(c.getAttribute("cy")));
    expect(low).toBeLessThan(high); // SVG y grows downward
  });
});

describe("SectionView diameters and core lengths", () => {
  const wall: Wall = {
    material: { fc: 350, fy: 4200 },
    polygon: [[0, 0], [30, 0], [30, 300], [0, 300]],
    section: {
      rects: [{ x: 0, y: 0, w: 30, h: 300 }],
      bars: [
        { x: 5, y: 5, area: 5.1, designation: '1"' }, { x: 25, y: 5, area: 5.1, designation: '1"' },
        { x: 5, y: 150, area: 1.29, designation: '1/2"' }, { x: 5, y: 295, area: 5.1, designation: '1"' },
      ],
    },
  };
  const zones = ["low_end", "low_end", "web", "high_end"] as Zone[];

  it("fills each bar with its diameter's colour, and the legend dots use the same colours", () => {
    const { container } = render(<SectionView wall={wall} />);
    const fills = [...container.querySelectorAll<SVGCircleElement>("[data-bar]")].map((b) => b.style.fill);
    expect(fills[0]).toBe(fills[1]);
    expect(fills[2]).not.toBe(fills[0]);
    const dots = [...container.querySelectorAll<HTMLElement>("figcaption .dot")].map((d) => d.style.background);
    expect(dots).toHaveLength(2);
    expect(new Set(dots).size).toBe(2);
  });

  it("keeps the strain state of a combination as a ring around the diameter colour", () => {
    const state = {
      end: "high", edge: 300, a: 40, c: 60, neutral_axis: 240,
      bars: [{ strain: 0.002, stress: 4000, yielded: true }, { strain: -0.001, stress: -2000, yielded: false }, { strain: 0, stress: 0, yielded: false }, { strain: 0.003, stress: 4200, yielded: true }],
    } as unknown as SectionState;
    const { container } = render(<SectionView wall={wall} state={state} />);
    const bars = [...container.querySelectorAll<SVGCircleElement>("[data-bar]")];
    expect(bars[0].getAttribute("data-state")).toBe("compression");
    expect(bars[1].getAttribute("data-state")).toBe("tension");
    expect(bars[0].style.fill).toBe(bars[1].style.fill); // same diameter, same fill: the state is the ring
    expect(bars[0].classList.contains("bar-compression")).toBe(true);
  });

  it("dimensions each confinement core in cm and shows the length the boundary check requires", () => {
    const ties: CoreTies[] = [{
      zone: "low_end", smallest_bar: '1"', tie: '3/8"', s: 10, hx_ok: true, legs_fit: true,
      pieces: [{ x: 0, y: 0, w: 30, h: 50, b: 30, l: 50, hx: 18, hx_ok: true, s: 10, legs_b: 2, legs_l: 2, rows_b: 1, rows_l: 1 }],
    }];
    const { container } = render(<SectionView wall={wall} zones={zones} ties={ties} required={{ low: 62 }} />);
    const dims = [...container.querySelectorAll(".core-dim")].map((d) => d.textContent);
    expect(dims[0]).toBe("50 cm · Lb req = 62 cm");
    expect(dims[1]).toBe("8 cm"); // the other end has no requirement to show
  });
});

describe("TitleBlock", () => {
  it("stamps NO CUMPLE with the governing D/C and the sign used", () => {
    render(<TitleBlock name="P1a" summary={summary()} sign="as_exported" fc={350} />);
    expect(screen.getByText("NO CUMPLE")).toBeTruthy();
    expect(screen.getByText("1.59")).toBeTruthy();
    expect(screen.getByText(/como ETABS/)).toBeTruthy();
    expect(screen.getByText(/Pendiente de firma/)).toBeTruthy();
  });

  it("stamps CUMPLE when every combination is inside", () => {
    render(<TitleBlock name="P1a" summary={summary({ passes: true, failures: 0, max_demand_capacity: 0.81 })} sign="inverted" fc={350} />);
    expect(screen.getByText("CUMPLE")).toBeTruthy();
  });

  it("names the ETABS model and story group of a section built from ETABS", () => {
    const origin = { etabs_model: "Edificio.EDB", pier: "P1", story: "N1", stories: ["N1", "N2"], axis_angle: 90, panels: 2, layout: null };
    render(<TitleBlock name="P1" summary={summary()} sign="inverted" fc={350} origin={origin} />);
    expect(screen.getByText("Edificio.EDB · pisos N1, N2")).toBeTruthy();
  });

  it("has no origin cell for CSiCOL sections", () => {
    render(<TitleBlock name="P1a" summary={summary()} sign="inverted" fc={350} />);
    expect(screen.queryByText("Modelo")).toBeNull();
  });
});
