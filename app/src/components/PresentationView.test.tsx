import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REAL_CONTEXT } from "../model3d/presentation.fixture";
import type { BuildingModel } from "../model3d/types";
import { captureName, PresentationView } from "./PresentationView";

const model = {
  format: "placaia-model3d/1", model: "e.EDB", source_dir: "C:/o", stories: [], piers: [], skipped: {}, warnings: [], context: REAL_CONTEXT,
  bounds: { min: [0, 0, 0], max: [1, 1, 1] }, summary: { groups: 0, complete: 0, revisar: 0, aprobado: 0 },
} as unknown as BuildingModel;

afterEach(() => cleanup());

describe("PresentationView", () => {
  it("always shows the illustrative label and the four controls (jsdom has no WebGL)", async () => {
    render(<PresentationView model={model} onClose={() => {}} />);
    expect(screen.getByText("Volumetría ilustrativa — no es diseño arquitectónico")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rotar" })).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: /Resaltar placas/ }) as HTMLInputElement).disabled).toBe(true); // no designed groups in this model
    expect((await screen.findByRole("alert")).textContent).toContain("WebGL");
    expect((screen.getByRole("button", { name: "Captura" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("asks to load the ETABS geometry when the model has none, and goes back", async () => {
    const onClose = vi.fn();
    render(<PresentationView model={{ ...model, context: null }} onClose={onClose} />);
    expect(screen.getByText(/Carga la geometría de ETABS/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Volver" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("names captures by date and time", () => {
    expect(captureName(new Date(2026, 10, 28, 9, 5, 7))).toBe("vista_presentacion_20261128_090507.png");
  });
});
