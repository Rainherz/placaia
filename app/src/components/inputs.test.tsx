import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Engineering inputs take the engineer's exact values (R = 4.86, hm = 37.25, δu = 3.93):
// a coarse HTML step would make the browser reject them.
describe("engineering number inputs", () => {
  for (const file of ["ShearPanel.tsx", "BoundaryPanel.tsx"]) {
    it(`${file} accepts any decimal for R, hm and δu`, () => {
      const src = readFileSync(resolve(process.cwd(), "src/components", file), "utf8");
      const steps = [...src.matchAll(/step="([^"]+)"[^>]*value=\{(\w+)\}/g)].map((m) => [m[2], m[1]]);
      for (const [field, step] of steps) {
        if (field !== "layers") expect(step, field).toBe("any");
      }
      expect(steps.length).toBeGreaterThan(0);
    });
  }
});
