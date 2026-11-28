import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReportView } from "./ReportView";

afterEach(cleanup);

describe("ReportView", () => {
  it("shows the report formatted and saves or closes on request", () => {
    const onSave = vi.fn(), onClose = vi.fn();
    render(<ReportView markdown={"# Memoria de cálculo · Placa P1a\n\n| A | B |\n|---|---|\n| 1 | 2 |"} onSave={onSave} onClose={onClose} />);
    expect(screen.getByRole("dialog", { name: /Memoria de cálculo/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /Placa P1a/ })).toBeTruthy();
    expect(screen.getByRole("table")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Guardar/ }));
    expect(onSave).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("prints to PDF with the detail drawing on the page", () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<ReportView markdown={"# Memoria\n\n[[figura:detalle|Detalle de Placa P1]]\n\ntexto"} figures={{ detalle: <svg data-testid="detalle" /> }} onSave={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByTestId("detalle")).toBeTruthy();
    expect(screen.getByText("Figura 1 Detalle de Placa P1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /PDF/ }));
    expect(print).toHaveBeenCalled();
  });
});
