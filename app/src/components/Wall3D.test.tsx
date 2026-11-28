import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Wall3D } from "./Wall3D";
import type { Wall } from "../types";

afterEach(cleanup);

const wall: Wall = {
  material: { fc: 350, fy: 4200 },
  polygon: [[0, 0], [30, 0], [30, 300], [0, 300]],
  section: { rects: [{ x: 0, y: 0, w: 30, h: 300 }], bars: [{ x: 15, y: 10, area: 5.1, designation: '1"' }] },
};

it("explains instead of crashing when WebGL is not available", async () => {
  render(<Wall3D wall={wall} />); // jsdom has no WebGL
  expect(await screen.findByText(/necesita WebGL/, {}, { timeout: 4000 })).toBeTruthy();
  expect(screen.getByRole("img", { name: /Vista 3D/ })).toBeTruthy();
});
