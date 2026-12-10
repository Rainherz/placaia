import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "./api";
import type { ModelData, ToolEvent, Turn } from "./assistant";
import { ApprovalStep } from "./components/ApprovalStep";
import { AssistantDrawer } from "./components/AssistantDrawer";
import { AssistantPanel } from "./components/AssistantPanel";
import { NO_MODEL_HINT, QUICK_ACTIONS, makeBuildingHost, quickIdOf, runQuickAction, type HomeAgentBridge } from "./buildingAgent";
import { buildReport, figureText } from "./report";
import { ReportView } from "./components/ReportView";
import { BiaxialPanel } from "./components/BiaxialPanel";
import { BoundaryPanel } from "./components/BoundaryPanel";
import { CombosTable } from "./components/CombosTable";
import { EtabsStep, type EtabsBridge, type EtabsEngine, type LiveEngine, type OpenTarget } from "./components/EtabsStep";
import { FilesStep, type Files } from "./components/FilesStep";
import { HomeStep, type HomeEngine } from "./components/HomeStep";
import { InteractionChart } from "./components/InteractionChart";
import { Model3DStep, type Model3DEngine, type OpenGroup } from "./components/Model3DStep";
import { readLastFolder, saveLastFolder } from "./model3d/views";
import { FORCES_EXTENSIONS, FORCES_LABEL, SECTION_EXTENSIONS, SECTION_LABEL, isForcesFile, isPlacaiaSection, isSectionFile } from "./files";
import { ArmadoDrawing } from "./components/ArmadoDrawing";
import { ProposalCard } from "./components/ProposalCard";
import { SectionView } from "./components/SectionView";
import { StoryElevation } from "./components/StoryElevation";
import { Wall3D } from "./components/Wall3D";
import { ShearPanel } from "./components/ShearPanel";
import { SignStep } from "./components/SignStep";
import { requiredLengths } from "./barStyle";
import { autoSignOf } from "./files";
import { Stepper, ToolTabs, type StepId, type ViewId } from "./components/Stepper";
import { ZapatasStep, type ZapatasEngine, type ZapatasPhase } from "./components/ZapatasStep";
import { TitleBlock } from "./components/TitleBlock";
import { dcOf, type EndCheck, type EndDetail, type WallShear, type Proposal, type Revision, type RedesignOptions, type SizeLimits, type Zone, type Analysis, type ApprovalRecord, type ApprovalRequest, type Axis, type BoundaryParams, type DesignHint, type Project, type ShearParams, type Sign } from "./types";
import "./App.css";

const SIGN_LABEL: Record<Sign, string> = { as_exported: "Como ETABS", inverted: "Invertido" };
type Check = "flexure" | "biaxial" | "shear" | "boundary";
const CHECKS: { id: Check; label: string }[] = [
  { id: "flexure", label: "Flexocompresión" },
  { id: "biaxial", label: "Biaxial" },
  { id: "shear", label: "Corte" },
  { id: "boundary", label: "Elementos de borde" },
];

const KEY_STORE = "placaia.anthropic-key";
const CHAT_STORE = "placaia.chat-open";
const TURNS_STORE = "placaia.turns.";
const BUILDING_CHAT = "building"; // the Inicio conversation, apart from the per-wall ones
/** Claude's side of a wall's conversation, kept with what the panel shows. */
const readTurns = (k: string | null): Turn[] => {
  if (!k) return [];
  try { return JSON.parse(localStorage.getItem(TURNS_STORE + k) ?? "[]") as Turn[]; } catch { return []; }
};
const writeTurns = (k: string | null, t: Turn[]) => {
  if (!k) return;
  try { if (t.length) localStorage.setItem(TURNS_STORE + k, JSON.stringify(t)); else localStorage.removeItem(TURNS_STORE + k); } catch { /* private mode */ }
};
const readChatOpen = () => { try { return localStorage.getItem(CHAT_STORE) === "1"; } catch { return false; } };
const lastFolderStore = (): Storage | null => { try { return localStorage; } catch { return null; } };
const readKey = () => { try { return localStorage.getItem(KEY_STORE) ?? ""; } catch { return ""; } };
const writeKey = (k: string) => { try { if (k) localStorage.setItem(KEY_STORE, k); else localStorage.removeItem(KEY_STORE); } catch { /* private mode */ } };


// Looked up at call time: the backend functions only exist in the desktop app.
const etabsEngine: EtabsEngine = {
  cliInfo: () => api.etabsCliInfo(),
  setCli: (path) => api.etabsCliSet(path),
  status: () => api.etabsStatus(),
  displacement: (pier, cases) => api.etabsDisplacement(pier, cases),
  design: (request) => api.etabsDesign(request),
  lastUsed: (model) => api.etabsLastUsed(model),
  saveLastUsed: (model, used) => api.etabsSaveLastUsed(model, used),
  improve: (request) => api.etabsImprove(request),
  pickFolder: () => api.pickFolder("Carpeta de salida del diseño"),
  approveGroups: (sign, request, sections) => api.approveGroups(sign, request, sections),
  autocadDraw: (items) => api.autocadDraw(items),
  autocadDrawDraft: (sections) => api.autocadDrawDraft(sections),
};

const liveEngine: LiveEngine = {
  listen: (onEvent) => api.liveListen(onEvent),
  start: (request) => api.liveStart(request),
  stop: () => api.liveStop(),
};

const model3dEngine: Model3DEngine = {
  load: (dir) => api.model3dLoad(dir),
  exportIfc: (dir, out, withContext) => api.model3dExportIfc(dir, out, withContext),
  loadContext: (dir, driftFactor) => api.model3dLoadContext(dir, driftFactor),
  pickFolder: (defaultPath) => api.pickFolder("Carpeta de salida del diseño", defaultPath),
  pickIfcPath: (name) => api.pickSavePath("Guardar IFC del edificio", name, "IFC", ["ifc"]),
  readIfc: (dir, path) => api.model3dReadIfc(dir, path),
  pickIfc: (dir) => api.model3dPickIfc(dir),
};

const zapatasEngine: ZapatasEngine = {
  config: () => api.zapatasConfig(),
  saveConfig: (url, dir) => api.zapatasSaveConfig(url, dir),
  status: (url) => api.zapatasStatus(url),
  start: () => api.zapatasStart(),
  openBrowser: (url) => api.zapatasOpenBrowser(url),
  pickFolder: () => api.pickFolder("Carpeta del proyecto de zapatas"),
};

const homeEngine: HomeEngine = {
  status: () => api.etabsStatus(),
  lastUsed: (model) => api.etabsLastUsed(model),
  saveLastUsed: (model, used) => api.etabsSaveLastUsed(model, used),
  design: (request) => api.etabsDesign(request),
  pickFolder: () => api.pickFolder("Carpeta de salida del diseño"),
  autocadDrawDraft: (sections) => api.autocadDrawDraft(sections),
  exportIfc: (dir, out, withContext) => api.model3dExportIfc(dir, out, withContext),
  diagrams: (dir) => api.etabsDiagrams(dir),
  savedDesign: () => api.savedDesignLoad((() => { const s = lastFolderStore(); return s ? readLastFolder(s) : null; })()),
  openFile: (dir, path, reveal) => api.openDesignFile(dir, path, reveal),
  precios: () => api.preciosGet(),
  savePrecios: (p) => api.preciosSet(p),
  loadWall: async (section, sign) => {
    const project = await api.openProject(section, null);
    return { wall: project.wall, analysis: await api.analyze(sign) };
  },
};

const HINT_NOTE = "Valores del diseño desde ETABS: hm del modelo y δu = factor × desplazamiento elástico. Puedes editarlos.";

/** `initialView`: the app opens on the home screen; the step-by-step flow lives under "Avanzado". */
export default function App({ initialView = "home" }: { initialView?: ViewId } = {}) {
  const [step, setStep] = useState<ViewId>(initialView);
  const [homeSeen, setHomeSeen] = useState(initialView === "home"); // the home reads ETABS as soon as it exists, so it only mounts once it is the start
  const [files, setFiles] = useState<Files>({ cdb: null, etabs: null });
  const [project, setProject] = useState<Project | null>(null);
  const [choice, setChoice] = useState<Sign | null>(null); // selected in step 2
  const [sign, setSign] = useState<Sign | null>(null); // confirmed; drives the analysis
  const [signAuto, setSignAuto] = useState(false); // set by the app, not chosen: sections built from ETABS are in the pier's local axes
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [axis, setAxis] = useState<Axis>("strong");
  const [picked, setPicked] = useState<number | null>(null); // combination shown in section and chart
  const [sectionView, setSectionView] = useState<"plan" | "3d" | "detail">("plan");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [locks, setLocks] = useState<Zone[]>([]); // zones the engineer asked the engine to keep
  const [coreLength, setCoreLength] = useState<number | null>(null); // equal core length asked (cm)
  const [sizes, setSizes] = useState<SizeLimits>({ min: null, max: null }); // bar sizes asked
  const [baseline, setBaseline] = useState<Analysis | null>(null); // analysis of the layout before the proposal
  const [showProposed, setShowProposed] = useState(true); // preview the pending proposal in the main view
  const [redesignBusy, setRedesignBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<Check>("flexure");
  const [etabsSeen, setEtabsSeen] = useState(false); // the ETABS step keeps its form and results once visited
  const [model3dSeen, setModel3dSeen] = useState(false); // so does the 3D model (camera, selection, cut)
  // The external footing program is started in the background and its frame mounted hidden as soon as the app opens (desktop
  // only), so the tab is instant and keeps its state.
  const [zapatasSeen, setZapatasSeen] = useState(api.desktop);
  const [zapatasPhase, setZapatasPhase] = useState<ZapatasPhase>("checking");
  // Output folder of the last design: this session's, else the one remembered, so "Modelo 3D" opens on it without browsing.
  const [etabsModel, setEtabsModel] = useState(""); // model open in ETABS, handed to the footing program
  const [designDir, setDesignDir] = useState<string | null>(() => { const s = lastFolderStore(); return s ? readLastFolder(s) : null; });
  const rememberDesignDir = (dir: string) => { setDesignDir(dir); const s = lastFolderStore(); if (s) saveLastFolder(s, dir); };
  const [hint, setHint] = useState<DesignHint | null>(null);
  const [example, setExample] = useState<{ shear: ShearParams; boundary: BoundaryParams } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState(readKey);
  const [modelData, setModelData] = useState<ModelData>({});
  const [chat, setChat] = useState<Turn[]>([]);
  const [chatOpen, setChatOpen] = useState(readChatOpen);
  const homeAgent = useRef<HomeAgentBridge | null>(null); // what the building agent may do on the Inicio
  const [buildingChatOpen, setBuildingChatOpen] = useState(false);
  const [buildingChat, setBuildingChat] = useState<Turn[]>(() => readTurns(BUILDING_CHAT));
  useEffect(() => { writeTurns(BUILDING_CHAT, buildingChat); }, [buildingChat]);
  const etabsBridge = useRef<EtabsBridge | null>(null); // lets the assistant ask for the improvement the "Mejorar" button runs
  const [approved, setApproved] = useState<ApprovalRecord | null>(null);
  const [report, setReport] = useState<{ markdown: string; saved: string | null } | null>(null);
  const [lastShear, setLastShear] = useState<WallShear | null>(null);
  const [lastBoundary, setLastBoundary] = useState<EndCheck[] | null>(null);
  const [history, setHistory] = useState<ApprovalRecord[]>([]);
  const toggleChat = () => setChatOpen((o) => {
    try { localStorage.setItem(CHAT_STORE, o ? "0" : "1"); } catch { /* private mode */ }
    return !o;
  });

  const reachable = useMemo(() => {
    const s = new Set<StepId>(["etabs", "files", "model3d"]);
    if (project) s.add("sign");
    if (project && sign) s.add("results");
    if (project && sign && analysis) s.add("approval");
    return s;
  }, [project, sign, analysis]);

  // A new project invalidates the confirmed sign and the verdict.
  const adopt = (p: Project, designed: DesignHint | null = null) => {
    setProject(p);
    setHint(designed);
    // A section built from ETABS is drawn in the pier's own axes (y = local 2): "Como ETABS" holds by construction.
    // CSiCOL sections stay the engineer's call.
    const auto = autoSignOf(p);
    setSign(auto);
    setChoice(auto);
    setSignAuto(auto !== null);
    setAnalysis(null);
    setPicked(null);
    setError(null);
    setCheck("flexure");
    setModelData({});
    setProposal(null);
    setApproved(null);
    api.exampleInputs().then((ex) => {
      setExample(ex);
      if (ex) setModelData({ hm: ex.boundary.hm, delta_u: ex.boundary.delta_u }); // demo: template example values
    }, () => setExample(null));
  };

  const fail = (e: unknown) => setError(String(e));

  const loadFiles = async (f: Files, pier?: string) => {
    // A PlacaIA .json may carry its own forces, so it opens alone; a .CDB always needs the table.
    if (!f.cdb || (!f.etabs && !isPlacaiaSection(f.cdb))) return;
    try {
      adopt(await api.openProject(f.cdb, f.etabs, pier));
    } catch (e) {
      setProject(null);
      fail(e);
    }
  };

  const go = (s: ViewId) => {
    if (s === "home") setHomeSeen(true);
    if (s === "etabs") setEtabsSeen(true);
    if (s === "model3d") setModel3dSeen(true);
    if (s === "zapatas") setZapatasSeen(true);
    setStep(s);
  };

  // A group designed from ETABS opens like any section file; its hm and δu pre-fill the shear and boundary panels.
  const openFromEtabs = async ({ section, pier, group, request }: OpenTarget) => {
    try {
      const p = await api.openProject(section, null);
      setFiles({ cdb: section, etabs: null });
      const designed = pier.hm_m !== null && pier.delta_u_cm !== null ? { hm: pier.hm_m, delta_u: pier.delta_u_cm, r: request.r >= 1 ? request.r : null, boundary_cm: group?.boundary_needed_cm ?? null } : null;
      adopt(p, designed);
      setStep(autoSignOf(p) ? "results" : "sign");
    } catch (e) {
      fail(e);
    }
  };

  // A wall group picked in the 3D model opens like a group from the ETABS step.
  const openFromModel = async ({ section, group }: OpenGroup) => {
    try {
      const p = await api.openProject(section, null);
      setFiles({ cdb: section, etabs: null });
      const designed = group.hm_m !== null && group.delta_u_cm !== null ? { hm: group.hm_m, delta_u: group.delta_u_cm, r: null, boundary_cm: group.boundary_needed_cm } : null;
      adopt(p, designed);
      setStep(autoSignOf(p) ? "results" : "sign");
    } catch (e) {
      fail(e);
    }
  };

  const pick = async (kind: keyof Files) => {
    const path = kind === "cdb"
      ? await api.pickFile(SECTION_LABEL, SECTION_EXTENSIONS)
      : await api.pickFile(FORCES_LABEL, FORCES_EXTENSIONS);
    if (!path) return;
    if (kind === "cdb" ? !isSectionFile(path) : !isForcesFile(path)) {
      setError(kind === "cdb"
        ? "La sección debe ser un archivo .CDB de CSiCOL o un .json de PlacaIA desde ETABS."
        : "Las fuerzas deben estar en un archivo .xlsx, .xls o .csv exportado de ETABS.");
      return;
    }
    const next = { ...files, [kind]: path };
    setFiles(next);
    await loadFiles(next);
  };

  const useExample = () => {
    setFiles({ cdb: null, etabs: null });
    api.openDemo().then(adopt, fail);
  };

  const stories = useMemo(() => [...new Set(project?.forces.map((f) => f.story) ?? [])].sort(), [project]);
  const demo = example !== null;
  const firstStory = stories[0] ?? "";
  const hintShear: ShearParams | null = hint ? { story: firstStory, hm: hint.hm, r: hint.r ?? 6, bar: '3/8"', layers: 2 } : null;
  const hintBoundary: BoundaryParams | null = hint ? { story: firstStory, location: "Bottom", delta_u: hint.delta_u, hm: hint.hm } : null;

  const exportDxf = async () => {
    if (!project) return;
    try {
      const path = await api.exportDxf(project.name, required);
      if (path) setNotice(`Plano guardado en ${path}`);
    } catch (e) {
      fail(e);
    }
  };

  // The last shear and boundary results the engineer ran go to the calculation report.
  const runShear = async (p: ShearParams) => {
    setModelData((d) => ({ ...d, hm: p.hm }));
    const r = await api.shear(sign!, p);
    setLastShear(r);
    return r;
  };
  const runBoundary = async (p: BoundaryParams) => {
    setModelData((d) => ({ ...d, hm: p.hm, delta_u: p.delta_u }));
    const r = await api.boundary(sign!, p);
    setLastBoundary(r);
    return r;
  };

  // Calculation report from the engine's results; boundary elements when hm and δu are known.
  const writeReport = async (notes: string | null) => {
    if (!project || !sign || !analysis) throw new Error("Primero abre la placa y elige el signo.");
    // Last results run by the engineer; else computed now from the data the app already has.
    // The demo only holds results of the layout as read from the file.
    const canCompute = !(demo && project.revision != null);
    const critical = [...analysis.checks].sort((x, y) => Math.max(y.dc_strong, y.dc_weak) - Math.max(x.dc_strong, x.dc_weak))[0];
    const shearParams = example?.shear ?? hintShear;
    const boundaryParams = example?.boundary ?? hintBoundary
      ?? (modelData.hm && modelData.delta_u && critical ? { story: critical.story, location: critical.location, hm: modelData.hm, delta_u: modelData.delta_u } : null);
    const shear = lastShear ?? (canCompute && shearParams ? await api.shear(sign, shearParams).catch(() => null) : null);
    const boundary = lastBoundary ?? (canCompute && boundaryParams ? await api.boundary(sign, boundaryParams).catch(() => null) : null);
    const markdown = buildReport({
      project, sign, analysis, boundary, shear, notes,
      date: new Date().toISOString().slice(0, 10),
      revisions: proposal?.revision.applied ? [proposal.revision] : [],
      approval: approved,
    });
    setReport({ markdown, saved: null }); // on screen; the engineer saves it from there
    return { saved: null, markdown };
  };
  const saveReport = async () => {
    if (!report || !project) return;
    const name = `Memoria ${project.pier ?? project.name}.md`;
    const saved = await api.saveText("Guardar memoria de cálculo", name, "Markdown", "md", figureText(report.markdown)).catch(fail);
    if (saved) setReport({ ...report, saved });
  };

  const askAssistant = async (question: string, onTool: (e: ToolEvent) => void) => {
    if (!project || !sign) throw new Error("Primero carga los archivos y elige el signo.");
    const { ask, createClient, apiMessage } = await import("./assistant"); // loads the SDK only when used
    try {
      const r = await ask({
        client: createClient(apiKey),
        history: chat,
        question,
        ctx: { project, sign, modelData, onTool, etabs: etabsBridge, proposeLayout: requestProposal, writeReport, engine: { analyze: api.analyze, alternative: api.alternative, shear: api.shear, boundary: api.boundary, biaxial: api.checkBiaxial } },
      });
      setChat(r.history);
      return r.text;
    } catch (e) {
      throw new Error(apiMessage(e));
    }
  };

  // The building agent of the Inicio: the same engine calls as the Inicio's own buttons, nothing approved.
  const askBuildingChat = async (question: string, onTool: (e: ToolEvent) => void) => {
    const host = makeBuildingHost({
      bridge: () => homeAgent.current,
      engine: { ...homeEngine, improve: (request) => api.etabsImprove(request) },
      show3D: (dir) => { rememberDesignDir(dir); go("model3d"); },
      showZapatas: () => go("zapatas"),
      prices: () => api.preciosGet(),
    });
    if (apiKey === "") { // no model: the chips still run their deterministic action
      const quick = quickIdOf(question);
      return quick ? runQuickAction(quick, host, onTool) : NO_MODEL_HINT;
    }
    const { askBuilding, createClient, apiMessage } = await import("./assistant");
    try {
      const r = await askBuilding({ client: createClient(apiKey), history: buildingChat, question, ctx: { host, onTool } });
      setBuildingChat(r.history);
      return r.text;
    } catch (e) {
      throw new Error(apiMessage(e));
    }
  };

  // One conversation per wall (same files and pier) and sign convention, kept on this computer.
  const convKey = project && sign
    ? `${project.sources.cdb.sha256.slice(0, 16)}.${project.sources.etabs.sha256.slice(0, 16)}.${project.pier ?? project.name}.${sign}`
    : null;
  const [turnsKey, setTurnsKey] = useState(convKey);
  if (turnsKey !== convKey) { setTurnsKey(convKey); setChat(readTurns(convKey)); } // before saving under the new key
  useEffect(() => { writeTurns(convKey, chat); }, [convKey, chat]);

  const proposalCard = (revision: Revision | null) => (
    <ProposalCard
      proposal={revision}
      locked={locks}
      coreLength={coreLength}
      onCoreLength={setCoreLength}
      sizes={sizes}
      onSizes={setSizes}
      busy={redesignBusy}
      failing={!!analysis && !analysis.summary.passes}
      onPropose={propose}
      onAccept={swapLayout(true)}
      onReject={rejectProposal}
      onRevert={swapLayout(false)}
      onToggleLock={toggleLock}
    />
  );

  // Any approval and proposal belong to one sign convention; changing it starts over.
  useEffect(() => { setApproved(null); setProposal(null); setLocks([]); setCoreLength(null); setSizes({ min: null, max: null }); setBaseline(null); setLastShear(null); setLastBoundary(null); }, [sign]);

  // Engine layout revisions: propose, apply (the project takes the new bars) or go back.
  const redesignStep = async (work: () => Promise<void>) => {
    setRedesignBusy(true);
    try { await work(); } catch (e) { fail(e); } finally { setRedesignBusy(false); }
  };
  /** Ask the engine for a layout; the main view previews it until the engineer decides. */
  const requestProposal = async (options: RedesignOptions) => {
    const p = await api.proposeRedesign(sign!, options);
    setBaseline(analysis); // the layout in use now: what the proposal would replace
    setProposal(p);
    setShowProposed(true);
    setPicked(null);
    setChatOpen(true);
    return p;
  };
  const propose = () => redesignStep(async () => {
    await requestProposal({ locked: locks, core_length_low: coreLength, core_length_high: coreLength, core_min_size: sizes.min, max_size: sizes.max });
  });
  const toggleLock = (z: Zone) => setLocks((l) => (l.includes(z) ? l.filter((x) => x !== z) : [...l, z]));
  const swapLayout = (apply: boolean) => (id: number) => redesignStep(async () => {
    const p = apply ? await api.applyRevision(id, sign!) : await api.revertRevision(id);
    setProject(p);
    setPicked(null);
    setAnalysis(await api.analyze(sign!));
    setProposal((r) => (r ? { ...r, revision: { ...r.revision, applied: apply } } : r));
    if (!apply) setBaseline(null); // back to the original: nothing to compare
    setLastShear(null); setLastBoundary(null); // results of the previous layout
  });
  // Rejecting keeps the revision in the log (never applied) and goes back to the current layout.
  const rejectProposal = () => { setProposal(null); setBaseline(null); setPicked(null); };

  useEffect(() => {
    if (step === "approval") api.listApprovals().then(setHistory, fail);
  }, [step]);

  const approve = async (request: ApprovalRequest) => {
    const record = await api.approve(sign!, request);
    setApproved(record);
    setHistory((h) => [record, ...h]);
    return record;
  };

  // The signed approval and the exact section file it covers go to AutoCAD; the backend checks both again.
  const drawApproved = (record: ApprovalRecord) => api.autocadDraw([{ approval_id: record.id, section: files.cdb! }]);

  // An unsigned draft of the loaded section: nothing is recorded, the drawing carries the draft stamp.
  const drawDraft = () => api.autocadDrawDraft([files.cdb!]);

  useEffect(() => {
    if ((step !== "results" && step !== "approval") || !sign) return;
    let live = true;
    (async () => {
      // a layout accepted in an earlier session comes back with the wall
      const restored = await api.restoreRevision(sign).catch(() => null); // best effort: never blocks the analysis
      if (!live) return;
      if (restored) { setProject(restored.project); setLastShear(null); setLastBoundary(null); }
      const a = await api.analyze(sign);
      if (!live) return;
      setAnalysis(a);
      if (restored) setProposal({ revision: restored.revision, analysis_after: a });
    })().catch(fail);
    return () => { live = false; };
  }, [step, sign]);

  // Shown combination: the one picked, else the governing one (largest D/C) so the view is never empty.
  // While a proposal is pending the main view can show it instead of the current layout.
  const previewing = !!(proposal && !proposal.revision.applied && showProposed);
  const shownAnalysis = previewing ? proposal!.analysis_after : analysis;
  // The original curve stays visible behind the proposal (pending or accepted) for comparison.
  const comparing = !!(baseline && proposal && (previewing || proposal.revision.applied));
  // What each end needs once boundary elements were checked (until then, a special element).
  const tieEnds = Object.fromEntries((lastBoundary ?? []).filter((e) => e.detail).map((e) => [e.end, e.detail])) as { low?: EndDetail; high?: EndDetail };
  // Zones for the detail drawing: the proposal's own when it is shown or applied, else the engine's reading.
  const detailZones = proposal && (previewing || proposal.revision.applied) ? proposal.revision.after.zones : shownAnalysis?.zones ?? null;
  const required = requiredLengths(lastBoundary, hint?.boundary_cm ?? null); // Lb per end, to dimension next to each core's length
  const shownWall = project && previewing ? { ...project.wall, section: proposal!.revision.section_after } : project?.wall;
  const governing = shownAnalysis
    ? shownAnalysis.checks.reduce((best, c, i, all) => (dcOf(c) > dcOf(all[best]) ? i : best), 0)
    : null;
  const shownIndex = shownAnalysis && picked !== null && picked < shownAnalysis.checks.length ? picked : governing;
  const current = shownAnalysis && shownIndex !== null ? shownAnalysis.checks[shownIndex] : null;

  return (
    <div className={`sheet${step === "results" ? " sheet-fit" : ""}`}>
      {step !== "home" && (
        <header className="toolbar">
          <div className="brand">PIRQA</div>
          <button type="button" className="toolbar-home" onClick={() => go("home")} title="Volver al inicio">← Inicio</button>
          <Stepper current={step} reachable={reachable} onGo={go} hints={signAuto && sign ? { sign: "Automático (ETABS)" } : undefined} />
          <ToolTabs current={step} onGo={go} zapatas={api.desktop ? (zapatasPhase === "up" ? "up" : "wait") : undefined} />
        </header>
      )}

      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}

      {homeSeen && (
        <div hidden={step !== "home"}>
          <HomeStep
            desktop={api.desktop}
            engine={homeEngine}
            zapatas={zapatasPhase}
            onDesigned={rememberDesignDir}
            onModel={setEtabsModel}
            onOpen={openFromEtabs}
            onShow3D={(dir) => { rememberDesignDir(dir); go("model3d"); }}
            onZapatas={() => go("zapatas")}
            onAdvanced={() => go("files")}
            agent={homeAgent}
          />
          <button type="button" className="assistant-fab" aria-haspopup="dialog" aria-expanded={buildingChatOpen} onClick={() => setBuildingChatOpen((o) => !o)}>
            <span aria-hidden>✦</span>Asistente
          </button>
          <AssistantDrawer overlay open={buildingChatOpen} onToggle={() => setBuildingChatOpen(false)} label="Asistente del edificio"
            sub="Diseña, mejora, presupuesta y dibuja desde el chat · las cifras vienen del motor · la aprobación es tuya">
            <AssistantPanel
              keyless
              hasKey={apiKey !== ""}
              onSaveKey={(k) => { writeKey(k); setApiKey(k); }}
              onForgetKey={() => { writeKey(""); setApiKey(""); }}
              onAsk={askBuildingChat}
              storageKey={BUILDING_CHAT}
              onReset={() => setBuildingChat([])}
              quickActions={QUICK_ACTIONS.map((q) => q.prompt)}
              intro="Pídeme acciones sobre todo el edificio: diseñarlo, ver qué placa está más exigida, mejorarla, el presupuesto, dibujarlo en AutoCAD (siempre como borrador) o abrir el 3D. Cada cifra sale del motor y la aprobación es tuya."
              placeholder="Pide algo sobre el edificio…"
            />
          </AssistantDrawer>
        </div>
      )}

      {etabsSeen && (
        <div hidden={step !== "etabs"}>
          <EtabsStep desktop={api.desktop} engine={etabsEngine} onOpen={openFromEtabs} live={api.desktop ? liveEngine : undefined} onDesigned={rememberDesignDir} bridge={etabsBridge} />
        </div>
      )}

      {model3dSeen && (
        <div hidden={step !== "model3d"}>
          <Model3DStep desktop={api.desktop} engine={model3dEngine} folder={designDir} onOpen={openFromModel} />
        </div>
      )}

      {zapatasSeen && (
        <div hidden={step !== "zapatas"} className="zapatas-host">
          <ZapatasStep desktop={api.desktop} engine={zapatasEngine} onPhase={setZapatasPhase} edb={etabsModel} active={step === "zapatas"} />
        </div>
      )}

      {step === "files" && (
        <FilesStep
          desktop={api.desktop}
          files={files}
          project={project}
          onPick={pick}
          onExample={useExample}
          onPier={(p) => loadFiles(files, p)}
          onContinue={() => setStep(project && autoSignOf(project) ? "results" : "sign")}
        />
      )}

      {step === "sign" && project && (
        <SignStep
          wall={project.wall}
          value={choice}
          auto={signAuto}
          onChange={setChoice}
          onBack={() => setStep("files")}
          onContinue={() => { setSign(choice); setSignAuto(false); setStep("results"); }}
        />
      )}

      {step === "approval" && project && sign && analysis && (
        <ApprovalStep
          project={project}
          summary={analysis.summary}
          sign={sign}
          modelData={modelData}
          history={history}
          approved={approved}
          locked={demo}
          onApprove={approve}
          onDraw={api.desktop && !demo && files.cdb ? drawApproved : undefined}
          onDrawDraft={api.desktop && !demo && files.cdb ? drawDraft : undefined}
        />
      )}

      {step === "results" && project && sign && (
        <div className="workspace" data-chat={chatOpen ? "open" : "closed"}>
          <main className="board">
            {previewing && (
              <div className="preview-banner" role="status">
                <b>Vista previa</b> · propuesta del motor rev. {proposal!.revision.id}: así quedaría el armado. Decide en el panel del asistente.
                <button className="link" onClick={() => setShowProposed(false)}>Ver armado actual</button>
              </div>
            )}
            {proposal && !proposal.revision.applied && !showProposed && (
              <div className="preview-banner is-current" role="status">
                Armado actual · hay una propuesta pendiente.
                <button className="link" onClick={() => setShowProposed(true)}>Ver propuesta</button>
              </div>
            )}
            {shownAnalysis && (
              <TitleBlock name={project.name} summary={shownAnalysis.summary} sign={sign} fc={project.wall.material.fc} approved={approved} origin={project.section_source} />
            )}

            <section className="panel panel-section">
              <div className="panel-head">
                <h2>Sección <small>{sectionView === "3d" ? "3D · un piso" : sectionView === "detail" ? "detalle de armado" : "planta · cm"}</small></h2>
                <div className="segmented small" role="group" aria-label="Vista de la sección">
                  <button aria-pressed={sectionView === "plan"} onClick={() => setSectionView("plan")}>Planta</button>
                  <button aria-pressed={sectionView === "3d"} onClick={() => setSectionView("3d")}>3D</button>
                  {detailZones && <button aria-pressed={sectionView === "detail"} onClick={() => setSectionView("detail")}>Detalle</button>}
                </div>
                <span className="sign-chip">
                  Signo de M: <b>{SIGN_LABEL[sign]}</b>
                  <button className="link" onClick={() => setStep("sign")}>Cambiar signo</button>
                  {api.desktop && !demo ? (
                    <button className="link" onClick={exportDxf}>Exportar DXF</button>
                  ) : (
                    <span className="muted" title="Disponible en la app de escritorio con tus archivos">Exportar DXF (escritorio)</span>
                  )}
                  <button className="link" onClick={() => writeReport(null).catch(fail)}>Memoria de cálculo</button>
                </span>
              </div>
              <div className="section-row">
              {shownAnalysis && <StoryElevation rows={shownAnalysis.checks} selected={shownIndex} onSelect={setPicked} />}
              {sectionView === "detail" && detailZones ? (
                <div className="detail-sheet">
                  <ArmadoDrawing
                    wall={shownWall!}
                    section={shownWall!.section}
                    zones={detailZones}
                    ties={shownAnalysis?.ties}
                    ends={previewing ? {} : tieEnds}
                    required={required}
                    title={`Placa ${project.name}`}
                    subtitle={`(${stories[0] ?? ""} @ ${stories[stories.length - 1] ?? ""} Nivel)`}
                    highlight={previewing && proposal ? [...new Set(proposal.revision.steps.steps.map((x) => x.zone))] : []}
                  />
                </div>
              ) : sectionView === "3d" ? <Wall3D wall={shownWall!} state={current?.state ?? null} /> : <SectionView
                wall={shownWall!}
                state={current?.state ?? null}
                zones={detailZones ?? undefined}
                ties={shownAnalysis?.ties}
                required={required}
                label={current ? `${current.story} · ${current.combo} · ${current.location === "Bottom" ? "base" : "tope"} · Pu ${Math.round(current.pu)} t` : undefined}
              />}
              </div>
            </section>

            <section className="panel panel-chart">
              <div className="panel-head">
                <h2>Diagrama de interacción <small>E.060 · φ</small></h2>
                <div className="segmented small" role="group" aria-label="Eje">
                  <button aria-pressed={axis === "strong"} onClick={() => setAxis("strong")}>0° · M3</button>
                  <button aria-pressed={axis === "weak"} onClick={() => setAxis("weak")}>90° · M2</button>
                </div>
              </div>
              {shownAnalysis && <InteractionChart diagram={shownAnalysis[axis]} compare={comparing ? baseline![axis] : null} rows={shownAnalysis.checks} axis={axis} selected={shownIndex} onSelect={setPicked} />}
              <p className="chart-key">
                <span className="k k-design" />Diseño φPn–φMn
                <span className="k k-nominal" />Nominal
                {comparing && <><span className="k k-compare" />Armado original</>}
                <span className="k k-fail" />Fuera del diagrama
              </p>
            </section>

            <div className="checks" role="tablist" aria-label="Verificación">
              {CHECKS.map((c) => (
                <button key={c.id} role="tab" aria-selected={check === c.id} onClick={() => setCheck(c.id)}>{c.label}</button>
              ))}
            </div>

            <section className="panel panel-work" role="tabpanel" aria-label={CHECKS.find((c) => c.id === check)?.label}>
              {check === "flexure" && (
                <>
                  <h2>Combinaciones <small>{project.forces.length} de ETABS</small></h2>
                  {shownAnalysis && <CombosTable rows={shownAnalysis.checks} selected={shownIndex} onSelect={setPicked} />}
                </>
              )}
              {check === "biaxial" && (
                <>
                  <h2>Flexocompresión biaxial <small>E.060 10.2 · φ</small></h2>
                  <BiaxialPanel key={project.name} sign={sign} onRun={api.checkBiaxial} />
                </>
              )}
              {check === "shear" && (
                <>
                  <h2>Corte en el plano <small>E.060 · φ 0.85</small></h2>
                  <ShearPanel key={`${sign}-${demo}`} stories={stories} initial={example?.shear ?? hintShear} locked={demo} note={example ? undefined : hint ? HINT_NOTE : undefined} onRun={runShear} />
                </>
              )}
              {check === "boundary" && (
                <>
                  <h2>Elementos de borde <small>E.060 21.9.7</small></h2>
                  <BoundaryPanel key={`${sign}-${demo}`} stories={stories} fc={project.wall.material.fc} initial={example?.boundary ?? hintBoundary} locked={demo} note={example ? undefined : hint ? HINT_NOTE : undefined} onRun={runBoundary} />
                </>
              )}
            </section>
          </main>

          {report && <ReportView markdown={report.markdown} saved={report.saved} figures={analysis?.zones ? {
            detalle: <ArmadoDrawing wall={project.wall} section={project.wall.section} zones={analysis.zones} ties={analysis.ties} ends={tieEnds} required={required}
              title={`Placa ${project.name}`} subtitle={`(${stories[0] ?? ""} @ ${stories[stories.length - 1] ?? ""} Nivel)`} />,
            "diagrama-0": <InteractionChart diagram={analysis.strong} rows={analysis.checks} axis="strong" />,
            "diagrama-90": <InteractionChart diagram={analysis.weak} rows={analysis.checks} axis="weak" />,
          } : {}} onSave={saveReport} onClose={() => setReport(null)} />}
          <AssistantDrawer open={chatOpen} onToggle={toggleChat}>
            <AssistantPanel
              hasKey={apiKey !== ""}
              onSaveKey={(k) => { writeKey(k); setApiKey(k); }}
              onForgetKey={() => { writeKey(""); setApiKey(""); }}
              onAsk={askAssistant}
              storageKey={convKey ?? undefined}
              onReset={() => setChat([])}
              proposalId={proposal?.revision.id ?? null}
              renderProposal={(id, live) => live && proposal ? proposalCard(proposal.revision) : (
                <p className="proposal-past">Propuesta del motor · rev. {id} <span className="muted">· ya no vigente</span></p>
              )}
              header={proposal ? null : proposalCard(null)}
            />
          </AssistantDrawer>
        </div>
      )}
    </div>
  );
}
