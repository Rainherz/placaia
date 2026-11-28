import { describe, expect, it } from "vitest";
import { paint, type Ctx2D } from "./draw";
import type { DrawItem } from "./scene";

function recorder() {
  const calls: string[] = [];
  const ctx: Ctx2D = {
    save: () => calls.push("save"), restore: () => calls.push("restore"),
    clearRect: () => calls.push("clear"), beginPath: () => calls.push("begin"),
    moveTo: () => calls.push("move"), lineTo: () => calls.push("line"), closePath: () => calls.push("close"),
    fill: () => calls.push("fill"), stroke: () => calls.push("stroke"),
    fillStyle: "", strokeStyle: "", lineWidth: 0, globalAlpha: 1,
  };
  return { ctx, calls };
}

const item = (over: Partial<DrawItem>): DrawItem => ({
  kind: "face", layer: "front", group: "A", selected: false, closed: true, color: [10, 20, 30], alpha: 0.2, width: 1,
  pts: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], ...over,
});

describe("paint", () => {
  it("clears, fills faces and only strokes lines", () => {
    const { ctx, calls } = recorder();
    paint(ctx, [item({}), item({ kind: "line", layer: "bars", closed: false, pts: [{ x: 0, y: 0 }, { x: 0, y: 9 }] })], { width: 100, height: 80 });
    expect(calls[0]).toBe("clear");
    expect(calls.filter((c) => c === "fill")).toHaveLength(1);
    expect(calls.filter((c) => c === "stroke")).toHaveLength(2);
    expect(calls.filter((c) => c === "close")).toHaveLength(1);
  });

  it("paints rebar in the theme colour and faces in the status colour", () => {
    const { ctx } = recorder();
    const seen: string[] = [];
    Object.defineProperty(ctx, "strokeStyle", { set: (v: string) => seen.push(v), get: () => "" });
    paint(ctx, [item({}), item({ kind: "line", layer: "bars", closed: false, pts: [{ x: 0, y: 0 }, { x: 0, y: 9 }] })], { width: 10, height: 10 }, { rebar: [200, 210, 220] });
    expect(seen).toEqual(["rgb(10,20,30)", "rgb(200,210,220)"]);
  });

  it("skips degenerate shapes", () => {
    const { ctx, calls } = recorder();
    paint(ctx, [item({ pts: [{ x: 1, y: 1 }] })], { width: 10, height: 10 });
    expect(calls).toEqual(["clear"]);
  });
});
