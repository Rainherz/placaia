import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoundaryPanel } from "./BoundaryPanel";
import { ShearPanel } from "./ShearPanel";
import type { EndCheck, WallShear } from "../types";

afterEach(cleanup);

const wallShear: WallShear = {
  governing: { story: "N1", pier: "P1a", combo: "Comb3 Max", location: "Bottom", p: -204, v2: 186.1, v3: 2, t: 1, m2: 3, m3: 2882 },
  mn: 3400, lm: 5.95, thickness: 30,
  result: {
    amplification: 1.18, vu: 345.0, alpha_c: 0.53, vc: 177.0, vs: 228.9, rho_h: 0.0025,
    spacing_required: 18.9, spacing_max: 40, spacing: 15, within_max_strength: true,
  },
};

const end = (over: Partial<EndCheck>): EndCheck => ({
  end: "low", c_max: 206.7, governing: "N1 Comb3 Min Bottom", c_limit: 173.9, needs_by_displacement: true,
  stress_max: 173.7, needs_by_stress: true, length: 147.2, rho_end: 0.0276, rho_ok: true, ...over,
});

const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("ShearPanel", () => {
  it("asks for hm before computing and never assumes it", () => {
    render(<ShearPanel stories={["N1", "N2"]} initial={null} locked={false} onRun={vi.fn()} />);
    expect((screen.getByLabelText(/hm/) as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("button", { name: "Calcular corte" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends the engineer's inputs to the engine and shows the design", async () => {
    const onRun = vi.fn(async () => wallShear);
    render(<ShearPanel stories={["N1", "N2"]} initial={null} locked={false} onRun={onRun} />);
    type(/hm/, "37.25");
    fireEvent.click(screen.getByRole("button", { name: "Calcular corte" }));
    await waitFor(() => expect(screen.getByText(/345\.0 t/)).toBeTruthy());
    expect(onRun).toHaveBeenCalledWith({ story: "N1", hm: 37.25, r: 6, bar: '3/8"', layers: 2 });
    expect(screen.getByText(/@ 15 cm/)).toBeTruthy();
    expect(screen.getByText(/Comb3 Max/)).toBeTruthy();
  });

  it("warns when the spacing is too tight to build", async () => {
    const tight = { ...wallShear, result: { ...wallShear.result, spacing: 5 } };
    render(<ShearPanel stories={["N1"]} initial={null} locked={false} onRun={vi.fn(async () => tight)} />);
    type(/hm/, "37.25");
    fireEvent.click(screen.getByRole("button", { name: "Calcular corte" }));
    expect(await screen.findByText(/mayor diámetro/)).toBeTruthy();
  });

  it("shows engine errors in the panel", async () => {
    render(<ShearPanel stories={["N1"]} initial={null} locked={false} onRun={vi.fn(async () => { throw "No hay combinaciones para el piso N1."; })} />);
    type(/hm/, "30");
    fireEvent.click(screen.getByRole("button", { name: "Calcular corte" }));
    expect((await screen.findByRole("alert")).textContent).toContain("No hay combinaciones");
  });
});

describe("BoundaryPanel", () => {
  it("needs δu and hm, then reports each end", async () => {
    const onRun = vi.fn(async () => [end({}), end({ end: "high", c_max: 85.1, needs_by_displacement: false, needs_by_stress: false, length: 42.6 })]);
    render(<BoundaryPanel stories={["N1"]} fc={350} initial={null} locked={false} onRun={onRun} />);
    const go = screen.getByRole("button", { name: "Verificar bordes" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    type(/δu/, "21.24");
    type(/hm/, "37.25");
    fireEvent.click(go);
    await waitFor(() => expect(screen.getByText("Extremo izquierdo")).toBeTruthy());
    expect(onRun).toHaveBeenCalledWith({ story: "N1", location: "Bottom", delta_u: 21.24, hm: 37.25 });
    expect(screen.getByText("Necesita elemento de borde")).toBeTruthy();
    expect(screen.getByText("No necesita elemento de borde")).toBeTruthy();
    expect(screen.getByText(/147\.2 cm/)).toBeTruthy();
  });

  it("locks the inputs to the template example in the demo", () => {
    render(
      <BoundaryPanel stories={["N1"]} fc={350} locked onRun={vi.fn()}
        initial={{ story: "N1", location: "Bottom", delta_u: 21.24, hm: 37.25 }} />,
    );
    expect((screen.getByLabelText(/δu/) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/valores de ejemplo/i)).toBeTruthy();
  });
});
