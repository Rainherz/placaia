// Building-level actions of the assistant. Every number comes from the engine's design result (the
// same `etabsDesign` the Inicio runs); this file only reads it, shrinks it to what a chat needs and does the
// one piece of arithmetic that is not structural: the budget (kg x price, m3 x price). The assistant never
// approves anything: AutoCAD from here is always a draft ("BORRADOR - SIN APROBAR").
import { budgetOf as priceQuantities, DEFAULT_PRECIOS, quantitiesOf } from "./budget";
import { avisosOf, layoutLine, maxDc, pierOk } from "./components/HomeStep";
import type { ToolEvent } from "./assistant";
import type { IfcExport } from "./model3d/types";
import type {
  AutocadOutcome, Criterio, EtabsDesign, EtabsDesignRequest, EtabsGroup, EtabsImproveRequest, EtabsImprovement, EtabsPier, EtabsStatus, Precios,
} from "./types";

// ---- what the Inicio exposes to the agent (a ref the HomeStep fills) ----

export interface HomeValues {
  r: number | null;
  /** 0.75 R (regular) or 0.85 R (irregular); null until R and the regularity are set. */
  driftFactor: number | null;
  regularity: "regular" | "irregular" | "";
  /** Lowest stories that are basements; null until the engineer chooses (0 is a choice). */
  basements: number | null;
  criterio: Criterio;
  combos: string[];
  seismic: string[];
  folder: string | null;
  /** Why the design cannot run now (null: it can). */
  blocker: string | null;
}

/** Values the engineer states in chat; anything omitted keeps the Inicio's current value. */
export interface DesignOverrides { r?: number; drift_factor?: number; basements?: number; criterio?: Criterio }

export interface Built { design: EtabsDesign; request: EtabsDesignRequest }
export type DesignOutcome = ({ ok: true } & Built) | { ok: false; error: string };

export interface HomeAgentBridge {
  /** Reads ETABS again on the Inicio and returns what it saw (null: not readable). */
  read: () => Promise<EtabsStatus | null>;
  status: () => EtabsStatus | null;
  values: () => HomeValues;
  /** The design on screen (run now or preloaded), if any. */
  current: () => Built | null;
  /** Runs the design with the Inicio's values (plus overrides) and shows it there. */
  run: (over?: DesignOverrides) => Promise<DesignOutcome>;
  /** Files already written next to the design on screen, and a way to record the ones the agent writes. */
  files: () => DesignFiles;
  setFiles: (patch: Partial<DesignFiles>) => void;
}

export interface DesignFiles { diagrams: string | null; ifc: string | null; dxf: string | null }
export const IFC_NAME = "edificio_completo.ifc";
const joinPath = (dir: string, name: string) => `${dir.replace(/[\\/]+$/, "")}${dir.includes("\\") ? "\\" : "/"}${name}`;

export type ViewTarget = "edificio_3d" | "diagramas" | "zapatas" | "revit_ifc";
export const VIEW_TARGETS: ViewTarget[] = ["edificio_3d", "diagramas", "zapatas", "revit_ifc"];

/** What the actions need from the app. */
export interface BuildingHost {
  readEtabs: () => Promise<{ status: EtabsStatus | null; values: HomeValues }>;
  values: () => HomeValues;
  current: () => Built | null;
  design: (over?: DesignOverrides) => Promise<DesignOutcome>;
  improve: (pier: string) => Promise<EtabsImprovement>;
  prices: () => Promise<Precios>;
  /** Unsigned draft of these section files; never the approved path. */
  drawDraft: (sections: string[]) => Promise<AutocadOutcome>;
  /** Opens what the Inicio's action buttons open; resolves to a line saying what happened. */
  view: (target: ViewTarget) => Promise<string>;
}

export interface HostDeps {
  bridge: () => HomeAgentBridge | null;
  engine: {
    autocadDrawDraft: (sections: string[]) => Promise<AutocadOutcome>;
    exportIfc: (dir: string, out: string, withContext?: boolean) => Promise<IfcExport>;
    diagrams: (dir: string) => Promise<string>;
    /** Open a file of the design folder with the system's program, or show it in the file manager. */
    openFile: (dir: string, path: string, reveal?: boolean) => Promise<void>;
    improve: (request: EtabsImproveRequest) => Promise<EtabsImprovement>;
  };
  show3D: (dir: string) => void;
  showZapatas: () => void;
  prices: () => Promise<Precios>;
}

const NEEDS_DESIGN = "Primero hay que diseñar el edificio: pídelo con design_building.";
const asText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function makeBuildingHost(d: HostDeps): BuildingHost {
  const home = () => {
    const h = d.bridge();
    if (!h) throw new Error("La pantalla de Inicio no está lista: vuelve a Inicio y repite.");
    return h;
  };
  const current = () => d.bridge()?.current() ?? null;
  const need = () => {
    const c = current();
    if (!c) throw new Error(NEEDS_DESIGN);
    return c;
  };
  return {
    readEtabs: async () => {
      const h = home();
      const status = await h.read();
      return { status, values: home().values() }; // the bridge is renewed when the screen updates
    },
    values: () => home().values(),
    current,
    design: (over) => home().run(over),
    improve: (pier) => {
      const c = need();
      if (!c.design.piers.some((p) => p.pier === pier)) {
        throw new Error(`La placa ${pier} no está en el diseño (placas: ${c.design.piers.map((p) => p.pier).join(", ") || "ninguna"}).`);
      }
      if (!(c.request.r >= 1) || !(c.request.drift_factor > 0)) throw new Error("Faltan R y/o el factor de δu para mejorar la placa: pídeselos al ingeniero y diseña de nuevo; no los supongas.");
      const out = c.request.out_dir.replace(/[\\/]+$/, "");
      // the same baseline the "Mejorar" button of «Desde ETABS» uses for a building design
      return d.engine.improve({ ...c.request, pier, baseline: `${out}/${pier}/resultado_design.json` });
    },
    prices: async () => { try { return await d.prices(); } catch { return DEFAULT_PRECIOS; } },
    drawDraft: (sections) => d.engine.autocadDrawDraft(sections),
    view: async (target) => {
      if (target === "zapatas") { d.showZapatas(); return "Abrí el programa de zapatas."; }
      const { request, design } = need();
      const dir = request.out_dir;
      if (target === "edificio_3d") { d.show3D(dir); return "Abrí el edificio en 3D."; }
      const h = home();
      if (target === "diagramas") { // the page already in the folder is opened as it is; it is written only when missing
        let page = h.files().diagrams;
        if (!page) { page = await d.engine.diagrams(dir); h.setFiles({ diagrams: page }); }
        await d.engine.openFile(dir, page);
        return `Abrí los diagramas de interacción de ${design.piers.length} placas.`;
      }
      const have = h.files().ifc; // revit_ifc: no save dialog, the IFC lives in the design folder
      if (have) { await d.engine.openFile(dir, have, true); return "Mostré el IFC ya generado en la carpeta del diseño."; }
      const out = joinPath(dir, IFC_NAME);
      let r;
      try { r = await d.engine.exportIfc(dir, out, true); } catch { r = await d.engine.exportIfc(dir, out); } // no ETABS geometry next to the design: only the walls
      const written = r.path || out;
      h.setFiles({ ifc: written });
      await d.engine.openFile(dir, written, true).catch(() => {});
      return `IFC guardado en la carpeta del diseño: ${r.walls} muros, ${r.bars} barras.`;
    },
  };
}

// ---- compact views for the model (no bars, vertices, geometry or file paths) ----

const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits;
const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const CAP = 40;

const groupWarnings = (g: EtabsGroup) => g.advertencias?.length ?? 0;
const pierWarnings = (p: EtabsPier) => p.groups.reduce((n, g) => n + groupWarnings(g), 0) + (p.advice ? 1 : 0);

/** D/C as the model sees it: a number, or null with `unbounded` when some Pu has no capacity (that fails). */
function dcView(dc: number | null) {
  return dc === null ? { max_dc: null, unbounded: false } : Number.isFinite(dc) ? { max_dc: round(dc, 2), unbounded: false } : { max_dc: null, unbounded: true };
}

export function wallSummary(p: EtabsPier) {
  return {
    pier: p.pier, ok: pierOk(p), kg: round(p.steel_total_kg, 0), ...dcView(maxDc(p)),
    layout: layoutLine(p), groups: p.groups.length, warnings: pierWarnings(p),
  };
}

/** The wall with the largest demand/capacity (an unbounded ratio counts as the largest); null for an empty design. */
export function mostDemanded(d: EtabsDesign): EtabsPier | null {
  let best: EtabsPier | null = null;
  let bestDc = -1;
  for (const p of d.piers) {
    const dc = maxDc(p);
    const v = dc === null ? -1 : dc;
    if (best === null || v > bestDc) { best = p; bestDc = v; }
  }
  return best;
}

export function designSummary(b: Built) {
  const { design: d } = b;
  const walls = d.piers.map(wallSummary);
  const hardest = mostDemanded(d);
  return {
    walls_total: walls.length,
    walls_ok: walls.filter((w) => w.ok).length,
    steel_total_kg: round(d.steel_total_kg, 0),
    complete: d.complete,
    warnings: avisosOf(d).length,
    skipped: Object.keys(d.skipped),
    most_demanded: hardest?.pier ?? null,
    used: { r: b.request.r, drift_factor: b.request.drift_factor, basements: b.request.basements ?? 0, criterio: b.request.criterio ?? "ingeniero", combos: b.request.combos.length, seismic: b.request.seismic },
    walls: walls.slice(0, CAP),
    ...(walls.length > CAP ? { more_walls: walls.length - CAP } : {}),
    approved: false,
    note: "Diseño del motor, sin aprobar: la aprobación (nombre + CIP) la firma el ingeniero en la app.",
  };
}

/** One wall's numbers for the model to explain: per group the verdicts, D/C, layout, shear and boundary need. */
export function wallDetail(p: EtabsPier) {
  return {
    ...wallSummary(p),
    hm_m: p.hm_m, delta_u_cm: p.delta_u_cm === null ? null : round(p.delta_u_cm, 1), seismic_case: p.seismic_case,
    infeasible_stories: p.infeasible_stories, advice: p.advice,
    groups: p.groups.map((g) => {
      const spacings = g.shear.map((s) => s.spacing);
      const tightest = g.shear.length ? g.shear.reduce((a, s) => (s.spacing < a.spacing ? s : a)) : null;
      return {
        stories: g.stories, title: g.title, found: g.found, reason: g.reason,
        flexure_ok: g.flexure_ok, biaxial_ok: g.biaxial_ok, shear_ok: g.shear_ok,
        max_dc: Object.fromEntries(Object.entries(g.max_demand_capacity).map(([s, v]) => [s, v == null ? null : round(v, 2)])),
        biaxial_dc: Object.fromEntries(Object.entries(g.biaxial_demand_capacity).map(([s, v]) => [s, v == null ? null : round(v, 2)])),
        layout: g.layout ? { core: `${g.layout.core_bar}@${g.layout.core_spacing}`, core_length_cm: g.layout.core_length, web: `${g.layout.web_bar}@${g.layout.web_spacing}` } : null,
        steel_kg: g.steel ? round(g.steel.total_kg, 0) : null,
        shear: { stories: g.shear.length, failing: g.shear.filter((s) => !s.ok).length, tightest: tightest ? `${tightest.bar}@${tightest.spacing}` : null, min_spacing_cm: spacings.length ? Math.min(...spacings) : null },
        boundary_needed_cm: g.boundary_needed_cm, cores_failing: g.cores_failing_hx.length,
        warnings: (g.advertencias ?? []).slice(0, 3).map((a) => a.mensaje),
      };
    }),
  };
}

/** The improvement search, shrunk: figures and what changes; nothing applied. */
export function improvementSummary(r: EtabsImprovement) {
  const all = [r.baseline, ...r.alternatives];
  const options = r.ranking.flatMap((id) => {
    const a = all.find((x) => x.id === id);
    return a ? [{
      id: a.id, label: a.label, current: a.kind === "baseline", rank: a.rank,
      steel_kg: round(a.steel_total_kg, 0), delta_steel_kg: round(a.delta_steel_kg, 1),
      max_dc: round(a.max_demand_capacity, 2), delta_dc: round(a.delta_max_demand_capacity, 2),
      shear_ok: a.shear_ok, complete: a.complete, changes: a.changes, requires_engineer_decision: a.requires_engineer_decision,
    }] : [];
  });
  const sc = r.section_change;
  return {
    pier: r.pier, options, suggested: r.suggested,
    decisions_for_the_engineer: [
      ...(r.alternatives.some((a) => a.decision === "mua_criterion") ? ["Criterio de Mua (base o máximo en el piso base): lo elige el ingeniero; se muestran ambos."] : []),
      ...(sc ? ["Cambio de espesor del alma: es un cambio estructural del modelo que decide el ingeniero."] : []),
    ],
    structural_change: sc ? { found: sc.found, requires_engineer_decision: sc.requires_engineer_decision, applied: false } : null,
    notes: r.notes, applied: false,
    note: "Nada se aplica: el ingeniero revisa la comparación, usa la alternativa que decida y firma la aprobación.",
  };
}

export function etabsSummary(status: EtabsStatus | null, v: HomeValues) {
  if (!status) return { open: false, note: "ETABS no está abierto o no se pudo leer el modelo." };
  const sg = status.suggested ?? null;
  return {
    open: true,
    model: baseName(status.model), version: status.version, analysed: status.analysed,
    piers: { count: status.piers.length, names: status.piers.slice(0, CAP) },
    stories: { count: status.stories.length, first: status.stories[0] ?? null, last: status.stories[status.stories.length - 1] ?? null },
    combos: status.combos.length,
    suggested: sg ? {
      combos: sg.combos.filter((c) => c.selected).map((c) => c.name).slice(0, CAP),
      seismic_cases: sg.seismic_cases.map((c) => c.name),
      out_folder: sg.out_dir ? baseName(sg.out_dir) : null,
      warnings: sg.warnings.slice(0, 5),
    } : null,
    home_values: {
      r: v.r, drift_factor: v.driftFactor, regularity: v.regularity || null, basements: v.basements, criterio: v.criterio, combos: v.combos.length, seismic: v.seismic, folder: v.folder ? baseName(v.folder) : null,
      ready: v.blocker === null, blocker: v.blocker,
    },
    note: "R, la regularidad (que fija el factor de δu) y el número de sótanos no salen del modelo: si faltan (null), pídeselos al ingeniero; no los supongas.",
  };
}

// ---- budget: the only arithmetic here, done in code, never by the model ----

export interface BudgetView {
  steel_kg: number; steel_cost: number;
  concrete_m3: number | null; concrete_cost: number | null;
  pump_cost: number; total: number;
  /** The engine reported no concrete volume for some group: the total leaves it out. */
  partial: boolean;
  prices: Precios; currency: "S/";
  note: string;
}

const money = (v: number) => Math.round(v * 100) / 100;

/** The Inicio's budget (budget.ts: one implementation) in the shape the chat shows. */
export function budgetView(design: EtabsDesign, prices: Precios): BudgetView {
  const q = quantitiesOf(design);
  const b = priceQuantities(q, prices);
  const found = design.piers.flatMap((p) => p.groups.filter((g) => g.found));
  const partial = q.concreteM3 === null || found.some((g) => typeof g.steel?.concrete_m3 !== "number");
  return {
    steel_kg: round(q.steelKg, 1), steel_cost: money(b.steel),
    concrete_m3: q.concreteM3 === null ? null : round(q.concreteM3, 2), concrete_cost: b.concrete === null ? null : money(b.concrete),
    pump_cost: money(b.pump), total: money(b.total), partial,
    prices: { acero: prices.acero, concreto: prices.concreto, bombeo: prices.bombeo, bombeo_on: prices.bombeo_on }, currency: "S/",
    note: partial
      ? "El motor no reportó el concreto de todos los grupos: el total incluye solo lo informado. Precios referenciales editables en la app."
      : "Costo directo de acero y concreto con los precios referenciales (editables en la app); no incluye encofrado ni mano de obra.",
  };
}

// ---- actions (shared by the model's tools and the chips that run without the model) ----

export interface ActionResult { data: unknown; summary: string }

const sectionsOf = (d: EtabsDesign) => [...new Set(d.piers.flatMap((p) => p.groups.filter((g) => g.found && g.section).map((g) => g.section as string)))];

export function buildingActions(host: BuildingHost) {
  const designText = (s: ReturnType<typeof designSummary>) =>
    `${s.walls_ok}/${s.walls_total} placas cumplen, ${s.steel_total_kg} kg de acero${s.warnings ? `, ${s.warnings} avisos` : ""}`;
  return {
    async readEtabs(): Promise<ActionResult> {
      const { status, values } = await host.readEtabs();
      const data = etabsSummary(status, values);
      return { data, summary: status ? `ETABS: ${baseName(status.model)} · ${status.analysed ? "analizado" : "sin analizar"} · ${status.piers.length} placas` : "ETABS no abierto" };
    },
    async designBuilding(over: DesignOverrides = {}): Promise<ActionResult> {
      const out = await host.design(over);
      if (!out.ok) throw new Error(out.error);
      const data = designSummary(out);
      return { data, summary: designText(data) };
    },
    async improvePier(pier: string): Promise<ActionResult> {
      const name = pier.trim();
      if (!name) throw new Error("Falta el nombre de la placa que se quiere mejorar: pregúntaselo al ingeniero; no lo supongas.");
      const data = improvementSummary(await host.improve(name));
      const best = data.options.find((o) => o.id === data.suggested);
      return {
        data,
        summary: best
          ? `${name}: ${best.label}, ${best.delta_steel_kg > 0 ? "+" : ""}${best.delta_steel_kg} kg, D/C máx ${best.max_dc.toFixed(2)}`
          : `${name}: ${Math.max(0, data.options.length - 1)} alternativas, ninguna sugerida sin decisión del ingeniero`,
      };
    },
    async buildingBudget(): Promise<ActionResult> {
      const c = host.current();
      if (!c) throw new Error(NEEDS_DESIGN);
      const b = budgetView(c.design, await host.prices());
      return { data: b, summary: `Presupuesto: S/ ${b.total.toLocaleString("es-PE")} (acero ${b.steel_kg} kg × ${b.prices.acero}${b.concrete_m3 !== null ? `, concreto ${b.concrete_m3} m³ × ${b.prices.concreto}` : ", sin concreto informado"})` };
    },
    async drawAutocad(): Promise<ActionResult> {
      const c = host.current();
      if (!c) throw new Error(NEEDS_DESIGN);
      const sections = sectionsOf(c.design);
      if (sections.length === 0) throw new Error("No hay grupos con armado para dibujar.");
      const o = await host.drawDraft(sections);
      return {
        data: { draft: true, label: "BORRADOR - SIN APROBAR", mode: o.mode, drawn: o.drawn, groups: sections.length, warning: o.warning, message: o.message },
        summary: `AutoCAD (BORRADOR - SIN APROBAR): ${o.message}`,
      };
    },
    async openView(target: ViewTarget): Promise<ActionResult> {
      if (!VIEW_TARGETS.includes(target)) throw new Error(`Vista no válida: ${String(target)}. Usa ${VIEW_TARGETS.join(", ")}.`);
      const message = await host.view(target);
      return { data: { target, message }, summary: message };
    },
    async explainWall(pier: string): Promise<ActionResult> {
      const c = host.current();
      if (!c) throw new Error(NEEDS_DESIGN);
      const p = c.design.piers.find((x) => x.pier.toLowerCase() === pier.trim().toLowerCase());
      if (!p) throw new Error(`La placa ${pier} no está en el diseño (placas: ${c.design.piers.map((x) => x.pier).join(", ") || "ninguna"}).`);
      const data = wallDetail(p);
      return { data, summary: `${p.pier}: ${data.ok ? "cumple" : "revisar"}, ${data.kg} kg${data.max_dc !== null ? `, D/C máx ${data.max_dc.toFixed(2)}` : ""}` };
    },
  };
}

// ---- quick actions of the Inicio ----

export type QuickId = "design" | "hardest" | "improve" | "budget" | "draw" | "view3d";
export const QUICK_ACTIONS: { id: QuickId; prompt: string }[] = [
  { id: "design", prompt: "Diseñá el edificio" },
  { id: "hardest", prompt: "¿Qué placa está más exigida?" },
  { id: "improve", prompt: "Mejorá la placa más cargada" },
  { id: "budget", prompt: "Presupuesto" },
  { id: "draw", prompt: "Dibujalo en AutoCAD" },
  { id: "view3d", prompt: "Mostrame el 3D" },
];

/** The chip a message is, if any (the chips send their own text). */
export const quickIdOf = (text: string): QuickId | null => QUICK_ACTIONS.find((q) => q.prompt === text.trim())?.id ?? null;

const fmt = (v: number, digits = 0) => v.toLocaleString("es-PE", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Runs a chip's deterministic action with no model and writes the answer in plain markdown. Failures come back as text. */
export async function runQuickAction(id: QuickId, host: BuildingHost, onTool: (e: ToolEvent) => void): Promise<string> {
  const a = buildingActions(host);
  const step = async (name: string, input: unknown, run: () => Promise<ActionResult>) => {
    try {
      const r = await run();
      onTool({ name, input, ok: true, summary: r.summary });
      return r;
    } catch (e) {
      onTool({ name, input, ok: false, summary: asText(e) });
      throw e;
    }
  };
  try {
    // The other chips need a design: run it first when the Inicio is ready for it.
    if (id !== "design" && !host.current()) await step("design_building", {}, () => a.designBuilding());
    switch (id) {
      case "design": {
        const r = await step("design_building", {}, () => a.designBuilding());
        const s = r.data as ReturnType<typeof designSummary>;
        const bad = s.walls.filter((w) => !w.ok).map((w) => w.pier);
        return `**Diseño listo:** ${s.walls_ok} de ${s.walls_total} placas cumplen, ${fmt(s.steel_total_kg)} kg de acero${s.warnings ? `, ${s.warnings} avisos` : ""}.` +
          (bad.length ? `\n\nRevisar: ${bad.join(", ")}.` : "") + (s.most_demanded ? `\n\nLa más exigida es **${s.most_demanded}**.` : "") +
          "\n\nEs un diseño sin aprobar: la firma la pone el ingeniero.";
      }
      case "hardest": {
        const c = host.current();
        if (!c) throw new Error(NEEDS_DESIGN);
        const p = mostDemanded(c.design);
        if (!p) throw new Error("El diseño no tiene placas.");
        const r = await step("explain_wall", { pier: p.pier }, () => a.explainWall(p.pier));
        const w = r.data as ReturnType<typeof wallDetail>;
        const dc = w.unbounded ? "sin capacidad en algún Pu" : w.max_dc !== null ? `D/C máx **${w.max_dc.toFixed(2)}**` : "sin D/C";
        return `La más exigida es **${w.pier}**: ${w.ok ? "cumple" : "revisar"}, ${dc}, ${fmt(w.kg)} kg, ${w.layout}.`;
      }
      case "improve": {
        const c = host.current();
        if (!c) throw new Error(NEEDS_DESIGN);
        const p = mostDemanded(c.design);
        if (!p) throw new Error("El diseño no tiene placas.");
        const r = await step("improve_pier", { pier: p.pier }, () => a.improvePier(p.pier));
        const m = r.data as ReturnType<typeof improvementSummary>;
        const rows = m.options.map((o) => `- ${o.current ? "Actual" : o.label}: ${fmt(o.steel_kg)} kg, D/C ${o.max_dc.toFixed(2)}${o.requires_engineer_decision ? " (decide el ingeniero)" : ""}`);
        return `**${p.pier}**, alternativas del motor (no se aplicó nada):\n\n${rows.join("\n")}`;
      }
      case "budget": {
        const r = await step("building_budget", {}, () => a.buildingBudget());
        const b = r.data as BudgetView;
        return `**Presupuesto:** S/ ${fmt(b.total, 2)}\n\n- Acero: ${fmt(b.steel_kg)} kg × S/ ${fmt(b.prices.acero, 2)} = S/ ${fmt(b.steel_cost, 2)}\n- Concreto: ${b.concrete_m3 === null ? "sin dato del motor" : `${fmt(b.concrete_m3, 2)} m³ × S/ ${fmt(b.prices.concreto, 2)} = S/ ${fmt(b.concrete_cost ?? 0, 2)}`}\n\n${b.note}`;
      }
      case "draw": {
        const r = await step("draw_autocad", {}, () => a.drawAutocad());
        return `**BORRADOR - SIN APROBAR.** ${(r.data as { message: string }).message}`;
      }
      case "view3d": {
        const r = await step("open_view", { target: "edificio_3d" }, () => a.openView("edificio_3d"));
        return r.summary;
      }
    }
  } catch (e) {
    return `No se pudo: ${asText(e)}`;
  }
}

/** Free text with no model configured: say what still works instead of guessing. */
export const NO_MODEL_HINT = "Sin clave de Claude solo funcionan los botones rápidos (diseñar, presupuesto, AutoCAD, 3D). Para conversar, agrega tu clave de API.";
