import { useEffect, useRef, useState } from "react";
import type { SectionState, Wall } from "../types";

/** One story of the wall in 3D: concrete, its bars and, for the selected combination, the neutral
 * axis plane and bars coloured by compression or tension. three.js loads only when this view opens. */
export function Wall3D({ wall, state = null, height = 300 }: { wall: Wall; state?: SectionState | null; height?: number }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cleanup = () => {};
    let cancelled = false;
    (async () => {
      const THREE = await import("three");
      const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
      const el = host.current;
      if (cancelled || !el) return;

      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); // throws without WebGL
      renderer.setPixelRatio(window.devicePixelRatio);
      el.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
      const ys = wall.polygon.map(([, y]) => y);
      const xs = wall.polygon.map(([x]) => x);
      const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      // CSiCOL (x thickness, y length) -> three (X along the wall, Y up, Z across)
      const at = (x: number, y: number) => ({ X: y - cy, Z: x - cx });

      const shape = new THREE.Shape(wall.polygon.map(([x, y]) => new THREE.Vector2(y - cy, -(x - cx))));
      const geo = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false });
      geo.rotateX(-Math.PI / 2); // extrusion goes up
      const concrete = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
        color: dark ? 0x8a949e : 0xb9bdb6, transparent: true, opacity: 0.22, depthWrite: false,
      }));
      scene.add(concrete);
      scene.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: dark ? 0xc9d0cc : 0x1b2430 })));

      const colour = (i: number) => {
        const s = state?.bars[i];
        if (!s) return 0xd2232a;
        return s.strain >= 0 ? 0x3d7fe0 : 0xe0353b;
      };
      wall.section.bars.forEach((b, i) => {
        const r = Math.max(0.6, Math.sqrt(b.area / Math.PI));
        const bar = new THREE.Mesh(new THREE.CylinderGeometry(r, r, height, 10), new THREE.MeshStandardMaterial({ color: colour(i) }));
        const p = at(b.x, b.y);
        bar.position.set(p.X, height / 2, p.Z);
        scene.add(bar);
      });

      const thick = Math.max(...xs) - Math.min(...xs);
      if (state) {
        const na = new THREE.Mesh(
          new THREE.PlaneGeometry(thick + 20, height + 20),
          new THREE.MeshBasicMaterial({ color: 0x3d7fe0, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false }),
        );
        na.rotation.y = Math.PI / 2;
        na.position.set(state.neutral_axis - cy, height / 2, 0);
        scene.add(na);
      }

      scene.add(new THREE.AmbientLight(0xffffff, 0.75));
      const sun = new THREE.DirectionalLight(0xffffff, 1.1);
      sun.position.set(300, 600, 400);
      scene.add(sun);

      const length = Math.max(...ys) - Math.min(...ys);
      const camera = new THREE.PerspectiveCamera(35, 1, 1, 20000);
      camera.position.set(length * 0.55, height * 1.6, length * 1.05);
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.set(0, height / 2, 0);
      controls.enableDamping = true;

      const size = () => {
        const w = el.clientWidth || 600, h = el.clientHeight || 300;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      size();
      const ro = new ResizeObserver(size);
      ro.observe(el);
      let frame = 0;
      const loop = () => { controls.update(); renderer.render(scene, camera); frame = requestAnimationFrame(loop); };
      loop();

      cleanup = () => {
        cancelAnimationFrame(frame);
        ro.disconnect();
        controls.dispose();
        scene.traverse((o) => {
          const m = o as { geometry?: { dispose(): void }; material?: { dispose(): void } };
          m.geometry?.dispose();
          m.material?.dispose();
        });
        renderer.dispose();
        renderer.domElement.remove();
      };
    })().catch(() => setError("La vista 3D necesita WebGL, que este equipo no tiene disponible."));
    return () => { cancelled = true; cleanup(); };
  }, [wall, state, height]);

  return (
    <div className="wall3d" ref={host} role="img" aria-label="Vista 3D de la placa con su refuerzo">
      {error && <p className="note">{error}</p>}
      {!error && <span className="wall3d-hint">Arrastra para rotar · rueda para acercar</span>}
    </div>
  );
}
