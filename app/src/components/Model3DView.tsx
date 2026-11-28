import { useEffect, useMemo, useRef, useState } from "react";
import { fitCamera, orbit, pan, zoom, type Camera } from "../model3d/camera";
import { paint, type Ctx2D } from "../model3d/draw";
import { frame, pickGroup, REBAR_RGB, type Rgb, type Scene } from "../model3d/scene";
import { animationFactor, makeDeform, type Level } from "../model3d/sismo";
import type { Vec3 } from "../model3d/types";

const HEIGHT = 520;
const FALLBACK_WIDTH = 800; // before the first layout pass (and in jsdom)
const DRAG_THRESHOLD = 4; // px: less than this is a click, not a drag

const parseRgb = (css: string): Rgb | null => {
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(css);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/** Interactive 3D view (remount it with a new `key` to frame a new model or view): designed walls in translucent concrete with
 * visible rebar, plus the rest of the ETABS model in grey when the scene has it; own orbit camera on Canvas 2D.
 * Drag to orbit, Shift+drag or right button to pan, wheel to zoom, click a designed wall to select it. */
export function Model3DView({ scene: base, bounds, selected, onSelect, sismo }: {
  /** What to draw (see `buildScene`): layers and section cut are already applied. */
  scene: Scene;
  /** What the camera frames at first and when reset. */
  bounds: { min: Vec3; max: Vec3 };
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Seismic shape to draw over the building: story displacements, drawn scale and, when playing, the seconds of one oscillation. */
  sismo?: { levels: Level[]; scale: number; playing: boolean; period: number } | null;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  const view = useMemo(() => ({ width, height: HEIGHT }), [width]);
  const [camera, setCamera] = useState<Camera>(() => fitCamera(bounds, { width: FALLBACK_WIDTH, height: HEIGHT }));
  const drag = useRef<{ x: number; y: number; moved: number; pan: boolean } | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(320, Math.round(el.clientWidth || FALLBACK_WIDTH)));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Static: the maximum shape. Playing: it oscillates sinusoidally between the two extremes.
  const [phase, setPhase] = useState(1);
  const playing = !!sismo?.playing, period = sismo?.period ?? 0;
  useEffect(() => {
    if (!playing || typeof requestAnimationFrame !== "function") { setPhase(1); return; }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => { setPhase(animationFactor((now - t0) / 1000, period)); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, period]);
  const levels = sismo?.levels, scale = sismo?.scale ?? 0;
  const scene = useMemo(() => (levels && levels.length > 0 ? { ...base, deform: makeDeform(levels, scale * phase) } : base), [base, levels, scale, phase]);
  const items = useMemo(() => frame(scene, camera, view, selected), [scene, camera, view, selected]);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext?.("2d") as (CanvasRenderingContext2D & Ctx2D) | null | undefined;
    if (!el || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(view.width * dpr);
    el.height = Math.round(view.height * dpr);
    ctx.setTransform?.(dpr, 0, 0, dpr, 0, 0);
    paint(ctx, items, view, { rebar: parseRgb(getComputedStyle(el).color) ?? REBAR_RGB });
  }, [items, view]);

  // A non-passive listener: the page must not scroll while the wheel zooms the model.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => { e.preventDefault(); setCamera((c) => zoom(c, e.deltaY)); };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current?.getBoundingClientRect();
    return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) };
  };

  return (
    <div className="m3d-view" ref={wrap}>
      <canvas
        ref={canvas}
        className="m3d-canvas"
        style={{ width: "100%", height: HEIGHT }}
        tabIndex={0}
        role="img"
        aria-label="Vista 3D del edificio y de las placas diseñadas. Arrastra para girar, Mayús y arrastrar para desplazar, la rueda para acercar. Usa la lista de placas para elegir una con el teclado."
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY, moved: 0, pan: e.button === 2 || e.shiftKey };
          e.currentTarget.setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const dx = e.clientX - d.x, dy = e.clientY - d.y;
          d.x = e.clientX; d.y = e.clientY; d.moved += Math.abs(dx) + Math.abs(dy);
          setCamera((c) => (d.pan ? pan(c, dx, dy, view) : orbit(c, dx, dy)));
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (d && d.moved < DRAG_THRESHOLD) {
            const p = local(e);
            onSelect(pickGroup(scene, camera, view, p.x, p.y));
          }
        }}
        onKeyDown={(e) => {
          const step = 12;
          const keys: Record<string, () => void> = {
            ArrowLeft: () => setCamera((c) => orbit(c, -step, 0)), ArrowRight: () => setCamera((c) => orbit(c, step, 0)),
            ArrowUp: () => setCamera((c) => orbit(c, 0, -step)), ArrowDown: () => setCamera((c) => orbit(c, 0, step)),
            "+": () => setCamera((c) => zoom(c, -120)), "-": () => setCamera((c) => zoom(c, 120)),
          };
          if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
        }}
      />
      <button type="button" className="link m3d-reset" onClick={() => setCamera(fitCamera(bounds, view))}>Restablecer vista</button>
    </div>
  );
}
