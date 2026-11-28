import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StoryElevation } from "./StoryElevation";
import type { CheckRow } from "../types";

afterEach(cleanup);
const r = (story: string, combo: string, dc: number): CheckRow => ({
  story, combo, location: "Bottom", pu: 0, m3: 0, m2: 0, dc_strong: dc, dc_weak: 0, passes: dc <= 1,
});

it("draws one band per story, top story first, coloured by its worst D/C, and selects its governing combo", () => {
  const rows = [r("N1", "A", 1.59), r("N1", "B", 0.4), r("N2", "C", 0.9), r("N10", "D", 0.2)];
  const onSelect = vi.fn();
  const { container } = render(<StoryElevation rows={rows} selected={null} onSelect={onSelect} />);
  const bands = [...container.querySelectorAll("[data-story]")];
  expect(bands.map((b) => b.getAttribute("data-story"))).toEqual(["N10", "N2", "N1"]);
  expect(bands.map((b) => b.getAttribute("data-level"))).toEqual(["ok", "warn", "fail"]);
  fireEvent.click(bands[2]);
  expect(onSelect).toHaveBeenCalledWith(0); // N1's governing combination is row 0 (D/C 1.59)
});
