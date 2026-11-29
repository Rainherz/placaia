import { describe, expect, it } from "vitest";
import SAMPLE from "./__fixtures__/edificio_muestra.ifc?raw";
import { frame } from "./scene";
import { fitCamera } from "./camera";
import { ifcElementCount, ifcScene, ifcStories, parseStep, readIfc } from "./ifcRead";

// Written by tests/make_ifc_fixture.py with the repo's own IFC writer: 2 storeys, 2 walls (I-shaped outline) with 3 bars each,
// one rotated column, one beam, one slab.

const near = (a: number, b: number, tol = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(tol);

describe("parseStep", () => {
  it("reads strings with quotes and semicolons, numbers with exponent, refs, enums, lists, $ and *", () => {
    const { entities } = parseStep("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=IFCFOO('a;b''c',1.5E-3,-2,#7,.T.,$,*,(1,(2,3)),IFCLABEL('x'));\n#2=IFCBAR();\nENDSEC;\nEND-ISO-10303-21;");
    expect(entities.get(1)?.args).toEqual(["a;b'c", 0.0015, -2, { ref: 7 }, { enumVal: "T" }, null, { star: true }, [1, [2, 3]], { type: "IFCLABEL", args: ["x"] }]);
    expect(entities.get(2)?.args).toEqual([]);
  });

  it("drops damaged statements and complex entities without throwing", () => {
    const r = parseStep("DATA;\n#1=IFCFOO(1,;\n#2=(IFCA()IFCB());\n#3=IFCOK(1);\nENDSEC;");
    expect([...r.entities.keys()]).toEqual([3]);
    expect(r.skipped).toBe(2);
  });
});

describe("readIfc on the sample written by PlacaIA", () => {
  const m = readIfc(SAMPLE);

  it("counts every kind of element and the storeys", () => {
    expect(m.counts).toEqual({ wall: 2, column: 1, beam: 1, slab: 1, bar: 6, storey: 2 });
    expect(ifcElementCount(m)).toBe(5);
    expect(m.looseBars).toBe(0);
    expect(m.unsupported.total).toBe(0);
  });

  it("reads the storeys with their elevation, lowest first", () => {
    expect(m.storeys).toEqual([{ name: "Piso 1", elevation: 0 }, { name: "Piso 2", elevation: 3 }]);
    expect(ifcStories(m).map((s) => [s.name, s.z_bottom, s.z_top])).toEqual([["Piso 1", 0, 3], ["Piso 2", 3, 6]]);
  });

  it("puts a wall in world coordinates, through the storey placement chain", () => {
    const upper = m.elements.find((e) => e.name === "P1-Piso 2")!;
    const lower = m.elements.find((e) => e.name === "P1-Piso 1")!;
    const box = (e: typeof lower) => ({
      x: [Math.min(...e.outline.map((p) => p[0])), Math.max(...e.outline.map((p) => p[0]))],
      y: [Math.min(...e.outline.map((p) => p[1])), Math.max(...e.outline.map((p) => p[1]))],
    });
    expect(box(lower)).toEqual({ x: [2, 4], y: [1, 3] });
    expect(box(upper)).toEqual({ x: [2, 4], y: [1, 3] });
    expect(lower.outline).toHaveLength(12);
    expect([lower.z0, lower.z1]).toEqual([0, 3]);
    expect([upper.z0, upper.z1]).toEqual([3, 6]); // placement z = 3 - 3, solid z = 3
    expect(upper.storey).toBe("Piso 2");
  });

  it("reads the PlacaIA_Grupo status and leaves the others without one", () => {
    expect(m.elements.filter((e) => e.kind === "wall").map((e) => [e.name, e.status])).toEqual([["P1-Piso 1", "revisar"], ["P1-Piso 2", "aprobado"]]);
    expect(m.elements.filter((e) => e.kind !== "wall").every((e) => e.status === null)).toBe(true);
  });

  it("attaches the aggregated bars to their wall as vertical segments in world metres", () => {
    const upper = m.elements.find((e) => e.name === "P1-Piso 2")!;
    expect(upper.bars).toHaveLength(3);
    const b = upper.bars.find((x) => x.name === "P1-Piso 2-L001")!;
    expect([b.x0, b.y0, b.z0, b.x1, b.y1, b.z1]).toEqual([2.1, 1.1, 3, 2.1, 1.1, 6]);
    near(b.diameter, 0.0191);
  });

  it("evaluates a rotated column and a horizontal beam", () => {
    const c = m.elements.find((e) => e.kind === "column")!;
    const cx = c.outline.reduce((s, p) => s + p[0], 0) / 4, cy = c.outline.reduce((s, p) => s + p[1], 0) / 4;
    near(cx, 6); near(cy, 0.5);
    near(Math.hypot(c.outline[1][0] - c.outline[0][0], c.outline[1][1] - c.outline[0][1]) + Math.hypot(c.outline[2][0] - c.outline[1][0], c.outline[2][1] - c.outline[1][1]), 1.0);
    expect([c.z0, c.z1]).toEqual([0, 3]);
    const beam = m.elements.find((e) => e.kind === "beam")!;
    const xs = beam.outline.map((p) => p[0]), ys = beam.outline.map((p) => p[1]);
    near(Math.min(...xs), 0); near(Math.max(...xs), 6);
    near(Math.max(...ys) - Math.min(...ys), 0.3); // b wide in plan
    near(beam.z0, 2.5); near(beam.z1, 3); // hangs h = 0.5 below the line at z = 3
    const slab = m.elements.find((e) => e.kind === "slab")!;
    near(slab.z0, 5.8); near(slab.z1, 6);
  });

  it("bounds the whole model", () => {
    expect(m.bounds.min[2]).toBe(0);
    near(m.bounds.max[2], 6);
    near(m.bounds.max[0], 6.2, 0.2);
  });
});

describe("ifcScene", () => {
  const m = readIfc(SAMPLE);

  it("draws designed walls as status prisms with their bars and the rest as grey context", () => {
    const s = ifcScene(m, null);
    expect(s.prisms.map((p) => p.group.status).sort()).toEqual(["aprobado", "revisar"]);
    expect(s.prisms[0].group.bars).toHaveLength(3);
    expect(s.context.map((c) => c.kind).sort()).toEqual(["beam", "column", "slab"]);
    expect(s.rebar).toBe(true);
  });

  it("cuts by storey and hides slabs and rebar on request", () => {
    const first = ifcScene(m, 3);
    expect(first.prisms).toHaveLength(1);
    expect(first.prisms[0].z1).toBe(3);
    expect(first.context.map((c) => c.kind).sort()).toEqual(["beam", "column"]);
    const bare = ifcScene(m, null, { rebar: false, slabs: false });
    expect(bare.rebar).toBe(false);
    expect(bare.context.some((c) => c.kind === "slab")).toBe(false);
  });

  it("is something the painter can draw", () => {
    const view = { width: 800, height: 520 };
    const items = frame(ifcScene(m, null), fitCamera(m.bounds, view), view, null);
    expect(items.length).toBeGreaterThan(10);
    expect(items.some((i) => i.layer === "bars")).toBe(true);
  });
});

describe("robustness", () => {
  it("counts products it does not draw and keeps going", () => {
    const text = SAMPLE.replace("ENDSEC;\nEND-ISO-10303-21;", "#900=IFCDOOR('g',$,'D1',$,$,#261,$,$,$,$,$);\n#901=IFCDOOR('g',$,'D2',$,$,#261,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;");
    const m = readIfc(text);
    expect(m.unsupported).toEqual({ total: 2, types: { IFCDOOR: 2 } });
    expect(m.counts.wall).toBe(2);
  });

  it("counts an element whose geometry it cannot evaluate", () => {
    const m = readIfc(SAMPLE.replace("IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#296)", "IFCCIRCLEPROFILEDEF(.AREA.,$,$,1.)"));
    expect(m.counts.slab).toBe(0);
    expect(m.unsupported.types["IFCSLAB (geometría)"]).toBe(1);
  });

  it("returns an empty model for text that is not IFC", () => {
    const m = readIfc("hola");
    expect(m.elements).toEqual([]);
    expect(m.counts.wall).toBe(0);
    expect(ifcScene(m, null).prisms).toEqual([]);
  });
});
