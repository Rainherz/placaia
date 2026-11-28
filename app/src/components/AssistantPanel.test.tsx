import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantPanel } from "./AssistantPanel";
import type { ToolEvent } from "../assistant";

afterEach(cleanup);

describe("AssistantPanel", () => {
  it("asks for an API key first and explains where it is kept", () => {
    const onSaveKey = vi.fn();
    render(<AssistantPanel hasKey={false} onSaveKey={onSaveKey} onForgetKey={vi.fn()} onAsk={vi.fn()} />);
    expect(screen.getByText(/solo en este equipo/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Clave de API/), { target: { value: "sk-ant-test" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar clave" }));
    expect(onSaveKey).toHaveBeenCalledWith("sk-ant-test");
  });

  it("shows each engine call and the answer", async () => {
    const onAsk = vi.fn(async (_q: string, onTool: (e: ToolEvent) => void) => {
      onTool({ name: "check_alternative", input: {}, ok: true, summary: '1"→3/4": no cumple, D/C 1.21' });
      return "Con 3/4\" no cumple: D/C 1.21.";
    });
    render(<AssistantPanel hasKey onSaveKey={vi.fn()} onForgetKey={vi.fn()} onAsk={onAsk} />);
    fireEvent.click(screen.getByRole("button", { name: /menos acero/ }));
    await waitFor(() => expect(screen.getByText(/D\/C 1\.21\./)).toBeTruthy());
    expect(screen.getByText(/Motor: 1"→3\/4": no cumple/)).toBeTruthy();
    expect(onAsk.mock.calls[0][0]).toMatch(/menos acero/);
  });

  it("reports failures without losing the conversation", async () => {
    const onAsk = vi.fn(async () => { throw new Error("La clave de API no es válida."); });
    render(<AssistantPanel hasKey onSaveKey={vi.fn()} onForgetKey={vi.fn()} onAsk={onAsk} />);
    fireEvent.change(screen.getByLabelText(/Pregunta/), { target: { value: "¿Cumple?" } });
    fireEvent.click(screen.getByRole("button", { name: "Preguntar" }));
    expect((await screen.findByRole("alert")).textContent).toContain("no es válida");
    expect(screen.getByText("¿Cumple?")).toBeTruthy();
  });

  it("offers a biaxial question that asks for both signs", async () => {
    const onAsk = vi.fn(async (_q: string) => "Ambos signos cumplen.");
    render(<AssistantPanel hasKey onSaveKey={vi.fn()} onForgetKey={vi.fn()} onAsk={onAsk} />);
    fireEvent.click(screen.getByRole("button", { name: /biaxial con ambos signos/ }));
    await waitFor(() => expect(screen.getByText("Ambos signos cumplen.")).toBeTruthy());
    expect(onAsk.mock.calls[0][0]).toMatch(/biaxial.*ambos signos/);
  });
});
