// Orbit camera and perspective projection, no 3D library. World axes: x, y in plan, z up (metres).
// Everything here is pure: controls return a new camera.
import type { Vec3 } from "./types";

export interface Camera {
  /** Rotation around the vertical axis, rad. */
  yaw: number;
  /** Elevation above the horizon, rad (positive: looking down on the target). */
  pitch: number;
  /** Eye to target, m. */
  distance: number;
  target: Vec3;
}

export interface Viewport { width: number; height: number }
export interface Projected { x: number; y: number; /** Distance along the view direction; larger is farther. */ depth: number }

export const FOV = Math.PI / 4; // vertical field of view
export const MAX_PITCH = 1.5;
export const MIN_DISTANCE = 0.5;
export const MAX_DISTANCE = 1e5;
const NEAR = 0.05;
const ORBIT_SPEED = 0.008; // rad per pixel
const ZOOM_SPEED = 0.0015;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function eyePosition(c: Camera): Vec3 {
  const cp = Math.cos(c.pitch);
  return [c.target[0] + c.distance * cp * Math.cos(c.yaw), c.target[1] + c.distance * cp * Math.sin(c.yaw), c.target[2] + c.distance * Math.sin(c.pitch)];
}

/** Orthonormal view basis: right, up and forward (eye toward target). */
function basis(c: Camera): { eye: Vec3; right: Vec3; up: Vec3; forward: Vec3 } {
  const eye = eyePosition(c);
  const forward = unit(sub(c.target, eye));
  const right = unit(cross(forward, [0, 0, 1]));
  const up = cross(right, forward);
  return { eye, right, up, forward };
}

/** Screen position of a world point, or null when it is behind the eye. */
export function project(c: Camera, p: Vec3, view: Viewport): Projected | null {
  const { eye, right, up, forward } = basis(c);
  const rel = sub(p, eye);
  const depth = dot(rel, forward);
  if (depth <= NEAR) return null;
  const scale = view.height / 2 / Math.tan(FOV / 2) / depth;
  return { x: view.width / 2 + dot(rel, right) * scale, y: view.height / 2 - dot(rel, up) * scale, depth };
}

export function orbit(c: Camera, dxPx: number, dyPx: number): Camera {
  return { ...c, yaw: c.yaw - dxPx * ORBIT_SPEED, pitch: clamp(c.pitch + dyPx * ORBIT_SPEED, -MAX_PITCH, MAX_PITCH) };
}

/** `wheel` is the wheel delta: positive zooms out. */
export function zoom(c: Camera, wheel: number): Camera {
  return { ...c, distance: clamp(c.distance * Math.exp(wheel * ZOOM_SPEED), MIN_DISTANCE, MAX_DISTANCE) };
}

/** Drag the scene by (dx, dy) pixels: the target moves in the view plane. */
export function pan(c: Camera, dxPx: number, dyPx: number, view: Viewport): Camera {
  const { right, up } = basis(c);
  const metresPerPx = (2 * c.distance * Math.tan(FOV / 2)) / view.height;
  const t: Vec3 = [
    c.target[0] - right[0] * dxPx * metresPerPx + up[0] * dyPx * metresPerPx,
    c.target[1] - right[1] * dxPx * metresPerPx + up[1] * dyPx * metresPerPx,
    c.target[2] - right[2] * dxPx * metresPerPx + up[2] * dyPx * metresPerPx,
  ];
  return { ...c, target: t };
}

/** A three-quarter view that frames the whole bounding box. */
export function fitCamera(bounds: { min: Vec3; max: Vec3 }, view: Viewport): Camera {
  const target: Vec3 = [0, 1, 2].map((i) => (bounds.min[i] + bounds.max[i]) / 2) as Vec3;
  const radius = Math.max(1, Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]) / 2);
  const halfH = Math.atan(Math.tan(FOV / 2) * Math.min(1, view.width / Math.max(1, view.height)));
  return { yaw: 0.8, pitch: 0.45, distance: clamp((radius / Math.sin(halfH)) * 1.08, MIN_DISTANCE, MAX_DISTANCE), target };
}

/** Direction from a point to the eye is needed for back-face tests. */
export const toEye = (c: Camera, p: Vec3): Vec3 => sub(eyePosition(c), p);
