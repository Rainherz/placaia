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

describe("AssistantPanel keyless mode", () => {
  afterEach(() => localStorage.clear());

  it("keeps the chat usable without a key, with the quick actions always visible", async () => {
    const onAsk = vi.fn(async (q: string) => `Hecho: ${q}`);
    render(<AssistantPanel keyless hasKey={false} quickActions={["Presupuesto", "Mostrame el 3D"]} onSaveKey={vi.fn()} onForgetKey={vi.fn()} onAsk={onAsk} />);
    expect(screen.queryByLabelText(/Clave de API/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Presupuesto" }));
    await screen.findByText("Hecho: Presupuesto");
    expect(screen.getByRole("button", { name: "Mostrame el 3D" })).toBeTruthy(); // still there after the first answer
  });

  it("offers the key form on request and goes back to the chat", () => {
    const onSaveKey = vi.fn();
    render(<AssistantPanel keyless hasKey={false} quickActions={["Presupuesto"]} onSaveKey={onSaveKey} onForgetKey={vi.fn()} onAsk={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Conversar con Claude/ }));
    fireEvent.change(screen.getByLabelText(/Clave de API/), { target: { value: "sk-ant-x" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar clave" }));
    expect(onSaveKey).toHaveBeenCalledWith("sk-ant-x");
    expect(screen.getByRole("button", { name: "Presupuesto" })).toBeTruthy();
  });
});

describe("AssistantPanel formatting", () => {
  it("renders the answer's markdown: tables, bold and lists, never raw HTML", async () => {
    const md = "Resultado:\n\n| Extremo | c |\n|---|---|\n| izq. | **206.7 cm** |\n\n- uno\n- dos\n\n<img src=x onerror=alert(1)>";
    render(<AssistantPanel hasKey onSaveKey={vi.fn()} onForgetKey={vi.fn()} onAsk={vi.fn(async () => md)} />);
    fireEvent.change(screen.getByLabelText(/Pregunta/), { target: { value: "¿bordes?" } });
    fireEvent.click(screen.getByRole("button", { name: "Preguntar" }));
    const table = await screen.findByRole("table");
    expect(table.textContent).toContain("206.7 cm");
    expect(screen.getByText("206.7 cm").tagName).toBe("STRONG");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(document.querySelector(".msg-text img")).toBeNull();
  });

  it("groups many engine calls into one foldable line and merges repeats", async () => {
    const onAsk = vi.fn(async (_q: string, onTool: (e: ToolEvent) => void) => {
      for (let i = 0; i < 6; i++) onTool({ name: "check_boundary_elements", input: {}, ok: true, summary: "N1: 2 de 2 extremos necesitan elemento de borde" });
      onTool({ name: "get_results", input: {}, ok: true, summary: "cumple, D/C 0.94" });
      return "Listo.";
    });
    render(<AssistantPanel hasKey onSaveKey={vi.fn()} onForgetKey={vi.fn()} onAsk={onAsk} />);
    fireEvent.change(screen.getByLabelText(/Pregunta/), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Preguntar" }));
    await screen.findByText("Listo.");
    expect(screen.getByText(/Motor: 7 cálculos/)).toBeTruthy();
    expect(screen.getByText(/×6/)).toBeTruthy();
    expect(document.querySelectorAll(".tool")).toHaveLength(2);
  });
});

describe("AssistantPanel conversation", () => {
  afterEach(() => localStorage.clear());
  const answer = vi.fn(async () => "Respuesta guardada.");

  it("keeps the conversation of a wall after closing and reopening", async () => {
    const first = render(<AssistantPanel hasKey storageKey="placa-a" onSaveKey={vi.fn()} onForgetKey={vi.fn()} onAsk={answer} />);
    fireEvent.click(screen.getByRole("button", { name: /menos acero/ }));
    await waitFor(() => expect(screen.getByText("Respuesta guardada.")).toBeTruthy());
    first.unmount();
    render(<AssistantPanel hasKey storageKey="placa-a" onSaveKey={vi.fn()} onForgetKey={vi.fn()} onAsk={answer} />);
    expect(screen.getByText("Respuesta guardada.")).toBeTruthy();
    cleanup();
    render(<AssistantPanel hasKey storageKey="placa-b" onSaveKey={vi.fn()} onForgetKey={vi.fn()} onAsk={answer} />);
    expect(screen.queryByText("Respuesta guardada.")).toBeNull();
  });

  it("starts a new conversation on request", async () => {
    const onReset = vi.fn();
    render(<AssistantPanel hasKey storageKey="placa-a" onReset={onReset} onSaveKey={vi.fn()} onForgetKey={vi.fn()} onAsk={answer} />);
    fireEvent.click(screen.getByRole("button", { name: /menos acero/ }));
    await waitFor(() => expect(screen.getByText("Respuesta guardada.")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Nueva conversación" }));
    expect(screen.queryByText("Respuesta guardada.")).toBeNull();
    expect(onReset).toHaveBeenCalled();
  });

  it("places each proposal in the conversation where it was made; only the latest is live", async () => {
    const card = (id: number, live: boolean) => <p>{live ? `tarjeta ${id}` : `rev. ${id} antigua`}</p>;
    const props = { hasKey: true, onSaveKey: vi.fn(), onForgetKey: vi.fn(), onAsk: answer, renderProposal: card };
    const { rerender, container } = render(<AssistantPanel {...props} proposalId={null} />);
    fireEvent.click(screen.getByRole("button", { name: /menos acero/ }));
    await waitFor(() => expect(screen.getByText("Respuesta guardada.")).toBeTruthy());
    rerender(<AssistantPanel {...props} proposalId={5} />);
    const log = container.querySelector(".chat-log")!;
    expect(log.lastElementChild!.textContent).toBe("tarjeta 5"); // below the answer, not pinned on top
    rerender(<AssistantPanel {...props} proposalId={6} />);
    expect(screen.getByText("rev. 5 antigua")).toBeTruthy();
    expect(log.lastElementChild!.textContent).toBe("tarjeta 6");
  });
});
