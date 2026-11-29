import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildPresentation, highlightsOf, MATERIAL_HEX, PRESENTATION_LABEL, type PresentationMaterial, type PresentationScene,
} from "../model3d/presentation";
import { statusColor } from "../model3d/scene";
import type { BuildingModel } from "../model3d/types";

/** What the three.js scene lets the buttons do once it is up. */
interface Controls {
  setRotate: (on: boolean) => void;
  setHighlight: (on: boolean) => void;
  /** PNG of the current frame as a data URL. */
  capture: () => string;
}

const pad = (n: number) => String(n).padStart(2, "0");
export const captureName = (d: Date) =>
  `vista_presentacion_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;

function download(dataUrl: string, name: string) {
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Plan (x, y) with z up -> three.js (x, z, -y) with y up. */
const toThree = (x: number, y: number, z: number): [number, number, number] => [x, z, -y];

/** Builds the three.js scene for the massing and starts rendering. Returns its controls and a cleanup. */
async function mount(host: HTMLElement, scene: PresentationScene, model: BuildingModel, initial: { rotate: boolean; highlight: boolean }) {
  const THREE = await import("three");
  const { OrbitControls } = await import("three/examples/jsm/controls/OrbitControls.js");
  const { mergeGeometries } = await import("three/examples/jsm/utils/BufferGeometryUtils.js");

  const renderer = new THREE.WebGLRenderer({ antialias: true }); // throws without WebGL
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  host.appendChild(renderer.domElement);
  renderer.domElement.className = "pv-canvas";

  const world = new THREE.Scene();
  const disposables: { dispose(): void }[] = [];
  const track = <T extends { dispose(): void }>(o: T): T => { disposables.push(o); return o; };

  // Sky: vertical gradient; the fog takes the horizon colour so the ground fades into it.
  const sky = document.createElement("canvas");
  sky.width = 2; sky.height = 256;
  const g = sky.getContext("2d");
  if (g) {
    const grad = g.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, "#5f8fc4"); grad.addColorStop(0.55, "#a9c9e4"); grad.addColorStop(1, "#e4ecf1");
    g.fillStyle = grad; g.fillRect(0, 0, 2, 256);
  }
  const skyTex = track(new THREE.CanvasTexture(sky));
  skyTex.colorSpace = THREE.SRGBColorSpace;
  world.background = skyTex;

  const { min, max } = scene.bounds;
  const c = toThree((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  const center = new THREE.Vector3(...c);
  const size = new THREE.Vector3(max[0] - min[0], max[2] - min[2], max[1] - min[1]);
  const radius = Math.max(size.length() / 2, 1);
  const groundY = scene.groundZ;
  world.fog = new THREE.Fog(0xdde8ef, radius * 5, radius * 16);

  // Ground
  const ground = new THREE.Mesh(
    track(new THREE.CircleGeometry(radius * 14, 64)).rotateX(-Math.PI / 2),
    track(new THREE.MeshStandardMaterial({ color: 0x9ba593, roughness: 1 })),
  );
  ground.position.set(center.x, groundY - 0.02, center.z);
  ground.receiveShadow = true;
  world.add(ground);

  // Light: sky/ground bounce plus a sun with soft shadows framed on the building.
  world.add(new THREE.HemisphereLight(0xcfe2f3, 0x7d7a6e, 1.15));
  const sun = new THREE.DirectionalLight(0xfff1dd, 2.6);
  sun.position.copy(center).add(new THREE.Vector3(0.9, 1.25, 0.75).multiplyScalar(radius * 2.2));
  sun.target.position.copy(center);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const cam = sun.shadow.camera;
  cam.left = -radius * 1.5; cam.right = radius * 1.5; cam.top = radius * 1.5; cam.bottom = -radius * 1.5;
  cam.near = 1; cam.far = radius * 7;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 3;
  world.add(sun, sun.target);

  // Geometry: one merged mesh per material.
  const extrude = (outline: [number, number][], z0: number, z1: number) => {
    const shape = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
    const geo = new THREE.ExtrudeGeometry(shape, { depth: z1 - z0, bevelEnabled: false });
    geo.translate(0, 0, z0);
    geo.rotateX(-Math.PI / 2); // (x, y, z) -> (x, z, -y)
    return geo;
  };
  const materials: Record<PresentationMaterial, InstanceType<typeof THREE.MeshStandardMaterial>> = {
    concrete: track(new THREE.MeshStandardMaterial({ color: MATERIAL_HEX.concrete, roughness: 0.92, metalness: 0 })),
    floor: track(new THREE.MeshStandardMaterial({ color: MATERIAL_HEX.floor, roughness: 0.7 })),
    glass: track(new THREE.MeshStandardMaterial({
      color: MATERIAL_HEX.glass, roughness: 0.08, metalness: 0.55, transparent: true, opacity: 0.4, depthWrite: false,
    })),
    spandrel: track(new THREE.MeshStandardMaterial({ color: MATERIAL_HEX.spandrel, roughness: 0.45, metalness: 0.3 })),
    parapet: track(new THREE.MeshStandardMaterial({ color: MATERIAL_HEX.parapet, roughness: 0.9 })),
  };
  for (const key of Object.keys(materials) as PresentationMaterial[]) {
    const geos = scene.prisms.filter((p) => p.material === key).map((p) => extrude(p.outline, p.z0, p.z1));
    if (geos.length === 0) continue;
    const merged = mergeGeometries(geos, false);
    geos.forEach((geo) => geo.dispose());
    if (!merged) continue;
    const mesh = new THREE.Mesh(track(merged), materials[key]);
    const glassy = key === "glass";
    mesh.castShadow = !glassy;
    mesh.receiveShadow = !glassy;
    if (glassy) mesh.renderOrder = 2;
    world.add(mesh);
  }

  // Designed walls in their status colour, on demand.
  const highlight = new THREE.Group();
  highlight.visible = initial.highlight;
  const statusMaterials = new Map<string, InstanceType<typeof THREE.MeshStandardMaterial>>();
  for (const h of highlightsOf(model)) {
    let m = statusMaterials.get(h.status);
    if (!m) {
      const [r, gr, b] = statusColor(h.status);
      m = track(new THREE.MeshStandardMaterial({ color: new THREE.Color(r / 255, gr / 255, b / 255), roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      statusMaterials.set(h.status, m);
    }
    const mesh = new THREE.Mesh(track(extrude(h.outline, h.z0, h.z1)), m);
    mesh.castShadow = true;
    highlight.add(mesh);
  }
  world.add(highlight);

  // Camera: framed on the whole building.
  const fov = 38;
  const camera = new THREE.PerspectiveCamera(fov, 1, radius / 50, radius * 40);
  const dist = (radius / Math.sin((fov * Math.PI) / 360)) * 1.02;
  camera.position.copy(center).add(new THREE.Vector3(0.85, 0.55, 1.0).normalize().multiplyScalar(dist));
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(center);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI / 2 - 0.02; // never under the ground
  controls.minDistance = radius * 0.4;
  controls.maxDistance = radius * 6;
  controls.autoRotate = initial.rotate;
  controls.autoRotateSpeed = 0.7;
  controls.update();

  const size2 = () => {
    const w = host.clientWidth || 800, h = host.clientHeight || 520;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  size2();
  const ro = new ResizeObserver(size2);
  ro.observe(host);
  let frame = 0;
  const loop = () => { controls.update(); renderer.render(world, camera); frame = requestAnimationFrame(loop); };
  loop();

  const api: Controls = {
    setRotate: (on) => { controls.autoRotate = on; },
    setHighlight: (on) => { highlight.visible = on; },
    capture: () => { renderer.render(world, camera); return renderer.domElement.toDataURL("image/png"); },
  };
  const cleanup = () => {
    cancelAnimationFrame(frame);
    ro.disconnect();
    controls.dispose();
    disposables.forEach((d) => d.dispose());
    renderer.dispose();
    renderer.domElement.remove();
  };
  return { api, cleanup };
}

/** Presentable massing of the building, built only from the structural model (see `buildPresentation`): concrete structure,
 * floor finish, a curtain wall on the perimeter bays and a roof parapet. It never shows rooms, partitions or furniture. */
export function PresentationView({ model, onClose }: { model: BuildingModel; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const controls = useRef<Controls | null>(null);
  const [rotate, setRotate] = useState(true);
  const [highlight, setHighlight] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const initial = useRef({ rotate, highlight });
  const scene = useMemo(() => (model.context ? buildPresentation(model.context) : null), [model]);
  const designed = useMemo(() => highlightsOf(model).length, [model]);

  useEffect(() => {
    const el = host.current;
    if (!el || !scene || scene.prisms.length === 0) return;
    let cancelled = false;
    let cleanup = () => {};
    mount(el, scene, model, initial.current)
      .then((m) => {
        if (cancelled) { m.cleanup(); return; }
        controls.current = m.api;
        cleanup = m.cleanup;
      })
      .catch(() => { if (!cancelled) setError("La vista necesita WebGL, que este equipo no tiene disponible."); });
    return () => { cancelled = true; controls.current = null; cleanup(); };
  }, [scene, model]);

  useEffect(() => { controls.current?.setRotate(rotate); initial.current.rotate = rotate; }, [rotate]);
  useEffect(() => { controls.current?.setHighlight(highlight); initial.current.highlight = highlight; }, [highlight]);

  const capture = () => {
    const api = controls.current;
    if (!api) return;
    try {
      const name = captureName(new Date());
      download(api.capture(), name);
      setNotice(`Captura guardada: ${name}`);
    } catch {
      setNotice("No se pudo guardar la captura.");
    }
  };

  return (
    <section className="pv" aria-label="Vista Presentación">
      <div className="pv-bar">
        <button type="button" aria-pressed={rotate} onClick={() => setRotate((r) => !r)}>Rotar</button>
        <label className="m3d-toggle" title={designed === 0 ? "No hay placas diseñadas en esta carpeta" : "Colorea las placas diseñadas por su estado"}>
          <input type="checkbox" checked={highlight} disabled={designed === 0} onChange={(e) => setHighlight(e.target.checked)} /> Resaltar placas
        </label>
        <button type="button" disabled={!!error || !scene || scene.prisms.length === 0} onClick={capture}>Captura</button>
        <button type="button" className="primary" onClick={onClose}>Volver</button>
      </div>
      <div className="pv-stage">
        <div className="pv-host" ref={host} role="img" aria-label="Volumetría del edificio derivada de la estructura" />
        <p className="pv-label">{PRESENTATION_LABEL}</p>
        {(!scene || scene.prisms.length === 0) && <p className="note pv-empty">Carga la geometría de ETABS para ver la volumetría.</p>}
        {error && <p className="note pv-empty" role="alert">{error}</p>}
      </div>
      {notice && <p className="notice" role="status">{notice}</p>}
    </section>
  );
}
