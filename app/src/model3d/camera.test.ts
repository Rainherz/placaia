import { describe, expect, it } from "vitest";
import { MAX_DISTANCE, MAX_PITCH, MIN_DISTANCE, eyePosition, fitCamera, orbit, pan, project, zoom, type Camera, type Viewport } from "./camera";

const view: Viewport = { width: 800, height: 600 };
const cam = (over: Partial<Camera> = {}): Camera => ({ yaw: 0.6, pitch: 0.5, distance: 20, target: [1, 2, 3], ...over });

describe("camera projection", () => {
  it("puts the orbit target at the centre of the viewport", () => {
    const p = project(cam(), [1, 2, 3], view)!;
    expect(p.x).toBeCloseTo(400, 6);
    expect(p.y).toBeCloseTo(300, 6);
    expect(p.depth).toBeCloseTo(20, 6);
  });

  it("looks at the target from the eye position", () => {
    const c = cam();
    const eye = eyePosition(c);
    expect(Math.hypot(eye[0] - 1, eye[1] - 2, eye[2] - 3)).toBeCloseTo(20, 6);
    expect(eye[2]).toBeGreaterThan(3); // positive pitch: above the target
  });

  it("draws higher points higher on screen (z is up)", () => {
    const c = cam();
    const low = project(c, [1, 2, 3], view)!;
    const high = project(c, [1, 2, 6], view)!;
    expect(high.y).toBeLessThan(low.y);
    expect(high.x).toBeCloseTo(low.x, 6);
  });

  it("makes farther points smaller", () => {
    const c = cam({ yaw: 0, pitch: 0 }); // eye on +x looking toward -x
    const near = project(c, [5, -1, 3], view)!;
    const far = project(c, [-5, -1, 3], view)!;
    expect(far.depth).toBeGreaterThan(near.depth);
    expect(Math.abs(far.x - 400)).toBeLessThan(Math.abs(near.x - 400));
  });

  it("drops points behind the eye", () => {
    const c = cam({ yaw: 0, pitch: 0 });
    expect(project(c, [100, 2, 3], view)).toBeNull();
  });
});

describe("camera controls", () => {
  it("orbits around the target keeping the distance", () => {
    const c = cam();
    const o = orbit(c, 50, -20);
    expect(o.yaw).not.toBe(c.yaw);
    expect(o.distance).toBe(c.distance);
    expect(o.target).toEqual(c.target);
    const eye = eyePosition(o);
    expect(Math.hypot(eye[0] - 1, eye[1] - 2, eye[2] - 3)).toBeCloseTo(20, 6);
  });

  it("keeps the pitch away from the poles", () => {
    expect(orbit(cam(), 0, 1e6).pitch).toBe(MAX_PITCH);
    expect(orbit(cam(), 0, -1e6).pitch).toBe(-MAX_PITCH);
  });

  it("zooms in and out within limits", () => {
    expect(zoom(cam(), -100).distance).toBeLessThan(20);
    expect(zoom(cam(), 100).distance).toBeGreaterThan(20);
    expect(zoom(cam(), -1e9).distance).toBeGreaterThan(0);
    expect(zoom(cam(), 1e9).distance).toBeLessThanOrEqual(MAX_DISTANCE);
    expect(zoom(cam(), -1e9).distance).toBeGreaterThanOrEqual(MIN_DISTANCE);
  });

  it("pans so the scene follows the cursor", () => {
    const c = cam();
    const before = project(c, c.target, view)!;
    const moved = pan(c, 40, -25, view);
    const after = project(moved, c.target, view)!;
    expect(after.x - before.x).toBeCloseTo(40, 4);
    expect(after.y - before.y).toBeCloseTo(-25, 4);
    expect(moved.distance).toBe(c.distance);
  });

  it("does not mutate the camera it is given", () => {
    const c = cam();
    const snapshot = JSON.stringify(c);
    orbit(c, 10, 10);
    pan(c, 10, 10, view);
    zoom(c, 10);
    expect(JSON.stringify(c)).toBe(snapshot);
  });
});

describe("fitCamera", () => {
  it("frames the whole building: every bounding-box corner lands inside the viewport", () => {
    const bounds = { min: [0, 0, 0] as [number, number, number], max: [30, 20, 45] as [number, number, number] };
    const c = fitCamera(bounds, view);
    expect(c.target).toEqual([15, 10, 22.5]);
    for (const x of [0, 30]) for (const y of [0, 20]) for (const z of [0, 45]) {
      const p = project(c, [x, y, z], view)!;
      expect(p).not.toBeNull();
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(view.width);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(view.height);
    }
  });

  it("copes with an empty building", () => {
    const c = fitCamera({ min: [0, 0, 0], max: [0, 0, 0] }, view);
    expect(c.distance).toBeGreaterThan(0);
  });
});
