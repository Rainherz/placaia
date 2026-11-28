import { describe, expect, it } from "vitest";
import { cutAt, cutLabel } from "./levels";

const stories = [{ name: "N1", z_bottom: 0, z_top: 3 }, { name: "N2", z_bottom: 3, z_top: 6 }, { name: "N3", z_bottom: 6, z_top: 9 }];

describe("section cut levels", () => {
  it("cuts at the top of the chosen story and shows everything at the last one", () => {
    expect(cutAt(stories, 0)).toBe(3);
    expect(cutAt(stories, 1)).toBe(6);
    expect(cutAt(stories, 2)).toBeNull();
    expect(cutAt([], 0)).toBeNull();
  });

  it("describes the cut for the engineer", () => {
    expect(cutLabel(stories, 1)).toBe("Hasta N2 · z = 6.00 m");
    expect(cutLabel(stories, 2)).toBe("Todos los pisos (hasta N3)");
  });
});
