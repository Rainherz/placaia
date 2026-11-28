import { useCallback, useEffect, useState } from "react";

/** What this view needs from the backend; the app wires it to the Rust commands. */
export interface ZapatasEngine {
  /** Saved address and project folder (the defaults when nothing was saved). */
  config: () => Promise<{ url: string; dir: string }>;
  saveConfig: (url: string, dir: string) => Promise<{ url: string; dir: string }>;
  /** True when something answers HTTP at the address. */
  status: (url: string) => Promise<boolean>;
  /** Start the program from the saved folder and wait until it answers. */
  start: () => Promise<void>;
  openBrowser: (url: string) => Promise<void>;
  pickFolder: () => Promise<string | null>;
}

/** `starting`: the program is being started in the background (nothing was clicked). */
export type ZapatasPhase = "checking" | "starting" | "up" | "down";
type Phase = ZapatasPhase;

const asText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Shows the footing-design program ("Diseño de zapatas", a separate program by jhosepzaa) inside PlacaIA.
 * It runs on its own as a local web server: this view only embeds it, and offers to start it. Nothing
 * from it is calculated, stored or approved here. */
export function ZapatasStep({ desktop, engine, onPhase, edb = "", active = false }: {
  desktop: boolean; engine: ZapatasEngine; onPhase?: (phase: ZapatasPhase) => void;
  /** ETABS model to hand over: the program opens its ETABS reader on it and reads it by itself. */
  edb?: string;
  /** Whether the tab is shown: the model is handed over the first time it is opened, not at startup. */
  active?: boolean;
}) {
  const [phase, setPhase] = useState<Phase>("checking");
  const [url, setUrl] = useState("");
  const [dir, setDir] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [frameKey, setFrameKey] = useState(0); // a new key loads the program again

  useEffect(() => { onPhase?.(phase); }, [phase, onPhase]);
  const [opened, setOpened] = useState(false);
  useEffect(() => { if (active) setOpened(true); }, [active]);
  const frameSrc = opened && edb ? `${url.replace(/\/+$/, "")}/?etabs=1&auto=1&edb=${encodeURIComponent(edb)}` : url;

  /** Looks at the address; when nothing answers and a project folder is saved, starts the program in the background. */
  const check = useCallback(async (address: string, autostartDir = "") => {
    try {
      if (await engine.status(address)) { setPhase("up"); return; }
      if (autostartDir.trim() === "") { setPhase("down"); return; }
      setPhase("starting");
      await engine.start();
      setFrameKey((k) => k + 1);
      setPhase("up");
    } catch (e) {
      setError(asText(e));
      setPhase("down");
    }
  }, [engine]);

  // At startup (this view is mounted with the app, not when its tab is opened): look, and start it if it is not running.
  useEffect(() => {
    if (!desktop) return;
    let alive = true;
    Promise.resolve().then(() => engine.config()).then(
      (c) => {
        if (!alive) return;
        setUrl(c.url);
        setDir(c.dir);
        void check(c.url, c.dir);
      },
      (e) => { if (alive) { setError(asText(e)); setPhase("down"); } },
    );
    return () => { alive = false; };
  }, [desktop, engine, check]);

  if (!desktop) {
    return (
      <section className="step-page zapatas-step">
        <h1>Zapatas</h1>
        <p className="muted">Disponible en la app de escritorio: el programa de zapatas corre en este equipo.</p>
      </section>
    );
  }

  /** Saves the form values, so the address and folder shown are the ones used from now on. */
  const save = async () => {
    const saved = await engine.saveConfig(url, dir);
    setUrl(saved.url);
    setDir(saved.dir);
    return saved;
  };

  const retry = async () => {
    setBusy(true);
    setError(null);
    try {
      const saved = await save();
      await check(saved.url);
    } catch (e) {
      setError(asText(e));
    } finally {
      setBusy(false);
    }
  };

  const startProgram = async () => {
    setBusy(true);
    setError(null);
    try {
      await save();
      await engine.start();
      setFrameKey((k) => k + 1);
      setPhase("up");
    } catch (e) {
      setError(asText(e));
    } finally {
      setBusy(false);
    }
  };

  const chooseFolder = async () => {
    try {
      const picked = await engine.pickFolder();
      if (picked) setDir(picked);
    } catch (e) {
      setError(asText(e));
    }
  };

  const reload = async () => {
    setError(null);
    try {
      if (await engine.status(url)) setFrameKey((k) => k + 1);
      else setPhase("down");
    } catch (e) {
      setError(asText(e));
    }
  };

  if (phase === "up") {
    return (
      <section className="zapatas-view" aria-label="Zapatas">
        <div className="zapatas-bar">
          <span className="mono zapatas-url">{url}</span>
          <button type="button" className="link" onClick={reload}>Recargar</button>
          <button type="button" className="link" onClick={() => engine.openBrowser(url).catch((e) => setError(asText(e)))}>Abrir en el navegador</button>
          {error && <span className="bad zapatas-bar-error" role="alert">{error}</span>}
        </div>
        <iframe key={frameKey} className="zapatas-frame" src={frameSrc} title="Diseño de zapatas" />
      </section>
    );
  }

  return (
    <section className="step-page zapatas-step">
      <h1>Zapatas</h1>
      {phase === "checking" ? (
        <p className="muted" role="status">Buscando el programa de zapatas…</p>
      ) : phase === "starting" ? (
        <p className="muted" role="status">Iniciando el programa de zapatas…</p>
      ) : (
        <>
          <h2 className="zapatas-title">La app de zapatas no está corriendo</h2>
          <p className="lede">
            Es un programa aparte: PlacaIA solo lo muestra aquí cuando está en marcha. Indica la carpeta de su proyecto para iniciarlo desde PlacaIA,
            o ábrelo tú con su «Abrir programa.bat» y pulsa «Reintentar».
          </p>
          <div className="zapatas-form">
            <div className="field wide">
              <label className="tb-label" htmlFor="zapatas-dir">Carpeta del proyecto de zapatas</label>
              <span className="zapatas-pick">
                <input id="zapatas-dir" type="text" value={dir} onChange={(e) => setDir(e.target.value)} placeholder="Carpeta que contiene «api»" disabled={busy} />
                <button type="button" className="link" onClick={chooseFolder} disabled={busy}>Elegir carpeta…</button>
              </span>
            </div>
            <div className="field wide">
              <label className="tb-label" htmlFor="zapatas-url">Dirección</label>
              <input id="zapatas-url" type="text" value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy} />
            </div>
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="actions zapatas-actions">
            <button type="button" className="primary" onClick={startProgram} disabled={busy}>{busy ? "Iniciando…" : "Iniciar zapatas"}</button>
            <button type="button" className="link" onClick={retry} disabled={busy}>Reintentar</button>
          </div>
          <p className="note">Diseño de zapatas — proyecto de jhosepzaa. Es un programa independiente; sus cálculos y resultados no forman parte de PlacaIA.</p>
        </>
      )}
    </section>
  );
}
