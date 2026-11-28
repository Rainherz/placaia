// Canvas 2D painter for the items `frame()` produces. Takes only the drawing calls it needs, so a test can record them.
import type { DrawItem, Rgb } from "./scene";
import { REBAR_RGB } from "./scene";

export interface Ctx2D {
  save(): void;
  restore(): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  fill(): void;
  stroke(): void;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  globalAlpha: number;
}

export interface Theme {
  /** Colour of rebar and core outlines; defaults to a dark steel grey (use the page's ink colour in dark mode). */
  rebar: Rgb;
}

const rgb = (c: Rgb) => `rgb(${c[0]},${c[1]},${c[2]})`;

export function paint(ctx: Ctx2D, items: DrawItem[], size: { width: number; height: number }, theme: Theme = { rebar: REBAR_RGB }): void {
  ctx.clearRect(0, 0, size.width, size.height);
  for (const it of items) {
    if (it.pts.length < 2) continue;
    const color = it.layer === "bars" || it.layer === "core" ? theme.rebar : it.color;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(it.pts[0].x, it.pts[0].y);
    for (const p of it.pts.slice(1)) ctx.lineTo(p.x, p.y);
    if (it.closed) ctx.closePath();
    if (it.kind === "face") {
      ctx.globalAlpha = it.alpha;
      ctx.fillStyle = rgb(color);
      ctx.fill();
    }
    ctx.globalAlpha = it.kind === "face" ? Math.min(1, it.alpha + 0.5) : it.alpha;
    ctx.strokeStyle = rgb(color);
    ctx.lineWidth = it.width;
    ctx.stroke();
    ctx.restore();
  }
}
