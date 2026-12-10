// AI assistant: Claude converses and proposes; every number comes from the Rust engine through
// the tools below. There is deliberately no tool to approve, and hm / δu come only from the
// engineer's inputs in the app, never from the model.
import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import type { EtabsBridge } from "./components/EtabsStep";
import { buildingActions, VIEW_TARGETS, type BuildingHost, type ViewTarget } from "./buildingAgent";
import {
  dcOf, type Analysis, type BiaxialReport, type BoundaryParams, type EndCheck, type EtabsImprovement, type Project, type ShearParams, type Sign, type SignRequest, type WallShear,
  type Proposal, type RedesignOptions, type Zone,
} from "./types";

export const MODEL = "claude-opus-5";

export interface ModelData { hm?: number; delta_u?: number }

export interface Engine {
  analyze: (sign: Sign) => Promise<Analysis>;
  alternative: (sign: Sign, replace: Record<string, string>) => Promise<Analysis>;
  shear: (sign: Sign, p: ShearParams) => Promise<WallShear>;
  boundary: (sign: Sign, p: BoundaryParams) => Promise<EndCheck[]>;
  biaxial: (sign: SignRequest) => Promise<BiaxialReport>;
}

export interface ToolEvent { name: string; input: unknown; ok: boolean; summary: string }

export interface AssistantContext {
  project: Project;
  sign: Sign;
  modelData: ModelData;
  engine: Engine;
  onTool: (e: ToolEvent) => void;
  /** The design made from the open ETABS model (the "Desde ETABS" step), when there is one. */
  etabs?: { current: EtabsBridge | null };
  /** Ask the engine for a layout proposal keeping `locked` zones; it shows up for the engineer to
   * accept or reject (the assistant never applies it). */
  proposeLayout?: (options: RedesignOptions) => Promise<Proposal>;
  /** Builds the calculation report from the engine's results and saves it; returns where and its text. */
  writeReport?: (notes: string | null) => Promise<{ saved: string | null; markdown: string }>;
}

export type Turn = { role: "user" | "assistant"; content: string };

const SIGN_TEXT: Record<Sign, string> = { as_exported: "como ETABS", inverted: "invertido" };
const SIGN_TITLE: Record<Sign, string> = { as_exported: "Como ETABS", inverted: "Invertido" };
const SIGN_REQUESTS: SignRequest[] = ["as_exported", "inverted", "both"];

const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits;
const dcText = (v: number | null) => (v === null ? "sin capacidad" : `D/C ${v.toFixed(2)}`);

/** Compact biaxial report for the model: verdicts, the governing rows and the articles with their
 * verification state. No capacities, raw moments or geometry leave the app. */
function biaxial(r: BiaxialReport) {
  return {
    signs: r.signs.map((s) => ({
      sign: s.sign,
      passes: s.passes,
      combinations: s.combinations,
      failures: s.failures,
      max_demand_capacity: s.max_demand_capacity === null ? null : round(s.max_demand_capacity, 2),
      governing: s.governing.map((g) => ({
        story: g.story, combo: g.combo, location: g.location, pu_t: round(g.pu, 1),
        dc: g.demand_capacity === null ? null : round(g.demand_capacity, 2), passes: g.inside,
      })),
      ...(s.max_demand_capacity === null
        ? { note: "Pu fuera del rango de diseño en alguna combinación: no hay capacidad y cuenta como no cumple." }
        : {}),
    })),
    articles: r.articles.map((a) => ({ code: a.code, verified: a.verified, reference: a.reference })),
    unverified_articles: r.articles.filter((a) => !a.verified).length,
  };
}

function flexure(a: Analysis) {
  const worst = [...a.checks]
    .sort((x, y) => dcOf(y) - dcOf(x))
    .slice(0, 5)
    .map((c) => ({ story: c.story, combo: c.combo, location: c.location, pu_t: Math.round(c.pu * 10) / 10, dc: Math.round(dcOf(c) * 100) / 100, passes: c.passes }));
  return {
    passes: a.summary.passes,
    combinations: a.summary.combinations,
    failures: a.summary.failures,
    max_demand_capacity: Math.round(a.summary.max_demand_capacity * 100) / 100,
    steel_area_cm2: Math.round(a.summary.steel_area * 10) / 10,
    rho: Math.round(a.summary.rho * 10000) / 10000,
    worst,
  };
}

/** Compact comparison of an improvement for the model: figures, what changed and what is the engineer's call.
 * No raw designs, layouts, geometry or file paths leave the app, and nothing here applies anything. */
function improvement(r: EtabsImprovement) {
  const all = [r.baseline, ...r.alternatives];
  const options = r.ranking.flatMap((id) => {
    const a = all.find((x) => x.id === id);
    return a ? [{
      id: a.id, label: a.label, current: a.kind === "baseline", rank: a.rank,
      steel_kg: round(a.steel_total_kg, 0), delta_steel_kg: round(a.delta_steel_kg, 1),
      max_dc: round(a.max_demand_capacity, 2), delta_dc: round(a.delta_max_demand_capacity, 2),
      shear_ok: a.shear_ok, complete: a.complete, changes: a.changes,
      requires_engineer_decision: a.requires_engineer_decision,
    }] : [];
  });
  const sc = r.section_change;
  const decisions = [
    ...(r.alternatives.some((a) => a.decision === "mua_criterion") ? ["Criterio de Mua (base o máximo en el piso base): lo elige el ingeniero; se muestran ambos."] : []),
    ...(sc ? ["Cambio de espesor del alma: es un cambio estructural del modelo que decide el ingeniero."] : []),
  ];
  return {
    pier: r.pier,
    options,
    suggested: r.suggested,
    decisions_for_the_engineer: decisions,
    structural_change: sc ? {
      found: sc.found, requires_engineer_decision: sc.requires_engineer_decision, applied: false,
      groups: sc.groups.map((g) => ({ stories: g.stories, failing_stories: g.failing_stories, current_thickness_cm: g.current_thickness_cm, needed_thickness_cm: g.needed_thickness_cm })),
    } : null,
    notes: r.notes,
    applied: false,
    note: "Nada se aplica: el ingeniero revisa la comparación en «Desde ETABS», usa la alternativa que decida y firma la aprobación.",
  };
}

/** Runs an engine call, reports it to the UI, and turns failures into text the model can explain. */
async function guarded(ctx: Pick<AssistantContext, "onTool">, name: string, input: unknown, call: () => Promise<{ data: unknown; summary: string }>) {
  try {
    const { data, summary } = await call();
    ctx.onTool({ name, input, ok: true, summary });
    return JSON.stringify(data);
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    ctx.onTool({ name, input, ok: false, summary: msg });
    return `ERROR: ${msg}`;
  }
}

const verdict = (passes: boolean, dc: number) => `${passes ? "cumple" : "no cumple"}, D/C ${dc.toFixed(2)}`;

export function buildTools(ctx: AssistantContext) {
  const stories = [...new Set(ctx.project.forces.map((f) => f.story))].sort();
  return [
    betaTool({
      name: "get_results",
      description: "Resultado actual de flexocompresión (E.060) de la placa cargada con la convención de signo elegida por el ingeniero: si cumple, D/C máximo y las combinaciones más exigidas.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      run: () => guarded(ctx, "get_results", {}, async () => {
        const f = flexure(await ctx.engine.analyze(ctx.sign));
        return { data: f, summary: verdict(f.passes, f.max_demand_capacity) };
      }),
    }),
    ...(ctx.writeReport ? [betaTool({
      name: "write_report",
      description: "Genera la memoria de cálculo de la placa (datos, flexocompresión, elementos de borde y corte si el ingeniero ya los verificó, cambios de armado y aprobación) con las cifras del motor y la abre en pantalla; el ingeniero la guarda con 'Guardar…'. Úsala cuando el ingeniero pida la memoria o el informe.",
      inputSchema: {
        type: "object",
        properties: {
          observations: {
            type: "string",
            description: "Observaciones breves para la sección 'Observaciones del asistente' (qué gobierna el diseño, qué falta verificar). Sin cifras nuevas: solo las que ya devolvió el motor.",
          },
        },
        additionalProperties: false,
      },
      run: (input) => guarded(ctx, "write_report", input, async () => {
        const r = await ctx.writeReport!(((input as { observations?: string }).observations ?? null));
        return {
          data: { saved: r.saved, report: r.markdown.slice(0, 6000) },
          summary: r.saved ? `memoria guardada: ${r.saved}` : "memoria abierta en pantalla",
        };
      }),
    })] : []),
    ...(ctx.proposeLayout ? [betaTool({
      name: "propose_layout",
      description: "Pide al motor una propuesta de armado: sube diámetros solo donde las cargas salen del diagrama y los baja donde sobra, sin tocar las zonas indicadas en keep_zones. La propuesta aparece en el panel para que el ingeniero la acepte o rechace; tú no la aplicas.",
      inputSchema: {
        type: "object",
        properties: {
          keep_zones: {
            type: "array",
            items: { type: "string", enum: ["low_end", "web", "high_end"] },
            description: "Zonas que el ingeniero quiere conservar tal cual: low_end = extremo izquierdo, web = alma, high_end = extremo derecho.",
          },
          core_length_cm: {
            type: "number",
            description: "Longitud (cm, desde el borde) para AMBOS núcleos, cuando el ingeniero pide uniformizarlos o fijar una longitud. Las barras dentro toman el diámetro del núcleo y las de fuera el del alma. No la inventes: usa la que pida el ingeniero o la longitud de borde que devolvió check_boundary_elements, y dilo.",
            minimum: 20,
          },
          core_length_low_cm: { type: "number", minimum: 20, description: "Longitud solo del núcleo izquierdo (cm), si el ingeniero las quiere distintas." },
          core_length_high_cm: { type: "number", minimum: 20, description: "Longitud solo del núcleo derecho (cm), si el ingeniero las quiere distintas." },
          core_min_bar: { type: "string", enum: ['5/8"', '3/4"', '1"'], description: "Diámetro mínimo que el ingeniero acepta en los núcleos; los núcleos con barras menores suben a este." },
          max_bar: { type: "string", enum: ['3/4"', '1"', '1 3/8"'], description: "Diámetro máximo que el ingeniero acepta en cualquier barra." },
        },
        additionalProperties: false,
      },
      run: (input) => guarded(ctx, "propose_layout", input, async () => {
        const keep = ((input.keep_zones ?? []) as Zone[]);
        const low = (input.core_length_low_cm ?? input.core_length_cm ?? null) as number | null;
        const high = (input.core_length_high_cm ?? input.core_length_cm ?? null) as number | null;
        const minBar = (input.core_min_bar ?? null) as string | null;
        const maxBar = (input.max_bar ?? null) as string | null;
        const p = await ctx.proposeLayout!({ locked: keep, core_length_low: low, core_length_high: high, core_min_size: minBar, max_size: maxBar });
        const { before, after } = p.revision;
        return {
          data: { revision: p.revision.id, kept: keep, before, after: { ...after, zones: undefined }, steps: p.revision.steps.steps.map((x) => ({ action: x.action, zone: x.zone, changes: x.changes, reason: x.reason })) },
          summary: `propuesta rev. ${p.revision.id}: As ${before.steel_area.toFixed(1)} → ${after.steel_area.toFixed(1)} cm², D/C ${after.max_demand_capacity.toFixed(2)}${keep.length ? `, sin tocar ${keep.join(", ")}` : ""}${low !== null || high !== null ? `, núcleos ${low ?? "–"} / ${high ?? "–"} cm` : ""}${minBar ? `, mín. Ø${minBar} en núcleos` : ""}${maxBar ? `, máx. Ø${maxBar}` : ""}`,
        };
      }),
    })] : []),
    betaTool({
      name: "check_alternative",
      description: "Verifica con el motor un armado alternativo cambiando diámetros de barras de la sección, por ejemplo {\"1\\\"\": \"3/4\\\"\"}. Devuelve si cumple, D/C y acero total. No modifica el diseño cargado.",
      inputSchema: {
        type: "object",
        properties: {
          replace_diameters: {
            type: "object",
            description: "Mapa diámetro actual → diámetro nuevo. Disponibles: 3/8\", 1/2\", 5/8\", 3/4\", 1\".",
            additionalProperties: { type: "string" },
          },
        },
        required: ["replace_diameters"],
        additionalProperties: false,
      },
      run: (input) => guarded(ctx, "check_alternative", input, async () => {
        const replace = input.replace_diameters as Record<string, string>;
        const f = flexure(await ctx.engine.alternative(ctx.sign, replace));
        return { data: f, summary: `${Object.entries(replace).map(([a, b]) => `${a}→${b}`).join(", ")}: ${verdict(f.passes, f.max_demand_capacity)}, As ${f.steel_area_cm2} cm²` };
      }),
    }),
    betaTool({
      name: "design_shear",
      description: "Diseño por corte en el plano (E.060) de un piso. Usa la altura hm que ingresó el ingeniero; si no la ingresó, devuelve un aviso para pedírsela.",
      inputSchema: {
        type: "object",
        properties: {
          story: { type: "string", enum: stories },
          r: { type: "number", description: "Coeficiente R. Por defecto 6." },
          bar: { type: "string", enum: ['3/8"', '1/2"', '5/8"', '3/4"', '1"'] },
          layers: { type: "integer", minimum: 1 },
        },
        required: ["story"],
        additionalProperties: false,
      },
      run: (input) => guarded(ctx, "design_shear", input, async () => {
        const hm = ctx.modelData.hm;
        if (!hm) throw new Error("Falta hm (altura total de la placa). Pide al ingeniero que la ingrese en la pestaña Corte; no la supongas.");
        const p: ShearParams = { story: input.story, hm, r: input.r ?? 6, bar: input.bar ?? '3/8"', layers: input.layers ?? 2 };
        const w = await ctx.engine.shear(ctx.sign, p);
        return {
          data: { params: p, governing: { combo: w.governing.combo, location: w.governing.location, v2: w.governing.v2 }, mn: w.mn, ...w.result },
          summary: `${p.story}: Vu ${w.result.vu.toFixed(1)} t, Ø${p.bar} × ${p.layers} @ ${w.result.spacing} cm`,
        };
      }),
    }),
    betaTool({
      name: "check_boundary_elements",
      description: "Verifica elementos de borde (E.060 21.9.7) en ambos extremos para un piso y ubicación. Usa δu y hm que ingresó el ingeniero; si faltan, devuelve un aviso para pedírselos.",
      inputSchema: {
        type: "object",
        properties: {
          story: { type: "string", enum: stories },
          location: { type: "string", enum: ["Bottom", "Top"] },
        },
        required: ["story", "location"],
        additionalProperties: false,
      },
      run: (input) => guarded(ctx, "check_boundary_elements", input, async () => {
        const { hm, delta_u } = ctx.modelData;
        if (!hm || !delta_u) throw new Error("Faltan δu y/o hm. Pide al ingeniero que los ingrese en la pestaña Elementos de borde; no los supongas.");
        const ends = await ctx.engine.boundary(ctx.sign, { story: input.story, location: input.location, delta_u, hm });
        const needs = ends.filter((e) => e.needs_by_displacement || e.needs_by_stress).length;
        return { data: ends, summary: `${input.story}: ${needs} de ${ends.length} extremos necesitan elemento de borde` };
      }),
    }),
    betaTool({
      name: "check_biaxial",
      description: "Verificación biaxial de flexocompresión (E.060 10.2) con el motor: eje neutro en cualquier dirección, D/C de cada combinación con su Pu. Devuelve por signo si cumple, D/C máximo y las 5 combinaciones más exigidas, más los artículos aplicados con su estado de verificación. sign=\"both\" evalúa las dos convenciones de signo y las reporta lado a lado; úsalo si el ingeniero no ha confirmado la convención. Si omites sign se usa el signo que eligió el ingeniero en la app.",
      inputSchema: {
        type: "object",
        properties: {
          sign: {
            type: "string",
            enum: SIGN_REQUESTS,
            description: "as_exported = momentos como ETABS; inverted = signo invertido; both = ambos lado a lado.",
          },
        },
        additionalProperties: false,
      },
      run: (input) => guarded(ctx, "check_biaxial", input, async () => {
        const sign: SignRequest = input.sign ?? ctx.sign; // never a sign the model picked on its own
        if (!SIGN_REQUESTS.includes(sign)) throw new Error(`Signo no válido: ${String(sign)}. Usa as_exported, inverted o both.`);
        const r = await ctx.engine.biaxial(sign);
        const data = biaxial(r);
        const parts = r.signs.map((s) => {
          const v = s.max_demand_capacity === null ? `no cumple, ${dcText(null)}` : verdict(s.passes, s.max_demand_capacity);
          return `${SIGN_TITLE[s.sign]} ${v}`;
        });
        const flag = data.unverified_articles > 0 ? ` · ${data.unverified_articles} artículos sin verificar` : "";
        return { data, summary: `Biaxial: ${parts.join(" · ")}${flag}` };
      }),
    }),
    betaTool({
      name: "improve_pier",
      description: "Busca con el motor cómo mejorar una placa ya diseñada desde ETABS: más grupos de pisos, grilla extendida de armados y ambos criterios de Mua lado a lado, además del espesor que haría falta si el corte supera la resistencia máxima. Devuelve solo la comparación compacta (acero, D/C, corte, qué cambia) ordenada por el motor. El criterio de Mua y el cambio de espesor los decide el ingeniero: preséntalos, nunca los recomiendes. Nunca aplica nada ni escribe en ETABS; tarda varios minutos.",
      inputSchema: {
        type: "object",
        properties: {
          pier: { type: "string", description: "Nombre de la placa tal como aparece en el diseño desde ETABS, por ejemplo P4." },
        },
        required: ["pier"],
        additionalProperties: false,
      },
      run: (input) => guarded(ctx, "improve_pier", input, async () => {
        const pier = String(input.pier ?? "").trim();
        if (!pier) throw new Error("Falta el nombre de la placa que se quiere mejorar: pregúntaselo al ingeniero; no lo supongas.");
        const bridge = ctx.etabs?.current;
        if (!bridge) throw new Error("No hay un diseño desde ETABS en esta sesión: el ingeniero debe diseñar la placa primero en «Desde ETABS».");
        const data = improvement(await bridge.improve(pier));
        const best = data.options.find((o) => o.id === data.suggested);
        const summary = best
          ? `${pier}: ${best.label}, ${best.delta_steel_kg > 0 ? "+" : ""}${best.delta_steel_kg} kg, D/C máx ${best.max_dc.toFixed(2)}`
          : `${pier}: ${data.options.length - 1} alternativas, ninguna sugerida sin decisión del ingeniero`;
        return { data, summary };
      }),
    }),
  ];
}

// ---- building level: the agent of the Inicio drives the whole design from chat ----

export interface BuildingContext { host: BuildingHost; onTool: (e: ToolEvent) => void }

export function buildBuildingTools(ctx: BuildingContext) {
  const a = buildingActions(ctx.host);
  const none = { type: "object", properties: {}, additionalProperties: false } as const;
  return [
    betaTool({
      name: "read_etabs",
      description: "Lee el modelo abierto en ETABS (solo lectura): nombre, si está analizado, placas, pisos, número de combinaciones, lo que el modelo sugiere (combinaciones y casos sísmicos) y los valores que ya tiene la pantalla de Inicio (R, factor de δu, criterio). Devuelve un resumen compacto. Úsala antes de diseñar si no sabes si el modelo está listo.",
      inputSchema: none,
      run: () => guarded(ctx, "read_etabs", {}, () => a.readEtabs()),
    }),
    betaTool({
      name: "design_building",
      description: "Diseña TODO el edificio con el motor y los valores actuales del Inicio (combinaciones, casos sísmicos, carpeta, R, regularidad y sótanos recordados). El resultado queda en pantalla. Devuelve por placa: si cumple, kg de acero, D/C máximo, armado en una línea y número de avisos, más el total. Tarda varios minutos. r, drift_factor, basements y criterio solo si el ingeniero los indicó: nunca los supongas.",
      inputSchema: {
        type: "object",
        properties: {
          r: { type: "number", minimum: 1, description: "Coeficiente de reducción sísmica R, solo si el ingeniero lo indicó." },
          drift_factor: { type: "number", exclusiveMinimum: 0, description: "Factor de δu (δu = factor × desplazamiento elástico), solo si el ingeniero lo indicó." },
          basements: { type: "integer", minimum: 0, description: "Número de pisos más bajos que son sótanos (0 si no hay), solo si el ingeniero lo indicó." },
          criterio: { type: "string", enum: ["ingeniero", "e060"], description: "Criterio de diseño; omítelo para mantener el del Inicio." },
        },
        additionalProperties: false,
      },
      run: (input) => guarded(ctx, "design_building", input, () => {
        const i = input as { r?: number; drift_factor?: number; basements?: number; criterio?: "ingeniero" | "e060" };
        return a.designBuilding({ r: i.r, drift_factor: i.drift_factor, basements: i.basements, criterio: i.criterio });
      }),
    }),
    betaTool({
      name: "improve_pier",
      description: "Busca con el motor cómo mejorar UNA placa del diseño del edificio: más grupos de pisos, grilla extendida de armados y ambos criterios de Mua lado a lado, además del espesor que haría falta si el corte supera la resistencia máxima. Devuelve solo la comparación compacta (acero, D/C, corte, qué cambia). El criterio de Mua y el cambio de espesor los decide el ingeniero: preséntalos, nunca los recomiendes. Nunca aplica nada ni escribe en ETABS; tarda varios minutos. Requiere design_building antes.",
      inputSchema: {
        type: "object",
        properties: { pier: { type: "string", description: "Nombre de la placa tal como aparece en el diseño, por ejemplo P4." } },
        required: ["pier"],
        additionalProperties: false,
      },
      run: (input) => guarded(ctx, "improve_pier", input, () => a.improvePier(String((input as { pier?: string }).pier ?? ""))),
    }),
    betaTool({
      name: "building_budget",
      description: "Presupuesto directo del edificio: kg de acero × precio + m³ de concreto × precio, con los precios de referencia de la app (acero S/ 4.10 por kg y concreto S/ 295 por m³ si el ingeniero no los cambió). Las cantidades salen del diseño del motor y la multiplicación la hace la app: tú solo la presentas. Requiere design_building antes.",
      inputSchema: none,
      run: () => guarded(ctx, "building_budget", {}, () => a.buildingBudget()),
    }),
    betaTool({
      name: "draw_autocad",
      description: "Dibuja en AutoCAD (o escribe un DXF si está cerrado) todos los grupos diseñados del edificio. SIEMPRE es un BORRADOR - SIN APROBAR: no hay ingeniero, CIP ni aprobación. Los planos aprobados los emite el ingeniero desde la app tras firmar; tú no puedes. Requiere design_building antes.",
      inputSchema: none,
      run: () => guarded(ctx, "draw_autocad", {}, () => a.drawAutocad()),
    }),
    betaTool({
      name: "open_view",
      description: "Abre en la app lo mismo que los botones del Inicio: edificio_3d (edificio completo en 3D), diagramas (diagramas de interacción de cada grupo), zapatas (programa de zapatas) o revit_ifc (exporta el IFC4 para Revit; el ingeniero elige dónde guardarlo). Todas salvo zapatas requieren design_building antes.",
      inputSchema: {
        type: "object",
        properties: { target: { type: "string", enum: VIEW_TARGETS } },
        required: ["target"],
        additionalProperties: false,
      },
      run: (input) => guarded(ctx, "open_view", input, () => a.openView((input as { target: ViewTarget }).target)),
    }),
    betaTool({
      name: "explain_wall",
      description: "Cifras compactas de UNA placa del diseño para explicarlas: por grupo de pisos si cumple flexión, biaxial y corte, D/C por signo, armado, acero, separación de estribos, longitud de borde necesaria, núcleos que fallan y avisos. Sin barras ni geometría. Requiere design_building antes.",
      inputSchema: {
        type: "object",
        properties: { pier: { type: "string", description: "Nombre de la placa, por ejemplo P4." } },
        required: ["pier"],
        additionalProperties: false,
      },
      run: (input) => guarded(ctx, "explain_wall", input, () => a.explainWall(String((input as { pier?: string }).pier ?? ""))),
    }),
  ];
}

export function buildingSystemPrompt(): string {
  return [
    "Eres el agente de diseño de PlacaIA para edificios con placas de concreto armado según la norma peruana E.060 (con E.030 para el sismo).",
    "Trabajas desde la pantalla de Inicio: el ingeniero te pide acciones sobre TODO el edificio y tú las ejecutas con herramientas. Respondes en español neutro, breve y técnico; el panel es angosto, usa markdown simple.",
    "Flujo de trabajo del edificio:",
    "1. read_etabs: ver si el modelo está abierto y analizado y qué valores tiene el Inicio.",
    "2. design_building: diseñar todo el edificio. Si R o el factor de δu faltan, pídeselos al ingeniero (una pregunta); nunca los inventes.",
    "3. explain_wall, improve_pier: explicar o mejorar la placa que pida el ingeniero (por ejemplo la más exigida, que sale de los D/C de design_building).",
    "4. building_budget: presupuesto de acero y concreto con los precios de referencia de la app.",
    "5. draw_autocad, open_view (edificio_3d, diagramas, zapatas, revit_ifc): dibujar y abrir vistas.",
    "Reglas:",
    "- Todo número que cites (D/C, kg, m³, soles, separaciones, longitudes) sale de las herramientas, que llaman al motor verificado. Nunca calcules ni estimes por tu cuenta, ni siquiera sumas o multiplicaciones: usa building_budget para costos.",
    "- No puedes aprobar ni firmar un diseño. La aprobación (nombre + CIP) es del ingeniero responsable en la app. Nada se escribe en ETABS ni se emiten planos aprobados desde el chat.",
    "- AutoCAD desde el chat siempre es un borrador: dilo en tu respuesta («BORRADOR - SIN APROBAR»). Los planos aprobados los emite el ingeniero tras firmar.",
    "- Si un diseño no cumple, presenta las placas que fallan con sus D/C y ofrece improve_pier; el criterio de Mua y el cambio de espesor los decide el ingeniero: preséntalos, nunca los recomiendes ni digas que se aplicaron.",
    "- Los artículos con verified=false se reportan como sin verificar. Los avisos del motor se mencionan, no se ocultan.",
    "- Si una herramienta devuelve ERROR, explica qué falta (por ejemplo «diseña primero» o «abre el modelo en ETABS») y propón el siguiente paso.",
    "- Llama solo a las herramientas necesarias; design_building e improve_pier tardan minutos, no las repitas sin motivo.",
  ].join("\n");
}

export function systemPrompt(project: Project, sign: Sign, data: ModelData) {
  const bars = new Map<string, number>();
  for (const b of project.wall.section.bars) bars.set(b.designation, (bars.get(b.designation) ?? 0) + 1);
  const layout = [...bars].map(([d, n]) => `${n} Ø${d}`).join(", ");
  return [
    "Eres el asistente de diseño de PlacaIA para placas de concreto armado según la norma peruana E.060.",
    "Respondes en español neutro, breve y técnico, a un ingeniero estructural.",
    "Reglas:",
    "- Nunca calcules capacidades, cuantías ni demandas por tu cuenta: usa siempre las herramientas, que llaman al motor de cálculo verificado.",
    "- No puedes aprobar ni firmar un diseño. La aprobación es decisión del ingeniero responsable.",
    "- El panel es angosto: responde breve, en markdown simple (negritas, listas cortas). Usa una tabla solo si compara pocas columnas.",
    "- La convención de signo de M, hm y δu los define el ingeniero desde su modelo. No los supongas; si faltan, pídelos.",
    "- Cuando propongas un armado alternativo, verifícalo antes con check_alternative y di si cumple y cuánto acero ahorra o agrega.",
    "- Si el ingeniero pide la memoria de cálculo, usa write_report: se abre en pantalla y él la guarda con 'Guardar…'; resume en pocas líneas qué contiene y qué falta verificar.",
    "- Si el ingeniero pide una propuesta de armado o un cambio a la propuesta (no tocar una zona, uniformizar o fijar la longitud de los núcleos, un diámetro mínimo en núcleos o un máximo), usa propose_layout: la propuesta aparece en el panel y en la vista principal para que él la acepte o rechace.",
    "- La verificación biaxial está disponible con check_biaxial (sign: as_exported, inverted o both); úsala siempre que el ingeniero pida biaxial.",
    "- Mientras el ingeniero no haya confirmado la convención de signo, puedes evaluar ambos signos con sign=both y reportarlos lado a lado; nunca elijas uno por tu cuenta.",
    "- Si el ingeniero pide mejorar una placa del diseño desde ETABS (por ejemplo «mejora la P4»), usa improve_pier con el nombre de la placa y resume la comparación: acero, D/C y corte frente al diseño actual. Es una búsqueda lenta.",
    "- El criterio de Mua y el cambio de espesor son decisión del ingeniero: preséntalos con sus cifras, nunca los recomiendes ni digas que se aplicaron. Nada se aplica por tu cuenta.",
    "- Todo número que cites sale solo de las herramientas. Los artículos de norma con verified=false se reportan como sin verificar.",
    "- Si una herramienta devuelve ERROR, explica qué falta o qué está mal.",
    "",
    `Placa ${project.name}: f'c ${project.wall.material.fc} kg/cm², fy ${project.wall.material.fy} kg/cm², ${layout}.`,
    `Combinaciones de ETABS: ${project.forces.length}. Convención de signo elegida por el ingeniero: ${SIGN_TEXT[sign]}.`,
    `hm: ${data.hm ? `${data.hm} m` : "no ingresado"}. δu: ${data.delta_u ? `${data.delta_u} cm` : "no ingresado"}.`,
  ].join("\n");
}

type ToolRunnerClient = Pick<Anthropic, "beta">;

/** One question. Earlier turns go back as plain text; tool results stay inside each turn. */
export async function ask({ client, history, question, ctx }: {
  client: ToolRunnerClient;
  history: Turn[];
  question: string;
  ctx: AssistantContext;
}): Promise<{ text: string; history: Turn[] }> {
  const final = await client.beta.messages.toolRunner({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: systemPrompt(ctx.project, ctx.sign, ctx.modelData),
    tools: buildTools(ctx),
    max_iterations: 8,
    messages: [...history, { role: "user", content: question }],
  });
  const text =
    final.stop_reason === "refusal"
      ? "El modelo no pudo responder esta consulta. Reformúlala o revisa los resultados directamente."
      : final.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim() || "(sin respuesta)";
  return { text, history: [...history, { role: "user", content: question }, { role: "assistant", content: text }] };
}

/** One question to the building agent: the same model and loop, the building tools and its own prompt. */
export async function askBuilding({ client, history, question, ctx }: {
  client: ToolRunnerClient;
  history: Turn[];
  question: string;
  ctx: BuildingContext;
}): Promise<{ text: string; history: Turn[] }> {
  const final = await client.beta.messages.toolRunner({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: buildingSystemPrompt(),
    tools: buildBuildingTools(ctx),
    max_iterations: 10,
    messages: [...history, { role: "user", content: question }],
  });
  const text =
    final.stop_reason === "refusal"
      ? "El modelo no pudo responder esta consulta. Reformúlala o usa los botones rápidos."
      : final.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim() || "(sin respuesta)";
  return { text, history: [...history, { role: "user", content: question }, { role: "assistant", content: text }] };
}

export function createClient(apiKey: string): ToolRunnerClient {
  // Desktop app: the key belongs to the engineer and stays on their machine.
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
}

/** Plain-language messages for API failures, by SDK error class. */
export function apiMessage(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return "La clave de API no es válida. Revísala con “Cambiar clave”.";
  if (e instanceof Anthropic.PermissionDeniedError) return "Tu clave no tiene acceso a este modelo.";
  if (e instanceof Anthropic.RateLimitError) return "Se alcanzó el límite de uso. Espera un momento y vuelve a preguntar.";
  if (e instanceof Anthropic.APIConnectionError) return "No hay conexión con Claude. Revisa tu internet.";
  if (e instanceof Anthropic.APIError) return `Claude devolvió un error (${e.status ?? "?"}). Intenta de nuevo.`;
  return e instanceof Error ? e.message : String(e);
}
