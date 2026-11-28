import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BiaxialPanel } from "./BiaxialPanel";
import type { BiaxialReport, BiaxialRow, BiaxialSignResult } from "../types";

afterEach(cleanup);

const row = (over: Partial<BiaxialRow> = {}): BiaxialRow => ({
  story: "N1", combo: "Comb4 Max", location: "Bottom", pu: 390.2, mu2: 3.1, mu3: 2849.4, capacity: 3400.5,
  demand_capacity: 0.84, inside: true, ...over,
});

const result = (over: Partial<BiaxialSignResult> = {}): BiaxialSignResult => ({
  sign: "as_exported", passes: true, combinations: 90, failures: 0, max_demand_capacity: 0.84,
  governing: [row(), row({ combo: "Comb3 Min", location: "Top", demand_capacity: 0.7 })], ...over,
});

const report = (over: Partial<BiaxialReport> = {}): BiaxialReport => ({
  angles: 72,
  signs: [
    result(),
    result({ sign: "inverted", passes: false, failures: 2, max_demand_capacity: 1.12, governing: [row({ demand_capacity: 1.12, inside: false })] }),
  ],
  articles: [
    { code: "E060_2009.10.2", description: "Compatibilidad de deformaciones", verified: false, reference: "E.060-2009, art. 10.2 (por contrastar con el texto oficial)" },
    { code: "E060_2009.9.3.2", description: "Factor φ de flexocompresión", verified: false, reference: "E.060-2009, art. 9.3.2 (por contrastar con el texto oficial)" },
  ],
  ...over,
});

const card = (name: RegExp) => screen.getByRole("region", { name });

describe("BiaxialPanel", () => {
  it("asks the engine for both signs at once and shows them side by side", async () => {
    const onRun = vi.fn(async () => report());
    render(<BiaxialPanel sign="inverted" onRun={onRun} />);
    expect(screen.getByText(/Calculando/)).toBeTruthy();
    await screen.findByRole("region", { name: /Como ETABS/ });
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("both");
    expect(within(card(/Como ETABS/)).getByText("Cumple")).toBeTruthy();
    expect(within(card(/Como ETABS/)).getByText(/D\/C máx 0\.84/)).toBeTruthy();
    expect(within(card(/Invertido/)).getByText("No cumple")).toBeTruthy();
    expect(within(card(/Invertido/)).getByText(/D\/C máx 1\.12/)).toBeTruthy();
    expect(within(card(/Invertido/)).getByText(/2 de 90 combinaciones/)).toBeTruthy();
  });

  it("lists the governing combinations of each sign with the engine's numbers", async () => {
    render(<BiaxialPanel sign="as_exported" onRun={async () => report()} />);
    const asEtabs = await screen.findByRole("region", { name: /Como ETABS/ });
    const rows = within(asEtabs).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    const first = within(rows[0]).getAllByRole("cell").map((c) => c.textContent);
    expect(first).toEqual(["N1", "Comb4 Max", "Base", "390.2", "3.1", "2,849.4", "0.84"]);
    expect(within(rows[1]).getByText("Tope")).toBeTruthy();
    expect(rows[0].getAttribute("data-state")).toBe("pass");
    const inverted = screen.getByRole("region", { name: /Invertido/ });
    expect(within(inverted).getAllByRole("row")[1].getAttribute("data-state")).toBe("fail");
  });

  it("does not pick a sign: the engineer's choice is only marked", async () => {
    render(<BiaxialPanel sign="inverted" onRun={async () => report()} />);
    await screen.findByRole("region", { name: /Invertido/ });
    expect(within(card(/Invertido/)).getByText("signo elegido")).toBeTruthy();
    expect(within(card(/Como ETABS/)).queryByText("signo elegido")).toBeNull();
  });

  it("lists the applied articles as not verified", async () => {
    render(<BiaxialPanel sign="inverted" onRun={async () => report()} />);
    await screen.findByRole("region", { name: /Invertido/ });
    expect(screen.getByRole("heading", { name: "Artículos aplicados (sin verificar)" })).toBeTruthy();
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText(/E060_2009\.10\.2/)).toBeTruthy();
    expect(within(items[0]).getByText(/por contrastar con el texto oficial/)).toBeTruthy();
    expect(within(items[1]).getByText("sin verificar")).toBeTruthy();
  });

  it("flags a single verified article instead of calling everything unverified", async () => {
    const articles = [{ ...report().articles[0], verified: true }, report().articles[1]];
    render(<BiaxialPanel sign="inverted" onRun={async () => report({ articles })} />);
    await screen.findByRole("region", { name: /Invertido/ });
    expect(screen.getByRole("heading", { name: "Artículos aplicados" })).toBeTruthy();
    const items = screen.getAllByRole("listitem");
    expect(within(items[0]).getByText("verificado")).toBeTruthy();
    expect(within(items[1]).getByText("sin verificar")).toBeTruthy();
  });

  it("shows a combination without capacity as failing, never as a number", async () => {
    const none = result({ passes: false, failures: 1, max_demand_capacity: null, governing: [row({ pu: 9000, demand_capacity: null, inside: false })] });
    render(<BiaxialPanel sign="as_exported" onRun={async () => report({ signs: [none] })} />);
    const c = await screen.findByRole("region", { name: /Como ETABS/ });
    expect(within(c).getByText(/Pu fuera del rango de diseño/)).toBeTruthy();
    expect(within(c).getAllByText("sin capacidad").length).toBeGreaterThan(0);
    expect(within(c).queryByText(/D\/C máx/)).toBeNull();
    expect(within(c).getByText("No cumple")).toBeTruthy();
  });

  it("shows engine errors in the panel", async () => {
    render(<BiaxialPanel sign="as_exported" onRun={async () => { throw "Primero abre la sección y la tabla de ETABS."; }} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Primero abre");
  });
});
