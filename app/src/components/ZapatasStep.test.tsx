import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZapatasStep, type ZapatasEngine } from "./ZapatasStep";

afterEach(cleanup);

const URL_DEFAULT = "http://localhost:8000";

const engine = (over: Partial<ZapatasEngine> = {}): ZapatasEngine => ({
  config: vi.fn(async () => ({ url: URL_DEFAULT, dir: "" })),
  saveConfig: vi.fn(async (url: string, dir: string) => ({ url, dir })),
  status: vi.fn(async () => true),
  start: vi.fn(async () => undefined),
  openBrowser: vi.fn(async () => undefined),
  pickFolder: vi.fn(async () => "D:\\zapatas"),
  ...over,
});

const frame = () => document.querySelector("iframe");

describe("ZapatasStep", () => {
  it("shows the running program in an iframe with its URL and a small toolbar", async () => {
    const e = engine();
    render(<ZapatasStep desktop engine={e} />);
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(frame()?.getAttribute("src")).toBe(URL_DEFAULT);
    expect(frame()?.getAttribute("title")).toBe("Diseño de zapatas");
    expect(screen.getByText(URL_DEFAULT)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Recargar" })).toBeTruthy();
    expect(e.status).toHaveBeenCalledWith(URL_DEFAULT);
    expect(screen.queryByRole("button", { name: "Iniciar zapatas" })).toBeNull();
  });

  it("opens the program in the system browser and reloads the frame", async () => {
    const e = engine();
    render(<ZapatasStep desktop engine={e} />);
    await waitFor(() => expect(frame()).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Abrir en el navegador" }));
    expect(e.openBrowser).toHaveBeenCalledWith(URL_DEFAULT);

    const before = frame();
    fireEvent.click(screen.getByRole("button", { name: "Recargar" }));
    await waitFor(() => expect(frame()).not.toBe(before)); // a new element: the program loads again
    expect(frame()?.getAttribute("src")).toBe(URL_DEFAULT);
  });

  it("shows the friendly start panel, with the credits, when the program is not running", async () => {
    render(<ZapatasStep desktop engine={engine({ status: vi.fn(async () => false) })} />);
    expect(await screen.findByText("La app de zapatas no está corriendo")).toBeTruthy();
    expect(frame()).toBeNull();
    expect(screen.getByLabelText("Carpeta del proyecto de zapatas")).toBeTruthy();
    expect((screen.getByLabelText("Dirección") as HTMLInputElement).value).toBe(URL_DEFAULT);
    expect(screen.getByRole("button", { name: "Iniciar zapatas" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeTruthy();
    expect(screen.getByText(/Diseño de zapatas — proyecto de jhosepzaa/)).toBeTruthy();
  });

  it("starts the program with the saved folder and then shows the iframe", async () => {
    const status = vi.fn(async () => false);
    const start = vi.fn(async () => undefined);
    const e = engine({ status, start });
    render(<ZapatasStep desktop engine={e} />);
    await screen.findByText("La app de zapatas no está corriendo");
    fireEvent.change(screen.getByLabelText("Carpeta del proyecto de zapatas"), { target: { value: "D:\\zapatas" } });

    fireEvent.click(screen.getByRole("button", { name: "Iniciar zapatas" }));
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(e.saveConfig).toHaveBeenCalledWith(URL_DEFAULT, "D:\\zapatas"); // the form values are saved before starting
    expect(start).toHaveBeenCalledTimes(1);
    expect(frame()?.getAttribute("src")).toBe(URL_DEFAULT);
  });

  it("picks the project folder with the folder picker", async () => {
    const e = engine({ status: vi.fn(async () => false) });
    render(<ZapatasStep desktop engine={e} />);
    await screen.findByText("La app de zapatas no está corriendo");
    fireEvent.click(screen.getByRole("button", { name: "Elegir carpeta…" }));
    await waitFor(() => expect((screen.getByLabelText("Carpeta del proyecto de zapatas") as HTMLInputElement).value).toBe("D:\\zapatas"));
  });

  it("shows the reason when the start is refused and keeps the panel", async () => {
    const start = vi.fn(async () => { throw "Indica la carpeta del proyecto de zapatas (la que contiene la carpeta «api») para poder iniciarlo desde PlacaIA."; });
    render(<ZapatasStep desktop engine={engine({ status: vi.fn(async () => false), start })} />);
    await screen.findByText("La app de zapatas no está corriendo");
    fireEvent.click(screen.getByRole("button", { name: "Iniciar zapatas" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Indica la carpeta del proyecto de zapatas");
    expect(frame()).toBeNull();
    expect(screen.getByRole("button", { name: "Iniciar zapatas" })).toBeTruthy();
  });

  it("retries the check with the address in the form", async () => {
    const status = vi.fn(async (url: string) => url === "http://localhost:9000");
    render(<ZapatasStep desktop engine={engine({ status })} />);
    await screen.findByText("La app de zapatas no está corriendo");
    fireEvent.change(screen.getByLabelText("Dirección"), { target: { value: "http://localhost:9000" } });
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await waitFor(() => expect(frame()?.getAttribute("src")).toBe("http://localhost:9000"));
  });

  it("explains that it needs the desktop app in a plain browser", () => {
    const e = engine();
    render(<ZapatasStep desktop={false} engine={e} />);
    expect(screen.getByText(/app de escritorio/)).toBeTruthy();
    expect(e.status).not.toHaveBeenCalled();
    expect(frame()).toBeNull();
  });

  it("starts the program by itself at startup when nothing answers and the project folder is saved", async () => {
    const status = vi.fn(async () => false);
    const start = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
    const phases: string[] = [];
    const e = engine({ status, start, config: vi.fn(async () => ({ url: URL_DEFAULT, dir: "D:\\zapatas" })) });
    render(<ZapatasStep desktop engine={e} onPhase={(p) => phases.push(p)} />);
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(start).toHaveBeenCalledTimes(1);
    expect(phases).toContain("starting");
    expect(phases[phases.length - 1]).toBe("up");
  });

  it("does not start anything when it is already running", async () => {
    const start = vi.fn(async () => undefined);
    const e = engine({ start, config: vi.fn(async () => ({ url: URL_DEFAULT, dir: "D:\\zapatas" })) });
    render(<ZapatasStep desktop engine={e} />);
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(start).not.toHaveBeenCalled();
  });

  it("does not start anything without a saved folder, and shows the panel", async () => {
    const start = vi.fn(async () => undefined);
    render(<ZapatasStep desktop engine={engine({ status: vi.fn(async () => false), start })} />);
    await screen.findByText("La app de zapatas no está corriendo");
    expect(start).not.toHaveBeenCalled();
  });

  it("falls back to the panel with the reason when the automatic start fails", async () => {
    const start = vi.fn(async () => { throw new Error("No se encontró Python"); });
    const e = engine({ status: vi.fn(async () => false), start, config: vi.fn(async () => ({ url: URL_DEFAULT, dir: "D:\\zapatas" })) });
    render(<ZapatasStep desktop engine={e} />);
    expect((await screen.findByRole("alert")).textContent).toContain("No se encontró Python");
    expect(screen.getByRole("button", { name: "Iniciar zapatas" })).toBeTruthy();
  });
});

describe("handing the ETABS model to the footing program", () => {
  it("opens its ETABS reader on the model only once the tab is shown", async () => {
    const engine = {
      config: vi.fn(async () => ({ url: "http://localhost:8000", dir: "D:/z" })),
      status: vi.fn(async () => true), start: vi.fn(), saveConfig: vi.fn(), pickFolder: vi.fn(), openBrowser: vi.fn(),
    } as unknown as ZapatasEngine;
    const view = render(<ZapatasStep desktop engine={engine} edb="D:\obra\m.EDB" active={false} />);
    const frame = await screen.findByTitle("Diseño de zapatas");
    expect(frame.getAttribute("src")).toBe("http://localhost:8000");
    view.rerender(<ZapatasStep desktop engine={engine} edb="D:\obra\m.EDB" active />);
    await waitFor(() => expect(screen.getByTitle("Diseño de zapatas").getAttribute("src"))
      .toBe("http://localhost:8000/?etabs=1&auto=1&edb=D%3A%5Cobra%5Cm.EDB"));
  });
});
