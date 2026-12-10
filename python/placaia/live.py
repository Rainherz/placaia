"""Live mode: keep the engine designing while the engineer works in ETABS.

`Watcher.poll()` is one step of the loop. It reads the open model through a backend (read-only),
fingerprints the analysis and, once the same new analysis has been seen on `stable_polls`
consecutive polls, re-designs ONLY the piers whose forces changed through the same `design_pier`
tool the agent and the CLI use. Nothing is computed here: the module hashes inputs, schedules work
and summarises what the engine returned. Nothing is written to ETABS or AutoCAD and nothing is
approved: every design stays SIN APROBAR until the engineer signs it in the app.

Every event is one JSON line, appended to `<out>/watch_log.jsonl` (append-only) and handed to the
`emit` callback (stdout in `placaia watch --jsonl`). Event names: model_opened, analysis_detected,
pier_designed, pier_unchanged, error, etabs_closed, heartbeat.

The loop is built to run unattended: ETABS closing (or its COM handle going stale) becomes one
`etabs_closed` event and an exponential backoff until it comes back; one pier failing is reported
and retried only when its forces change; designs are cached on disk (`watch_state.json`) so a
restart of the watcher does not redo work that is still current.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Protocol

from .criterio import CRITERIOS, DEFAULT_CRITERIO
from .etabs_live import EtabsNotOpen

LOG_FILE = "watch_log.jsonl"
STATE_FILE = "watch_state.json"
DEFAULT_INTERVAL = 10.0
MAX_BACKOFF = 60.0

_REQUIRED = ("r", "drift_factor", "combos", "seismic_cases")
_OPTIONAL = {"signs": None, "mua_at": "base", "max_groups": 2, "tie_bar": '3/8"', "waste": 0.0,
             "project": "", "piers": None, "criterio": DEFAULT_CRITERIO, "redundante": False,
             "basements": 0}


@dataclass(frozen=True)
class WatchConfig:
    """The engineer's design inputs (R, δu factor, combinations, seismic cases): never defaulted."""

    r: float
    drift_factor: float
    combos: tuple[str, ...]
    seismic_cases: tuple[str, ...]
    signs: tuple[str, ...] | None = None
    mua_at: str = "base"
    max_groups: int = 2
    tie_bar: str = '3/8"'
    waste: float = 0.0
    project: str = ""
    piers: tuple[str, ...] | None = None
    criterio: str = DEFAULT_CRITERIO
    redundante: bool = False
    basements: int = 0

    @classmethod
    def from_dict(cls, data: dict) -> WatchConfig:
        if not isinstance(data, dict):
            raise ValueError("la configuración debe ser un objeto JSON")
        unknown = sorted(set(data) - set(_REQUIRED) - set(_OPTIONAL))
        if unknown:
            raise ValueError(f"claves desconocidas en la configuración: {unknown}")
        missing = [k for k in _REQUIRED if k not in data]
        if missing:
            raise ValueError(f"falta en la configuración: {missing} (las decide el ingeniero)")
        values = {**_OPTIONAL, **data}
        for key in ("combos", "seismic_cases"):
            if not values[key] or not all(isinstance(x, str) and x for x in values[key]):
                raise ValueError(f"{key} debe ser una lista no vacía de nombres")
        for key in ("signs", "piers"):
            if values[key] is not None:
                values[key] = tuple(values[key])
        if values["mua_at"] not in ("base", "critical_max"):
            raise ValueError("mua_at debe ser 'base' o 'critical_max'")
        if values["criterio"] not in CRITERIOS:
            raise ValueError("criterio debe ser 'ingeniero' o 'e060'")
        if int(values["basements"]) < 0:
            raise ValueError("basements no puede ser negativo")
        return cls(r=float(values["r"]), drift_factor=float(values["drift_factor"]),
                   combos=tuple(values["combos"]), seismic_cases=tuple(values["seismic_cases"]),
                   signs=values["signs"], mua_at=values["mua_at"], max_groups=int(values["max_groups"]),
                   tie_bar=str(values["tie_bar"]), waste=float(values["waste"]),
                   project=str(values["project"]), piers=values["piers"], criterio=str(values["criterio"]),
                   redundante=bool(values["redundante"]), basements=int(values["basements"]))

    @classmethod
    def load(cls, path: str | Path) -> WatchConfig:
        try:
            return cls.from_dict(json.loads(Path(path).read_text(encoding="utf-8-sig")))
        except json.JSONDecodeError as e:
            raise ValueError(f"configuración ilegible ({path}): {e}") from e

    def design_kwargs(self) -> dict:
        """Arguments of `design_pier` (everything but the pier and the output folder)."""
        kwargs = {"r": self.r, "drift_factor": self.drift_factor, "combos": list(self.combos),
                  "seismic_cases": list(self.seismic_cases), "max_groups": self.max_groups,
                  "tie_bar": self.tie_bar, "waste": self.waste, "project": self.project,
                  "signs": list(self.signs) if self.signs else None, "mua_at": self.mua_at,
                  "criterio": self.criterio, "redundante": self.redundante}
        if self.basements:  # the key only appears when the building has basements
            kwargs["basements"] = self.basements
        return kwargs

    def digest(self) -> str:
        """Identity of everything that changes a design: a new config invalidates cached designs."""
        return _sha(json.dumps(self.design_kwargs(), sort_keys=True))[:16]


@dataclass(frozen=True)
class Probe:
    """What one cheap read of the open model returned."""

    model: str
    analysed: bool
    mtime: float | None = None
    counts: dict = field(default_factory=dict)
    pier_hashes: dict = field(default_factory=dict)  # pier -> hash of its forces for the design combos

    def fingerprint(self) -> str:
        doc = {"model": self.model, "analysed": self.analysed, "mtime": self.mtime,
               "counts": self.counts, "piers": sorted(self.pier_hashes.items())}
        return _sha(json.dumps(doc, sort_keys=True))


class Backend(Protocol):
    """Everything the watcher needs from ETABS and the engine. Read-only by construction."""

    def connect(self) -> Any: ...  # raises EtabsNotOpen

    def probe(self, model: Any, cfg: WatchConfig) -> Probe: ...

    def classify(self, model: Any, pier: str) -> str | None: ...  # None = designable wall, else why not

    def design(self, pier: str, out_dir: Path, cfg: WatchConfig) -> dict: ...


class EtabsBackend:
    """The real thing: the running ETABS through `etabs_live` and the engine through `design_pier`."""

    def connect(self) -> Any:
        from . import etabs_live

        return etabs_live.connect()

    def probe(self, model: Any, cfg: WatchConfig) -> Probe:
        from . import etabs_live

        return Probe(**etabs_live.probe(model, list(cfg.combos), list(cfg.piers) if cfg.piers else None))

    def classify(self, model: Any, pier: str) -> str | None:
        from . import etabs_live
        from . import mcp_server as srv

        stories = list(reversed(etabs_live.status(model)["stories"]))  # the list comes top-down
        return srv._classify_pier(model, pier, stories) if stories else "modelo sin pisos"

    def design(self, pier: str, out_dir: Path, cfg: WatchConfig) -> dict:
        from . import etabs_section
        from . import mcp_server as srv

        etabs_section.clear_cache()  # the model may have been edited since the last design
        with contextlib.redirect_stdout(sys.stderr):  # stdout is reserved for the event lines
            return srv.design_pier(pier, str(out_dir), **cfg.design_kwargs())


class Watcher:
    def __init__(
        self, cfg: WatchConfig, out_dir: str | Path, backend: Backend | None = None,
        emit: Callable[[dict], None] | None = None, clock: Callable[[], float] = time.time,
        interval: float = DEFAULT_INTERVAL, stable_polls: int = 2, heartbeat_every: float = 60.0,
        max_backoff: float = MAX_BACKOFF,
    ) -> None:
        self.cfg, self.out = cfg, Path(out_dir)
        self.backend = backend or EtabsBackend()
        self._emit_cb, self.clock = emit, clock
        self.interval, self.stable_polls = interval, max(1, stable_polls)
        self.heartbeat_every, self.max_backoff = heartbeat_every, max_backoff
        self.out.mkdir(parents=True, exist_ok=True)
        self.log_path = self.out / LOG_FILE
        self.state_path = self.out / STATE_FILE
        self.state = "closed"
        self._model: Any = None
        self._name = ""
        self._connected = False
        self._closed_reported = False
        self._attempt = 0
        self._candidate: str | None = None
        self._seen = 0
        self._processed: str | None = None
        self._announced = False
        self._last_error: dict[str, str] = {}
        self._last_heartbeat = clock()
        self._last_analysis: str | None = None
        self._cache = self._load_state()  # model -> pier -> {"key": ..., "summary": {...}}

    # --- loop -------------------------------------------------------------------------------

    def poll(self) -> float:
        """One step. Returns the seconds to wait before the next one. Never raises."""
        try:
            delay = self._step()
        except Exception as e:  # the loop must outlive any bug in one poll
            self._error("poll", str(e) or type(e).__name__)
            delay = self._backoff()
        self._heartbeat()
        return delay

    def run(self, sleep: Callable[[float], None] = time.sleep, should_stop: Callable[[], bool] = lambda: False,
            max_polls: int = 0) -> None:
        n = 0
        while not should_stop():
            delay = self.poll()
            n += 1
            if (max_polls and n >= max_polls) or should_stop():
                return
            sleep(delay)

    # --- one step ---------------------------------------------------------------------------

    def _step(self) -> float:
        try:
            if self._model is None:
                self._model = self.backend.connect()
            probe = self.backend.probe(self._model, self.cfg)
        except (EtabsNotOpen, OSError) as e:  # a COMError on a stale handle is an OSError
            return self._closed(e)
        except (ValueError, RuntimeError, KeyError) as e:
            self._error("probe", str(e))
            self._candidate, self._seen = None, 0
            return self._backoff()
        self._attempt = 0
        self._clear_error("probe")
        self._clear_error("poll")
        if not probe.model:
            self._connected, self._closed_reported, self._name = True, False, ""
            self.state = "no_model"
            return self.interval
        if not self._connected or probe.model != self._name:
            self._opened(probe)
        if not probe.analysed:
            self.state = "no_results"
            self._candidate, self._seen = None, 0
            return self.interval
        fp = probe.fingerprint()
        if fp == self._processed:
            self.state = "up_to_date"
            return self.interval
        if fp != self._candidate:
            self._candidate, self._seen = fp, 1
        else:
            self._seen += 1
        if self._seen < self.stable_polls:
            self.state = "settling"
            return self.interval
        return self._process(probe, fp)

    def _opened(self, probe: Probe) -> None:
        self._connected, self._closed_reported, self._name = True, False, probe.model
        self._candidate, self._seen, self._processed, self._announced = None, 0, None, False
        self._event("model_opened", model=probe.model, analysed=probe.analysed, piers=len(probe.pier_hashes))

    def _closed(self, e: Exception) -> float:
        self._model, self._connected = None, False
        self._candidate, self._seen, self._processed = None, 0, None
        self.state = "closed"
        if not self._closed_reported:
            self._closed_reported = True
            self._event("etabs_closed", reason=str(e))
        return self._backoff()

    def _backoff(self) -> float:
        delay = min(self.max_backoff, self.interval * (2 ** self._attempt))
        self._attempt = min(self._attempt + 1, 16)
        return delay

    # --- design -----------------------------------------------------------------------------

    def _process(self, probe: Probe, fp: str) -> float:
        self.state = "designing"
        digest = self.cfg.digest()
        known = self._cache.setdefault(probe.model, {})
        keys = {p: f"{h}:{digest}" for p, h in sorted(probe.pier_hashes.items())
                if self.cfg.piers is None or p in self.cfg.piers}
        changed = [p for p, k in keys.items() if known.get(p, {}).get("key") != k]
        if changed or not self._announced:
            self._last_analysis = self._ts()
            self._event("analysis_detected", fingerprint=fp[:12], piers=len(keys), changed=len(changed))
        if not self._announced:  # first pass on this model: let the panel fill every row from the cache
            for pier in keys:
                if pier not in changed:
                    self._event("pier_unchanged", **{**known[pier].get("summary", {}), "pier": pier})
        self._announced = True
        for pier in changed:
            try:
                self._design_one(pier, keys[pier], known)
            except (EtabsNotOpen, OSError) as e:  # closed mid-design: the whole batch retries on reopen
                return self._closed(e)
        self._processed = fp
        self.state = "up_to_date"
        self._save_state()
        return self.interval

    def _design_one(self, pier: str, key: str, known: dict) -> None:
        try:
            reason = self.backend.classify(self._model, pier)
        except (ValueError, RuntimeError) as e:
            reason = str(e)
        if reason:
            known[pier] = {"key": key, "summary": {"pier": pier, "skipped": reason}}
            self._error("skipped", reason, pier=pier)
            return
        rev = self._next_rev(pier)
        folder = self.out / pier / f"rev{rev:03d}"
        started = self.clock()
        try:
            res = self.backend.design(pier, folder, self.cfg)
        except (EtabsNotOpen, OSError):
            raise
        except Exception as e:  # one pier failing never stops the others
            known[pier] = {"key": key, "summary": {"pier": pier, "failed": str(e)}}
            self._error("design", str(e) or type(e).__name__, pier=pier)
            return
        folder.mkdir(parents=True, exist_ok=True)
        result_file = folder / "resultado_design.json"
        result_file.write_text(json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8")
        summary = summarize(pier, res, rev, str(result_file))
        summary["seconds"] = round(self.clock() - started, 1)
        known[pier] = {"key": key, "summary": summary}
        self._clear_error("design", pier)
        self._event("pier_designed", **summary)

    def _next_rev(self, pier: str) -> int:
        existing = [int(p.name[3:]) for p in (self.out / pier).glob("rev*") if p.name[3:].isdigit()]
        return max(existing, default=0) + 1

    # --- events, log, state -----------------------------------------------------------------

    def _ts(self) -> str:
        return datetime.fromtimestamp(self.clock(), timezone.utc).isoformat(timespec="seconds")

    def _event(self, name: str, **fields: Any) -> dict:
        ev = {"event": name, "ts": self._ts(), **fields}
        with self.log_path.open("a", encoding="utf-8", newline="\n") as f:  # append-only
            f.write(json.dumps(ev) + "\n")  # ASCII-only: safe on any console code page
        if self._emit_cb:
            try:
                self._emit_cb(ev)
            except Exception:  # a closed stdout must not stop the watcher
                pass
        return ev

    def _error(self, kind: str, message: str, pier: str | None = None) -> None:
        """Report once per distinct message: a persistent failure must not flood the log."""
        scope = f"{kind}:{pier or ''}"
        if self._last_error.get(scope) == message:
            return
        self._last_error[scope] = message
        extra = {"pier": pier} if pier else {}
        self._event("error", kind=kind, message=message, **extra)

    def _clear_error(self, kind: str, pier: str | None = None) -> None:
        self._last_error.pop(f"{kind}:{pier or ''}", None)

    def _heartbeat(self) -> None:
        now = self.clock()
        if now - self._last_heartbeat < self.heartbeat_every:
            return
        self._last_heartbeat = now
        designed = sum(1 for v in self._cache.get(self._name, {}).values() if "kg" in v.get("summary", {}))
        self._event("heartbeat", state=self.state, model=self._name, designed=designed,
                    last_analysis=self._last_analysis)

    def _load_state(self) -> dict:
        try:
            doc = json.loads(self.state_path.read_text(encoding="utf-8"))
            return doc["models"] if doc.get("version") == 1 else {}
        except (OSError, ValueError, KeyError, AttributeError):
            return {}

    def _save_state(self) -> None:
        tmp = self.state_path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"version": 1, "models": self._cache}), encoding="utf-8")
        os.replace(tmp, self.state_path)


def summarize(pier: str, res: dict, rev: int, result_file: str) -> dict:
    """Compact view of a `design_pier` result: what the panel and the log need, not the full dump."""
    groups = []
    for g in res.get("groups", []):
        item: dict[str, Any] = {"stories": g.get("stories", []), "found": bool(g.get("found"))}
        if g.get("found"):
            if g.get("section"):
                item["section"] = g["section"]  # the PlacaIA section file the app opens for review
            item.update(title=g.get("title"), dc=max(g["max_demand_capacity"].values(), default=None),
                        dc_biaxial=max(g.get("biaxial_demand_capacity", {}).values(), default=None),
                        shear_ok=bool(g.get("shear_ok")), kg=g["steel"]["total_kg"])
        else:
            item["reason"] = g.get("reason")
        groups.append(item)
    found = [g for g in res.get("groups", []) if g.get("found")]
    out = {
        "pier": pier, "rev": rev, "found": bool(res.get("found")), "complete": bool(res.get("complete")),
        "kg": res.get("steel_total_kg", 0.0), "shear_ok": bool(found) and all(g["shear_ok"] for g in found),
        "groups": groups, "run_id": res.get("run_id"),
        "files": {"result": result_file, "dxf": [g["dxf"] for g in found], "memoria": [g["memoria"] for g in found]},
    }
    for key in ("hm_m", "delta_u_cm", "seismic_case"):  # what the shear and boundary panels pre-fill from
        if res.get(key) is not None:
            out[key] = res[key]
    return out


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()
