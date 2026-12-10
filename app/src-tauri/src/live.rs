//! "Modo en vivo": runs `placaia watch --jsonl` as a long-lived child process and relays each line
//! it prints (one JSON event per line) to the webview. The watcher polls the open ETABS model
//! read-only and re-designs only the piers whose analysis changed; this module never talks to
//! ETABS and never computes: it builds the command, supervises the process and forwards lines.
//! Free of Tauri types so it is testable with a fake CLI (no ETABS).

use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::etabs::{self, DesignRequest};

const CONFIG_FILE: &str = "watch_config.json";
const DEFAULT_INTERVAL_S: f64 = 10.0;
const STDERR_LINES: usize = 4;

/// What the engineer chose in "Desde ETABS" plus the polling interval: the same values the one-off
/// design uses, nothing defaulted.
#[derive(Debug, Clone, Deserialize)]
pub struct LiveRequest {
    #[serde(flatten)]
    pub design: DesignRequest,
    /// Seconds between model reads (default 10).
    pub interval: Option<f64>,
}

/// The command to run and where its files go.
#[derive(Debug, Clone, PartialEq)]
pub struct LaunchSpec {
    pub args: Vec<String>,
    pub config_path: String,
    pub out_dir: String,
}

/// What the webview learns when the watcher starts.
#[derive(Debug, Clone, serde::Serialize)]
pub struct LaunchInfo {
    pub out_dir: String,
    pub config_path: String,
}

/// The JSON file `placaia watch --config` reads. Keys are those of `placaia.live.WatchConfig`.
pub fn config_json(req: &DesignRequest) -> Value {
    let mut cfg = json!({
        "r": req.r,
        "drift_factor": req.drift_factor,
        "combos": req.combos,
        "seismic_cases": req.seismic,
    });
    let map = cfg.as_object_mut().expect("object");
    if !req.signs.is_empty() {
        map.insert("signs".into(), json!(req.signs));
    }
    if let Some(m) = req.mua_at.as_deref() {
        map.insert("mua_at".into(), json!(m));
    }
    if let Some(c) = req.criterio.as_deref() {
        map.insert("criterio".into(), json!(c));
    }
    if req.redundante {
        map.insert("redundante".into(), json!(true));
    }
    if req.basements > 0 {
        map.insert("basements".into(), json!(req.basements));
    }
    if let Some(p) = req.pier.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        map.insert("piers".into(), json!([p]));
    }
    cfg
}

pub fn watch_args(out_dir: &str, config_path: &str, interval_s: f64) -> Vec<String> {
    vec![
        "watch".into(),
        format!("--out={out_dir}"),
        format!("--config={config_path}"),
        format!("--interval={interval_s}"),
        "--jsonl".into(),
        // the app closes the child's stdin to stop it, and a crashed app does the same implicitly
        "--exit-on-stdin-close".into(),
    ]
}

/// Validate the request, write the config next to the watcher's log and return the command to run.
pub fn prepare(req: &LiveRequest) -> Result<LaunchSpec, String> {
    etabs::validate(&req.design)?;
    let interval = req.interval.unwrap_or(DEFAULT_INTERVAL_S);
    if !(interval.is_finite() && interval >= 1.0) {
        return Err("El intervalo de lectura debe ser de al menos 1 segundo.".into());
    }
    let out_dir = req.design.out_dir.trim().to_string();
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("No se pudo crear la carpeta de salida: {e}"))?;
    let config_path = Path::new(&out_dir).join(CONFIG_FILE).to_string_lossy().into_owned();
    let text = serde_json::to_string_pretty(&config_json(&req.design)).map_err(|e| e.to_string())?;
    std::fs::write(&config_path, text).map_err(|e| format!("No se pudo guardar la configuración del modo en vivo: {e}"))?;
    Ok(LaunchSpec { args: watch_args(&out_dir, &config_path, interval), config_path, out_dir })
}

/// One stdout line of the watcher as an event. A JSON object with an `event` is passed through; any
/// other text becomes an `output` event so nothing the child prints is silently lost. Blank lines are dropped.
pub fn parse_line(line: &str) -> Option<Value> {
    let text = line.trim();
    if text.is_empty() {
        return None;
    }
    match serde_json::from_str::<Value>(text) {
        Ok(v) if v.get("event").and_then(Value::as_str).is_some() => Some(v),
        _ => Some(json!({ "event": "output", "text": text.chars().take(500).collect::<String>() })),
    }
}

// ---- supervision -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub struct RestartPolicy {
    /// First wait before restarting a watcher that died; doubles on every quick failure.
    pub base: Duration,
    pub max: Duration,
    /// A run that lasted this long resets the backoff.
    pub healthy_after: Duration,
    /// How long a stopped child gets to exit on its own (stdin closed) before it is killed.
    pub grace: Duration,
}

impl Default for RestartPolicy {
    fn default() -> Self {
        Self { base: Duration::from_secs(2), max: Duration::from_secs(30), healthy_after: Duration::from_secs(30), grace: Duration::from_secs(3) }
    }
}

impl RestartPolicy {
    fn delay(&self, failures: u32) -> Duration {
        let factor = 1u32.checked_shl(failures.saturating_sub(1).min(16)).unwrap_or(u32::MAX);
        self.base.saturating_mul(factor).min(self.max)
    }
}

pub type Sink = Arc<dyn Fn(Value) + Send + Sync>;

/// Keeps `program args…` running and restarts it if it dies, until `stop()`.
pub struct Supervisor {
    stop: Arc<AtomicBool>,
    child: Arc<Mutex<Option<Child>>>,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    policy: RestartPolicy,
    thread: Option<JoinHandle<()>>,
}

impl Supervisor {
    pub fn start(program: String, args: Vec<String>, policy: RestartPolicy, sink: Sink) -> Self {
        let stop = Arc::new(AtomicBool::new(false));
        let child = Arc::new(Mutex::new(None));
        let stdin = Arc::new(Mutex::new(None));
        let thread = {
            let (stop, child, stdin) = (stop.clone(), child.clone(), stdin.clone());
            std::thread::spawn(move || supervise(&program, &args, policy, &sink, &stop, &child, &stdin))
        };
        Self { stop, child, stdin, policy, thread: Some(thread) }
    }

    pub fn is_running(&self) -> bool {
        !self.stop.load(Ordering::SeqCst) && self.thread.as_ref().is_some_and(|t| !t.is_finished())
    }

    /// Ask the watcher to finish (its stdin is closed), kill it if it does not within the grace
    /// period, and stop restarting it. Does not wait for the supervising thread.
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        drop(self.stdin.lock().ok().and_then(|mut s| s.take()));
        let deadline = Instant::now() + self.policy.grace;
        loop {
            let Ok(mut slot) = self.child.lock() else { return };
            let Some(child) = slot.as_mut() else { return };
            match child.try_wait() {
                Ok(None) if Instant::now() < deadline => {
                    drop(slot);
                    std::thread::sleep(Duration::from_millis(20));
                }
                Ok(None) => {
                    let _ = child.kill();
                    return;
                }
                Ok(Some(_)) | Err(_) => return,
            }
        }
    }

    /// Wait for the supervising thread to end (after `stop()`); for tests and shutdown.
    pub fn join(mut self) {
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn spawn(program: &str, args: &[String]) -> std::io::Result<Child> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .env("PYTHONUNBUFFERED", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flashing over the app
    }
    cmd.spawn()
}

fn sleep_unless_stopped(total: Duration, stop: &AtomicBool) {
    let end = Instant::now() + total;
    while !stop.load(Ordering::SeqCst) && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(20).min(total));
    }
}

fn supervise(
    program: &str,
    args: &[String],
    policy: RestartPolicy,
    sink: &Sink,
    stop: &AtomicBool,
    child_slot: &Mutex<Option<Child>>,
    stdin_slot: &Mutex<Option<ChildStdin>>,
) {
    let mut failures = 0u32;
    let mut attempt = 0u32;
    let mut last_spawn_error = String::new();
    while !stop.load(Ordering::SeqCst) {
        let mut child = match spawn(program, args) {
            Ok(c) => c,
            Err(e) => {
                let message = match e.kind() {
                    std::io::ErrorKind::NotFound => etabs::not_found(program),
                    _ => format!("No se pudo ejecutar «{program}»: {e}"),
                };
                if message != last_spawn_error {
                    sink(json!({ "event": "error", "kind": "spawn", "message": message }));
                    last_spawn_error = message;
                }
                failures += 1;
                sleep_unless_stopped(policy.delay(failures), stop);
                continue;
            }
        };
        last_spawn_error.clear();
        attempt += 1;
        let stdout = child.stdout.take();
        let stderr_tail = Arc::new(Mutex::new(VecDeque::<String>::new()));
        if let Some(err) = child.stderr.take() {
            let tail = stderr_tail.clone();
            std::thread::spawn(move || {
                for line in BufReader::new(err).lines().map_while(Result::ok) {
                    if let Ok(mut t) = tail.lock() {
                        if t.len() == STDERR_LINES {
                            t.pop_front();
                        }
                        t.push_back(line.trim().to_string());
                    }
                }
            });
        }
        *stdin_slot.lock().unwrap() = child.stdin.take();
        *child_slot.lock().unwrap() = Some(child);
        if stop.load(Ordering::SeqCst) {
            // stop() ran between the spawn and the slot being filled: it saw nothing to stop
            drop(stdin_slot.lock().unwrap().take());
            if let Some(c) = child_slot.lock().unwrap().as_mut() {
                let _ = c.kill();
            }
        }
        let started = Instant::now();
        sink(json!({ "event": "watcher_started", "attempt": attempt }));
        if let Some(out) = stdout {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                if let Some(ev) = parse_line(&line) {
                    sink(ev);
                }
            }
        }
        let code = child_slot.lock().unwrap().take().and_then(|mut c| c.wait().ok()).and_then(|s| s.code());
        drop(stdin_slot.lock().unwrap().take());
        if stop.load(Ordering::SeqCst) {
            break;
        }
        failures = if started.elapsed() >= policy.healthy_after { 1 } else { failures + 1 };
        let wait = policy.delay(failures);
        let tail = stderr_tail.lock().map(|t| t.iter().cloned().collect::<Vec<_>>().join(" | ")).unwrap_or_default();
        sink(json!({ "event": "watcher_exited", "code": code, "restart_in_ms": wait.as_millis() as u64, "stderr": tail }));
        sleep_unless_stopped(wait, stop);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::mpsc;

    fn design_request() -> DesignRequest {
        DesignRequest {
            pier: None,
            r: 4.86,
            drift_factor: 4.131,
            combos: vec!["Comb1".into(), "Comb2".into()],
            seismic: vec!["SX".into(), "SY".into()],
            signs: vec![],
            mua_at: None,
            criterio: None,
            redundante: false,
            basements: 0,
            out_dir: "salida".into(),
        }
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("placaia_live_{}_{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    // ---- command and config --------------------------------------------------------------

    #[test]
    fn the_config_carries_exactly_what_the_engineer_chose() {
        let cfg = config_json(&design_request());
        assert_eq!(cfg, json!({"r": 4.86, "drift_factor": 4.131, "combos": ["Comb1", "Comb2"], "seismic_cases": ["SX", "SY"]}));

        let mut req = design_request();
        req.signs = vec!["inverted".into()];
        req.mua_at = Some("critical_max".into());
        req.pier = Some(" P1 ".into());
        let cfg = config_json(&req);
        assert_eq!(cfg["signs"], json!(["inverted"]));
        assert_eq!(cfg["mua_at"], "critical_max");
        assert_eq!(cfg["piers"], json!(["P1"]));
    }

    #[test]
    fn the_config_carries_the_design_criterion_and_redundancy_only_when_chosen() {
        let mut req = design_request();
        req.criterio = Some("e060".into());
        req.redundante = true;
        let cfg = config_json(&req);
        assert_eq!((cfg["criterio"].as_str(), cfg["redundante"].as_bool()), (Some("e060"), Some(true)));
        let plain = config_json(&design_request());
        assert!(plain.get("criterio").is_none() && plain.get("redundante").is_none());
    }

    #[test]
    fn the_config_carries_the_basements_only_when_there_are_any() {
        assert!(config_json(&design_request()).get("basements").is_none());
        let mut req = design_request();
        req.basements = 2;
        assert_eq!(config_json(&req)["basements"], json!(2));
    }

    #[test]
    fn the_watch_command_streams_json_lines_and_exits_with_the_app() {
        let args = watch_args("C:/out", "C:/out/watch_config.json", 10.0);
        assert_eq!(
            args,
            ["watch", "--out=C:/out", "--config=C:/out/watch_config.json", "--interval=10", "--jsonl", "--exit-on-stdin-close"]
        );
    }

    #[test]
    fn prepare_writes_the_config_next_to_the_log_and_builds_the_command() {
        let dir = temp("prepare");
        let mut design = design_request();
        design.out_dir = dir.join("viva").to_string_lossy().into_owned();
        let spec = prepare(&LiveRequest { design, interval: Some(5.0) }).unwrap();
        assert!(spec.args.contains(&"--interval=5".to_string()), "{:?}", spec.args);
        let written: Value = serde_json::from_str(&std::fs::read_to_string(&spec.config_path).unwrap()).unwrap();
        assert_eq!(written["r"], 4.86);
        assert!(spec.config_path.ends_with(CONFIG_FILE));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prepare_rejects_what_the_one_off_design_rejects() {
        let mut design = design_request();
        design.combos.clear();
        let e = prepare(&LiveRequest { design, interval: None }).unwrap_err();
        assert!(e.contains("combinación"), "{e}");
        let mut design = design_request();
        design.r = 0.5;
        assert!(prepare(&LiveRequest { design, interval: None }).unwrap_err().contains("R debe"));
    }

    #[test]
    fn prepare_rejects_an_interval_that_would_hammer_etabs() {
        let dir = temp("interval");
        let mut design = design_request();
        design.out_dir = dir.to_string_lossy().into_owned();
        let e = prepare(&LiveRequest { design, interval: Some(0.2) }).unwrap_err();
        assert!(e.contains("intervalo"), "{e}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_live_request_reads_the_design_fields_flat_plus_the_interval() {
        let req: LiveRequest = serde_json::from_value(json!({
            "pier": null, "r": 4.86, "drift_factor": 4.131, "combos": ["C1"], "seismic": ["SX"],
            "signs": [], "mua_at": "base", "out_dir": "salida", "interval": 15
        }))
        .unwrap();
        assert_eq!(req.interval, Some(15.0));
        assert_eq!(req.design.combos, ["C1"]);
    }

    // ---- line parsing --------------------------------------------------------------------

    #[test]
    fn event_lines_pass_through_and_blank_lines_are_dropped() {
        let line = r#"{"event":"pier_designed","pier":"P1","kg":812.5,"complete":true}"#;
        let ev = parse_line(&format!("  {line}\r\n")).unwrap();
        assert_eq!(ev["event"], "pier_designed");
        assert_eq!(ev["kg"], 812.5);
        assert!(parse_line("   \r\n").is_none());
    }

    #[test]
    fn anything_else_the_child_prints_is_kept_as_an_output_event() {
        let ev = parse_line("Traceback (most recent call last):").unwrap();
        assert_eq!(ev, json!({"event": "output", "text": "Traceback (most recent call last):"}));
        // JSON without an `event` is not one of ours
        assert_eq!(parse_line(r#"{"x":1}"#).unwrap()["event"], "output");
        assert_eq!(parse_line("[1,2]").unwrap()["event"], "output");
        let long = "x".repeat(2000);
        assert_eq!(parse_line(&long).unwrap()["text"].as_str().unwrap().len(), 500);
    }

    #[test]
    fn restart_delay_doubles_and_is_capped() {
        let p = RestartPolicy { base: Duration::from_secs(2), max: Duration::from_secs(30), ..RestartPolicy::default() };
        let secs: Vec<u64> = (1..=6).map(|n| p.delay(n).as_secs()).collect();
        assert_eq!(secs, [2, 4, 8, 16, 30, 30]);
        assert_eq!(p.delay(0).as_secs(), 2);
    }

    // ---- supervision with a fake CLI -------------------------------------------------------

    /// A throwaway program that logs its arguments, prints canned stdout/stderr and either exits
    /// or (with `wait_for_stdin`) keeps running until its stdin is closed.
    struct FakeWatcher {
        dir: PathBuf,
        program: String,
    }

    impl FakeWatcher {
        fn new(name: &str, stdout: &str, stderr: &str, code: i32, wait_for_stdin: bool) -> Self {
            let dir = temp(name);
            std::fs::write(dir.join("stdout.txt"), stdout).unwrap();
            std::fs::write(dir.join("stderr.txt"), stderr).unwrap();
            let script = dir.join(if cfg!(windows) { "placaia.cmd" } else { "placaia.sh" });
            let body = if cfg!(windows) {
                let wait = if wait_for_stdin { "findstr \"^\" >nul\r\n" } else { "" };
                format!("@echo off\r\necho %* >> \"%~dp0args.log\"\r\ntype \"%~dp0stdout.txt\"\r\ntype \"%~dp0stderr.txt\" 1>&2\r\n{wait}exit /b {code}\r\n")
            } else {
                let wait = if wait_for_stdin { "cat >/dev/null\n" } else { "" };
                format!("#!/bin/sh\nd=$(dirname \"$0\")\necho \"$@\" >> \"$d/args.log\"\ncat \"$d/stdout.txt\"\ncat \"$d/stderr.txt\" >&2\n{wait}exit {code}\n")
            };
            std::fs::write(&script, body).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            Self { dir, program: script.to_string_lossy().into_owned() }
        }

        fn starts(&self) -> usize {
            std::fs::read_to_string(self.dir.join("args.log")).unwrap_or_default().lines().count()
        }
    }

    impl Drop for FakeWatcher {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn fast() -> RestartPolicy {
        RestartPolicy {
            base: Duration::from_millis(20),
            max: Duration::from_millis(80),
            healthy_after: Duration::from_secs(60),
            grace: Duration::from_secs(5),
        }
    }

    fn channel_sink() -> (Sink, mpsc::Receiver<Value>) {
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        (Arc::new(move |v| drop(tx.lock().unwrap().send(v))), rx)
    }

    fn next_matching(rx: &mpsc::Receiver<Value>, wanted: &str) -> Value {
        loop {
            let ev = rx.recv_timeout(Duration::from_secs(20)).expect("event");
            if ev["event"] == wanted {
                return ev;
            }
        }
    }

    #[test]
    fn lines_are_relayed_in_order_as_they_are_printed() {
        let out = "{\"event\":\"model_opened\",\"model\":\"edificio.EDB\"}\n{\"event\":\"pier_designed\",\"pier\":\"P1\"}\n";
        let fake = FakeWatcher::new("relay", out, "", 0, true);
        let (sink, rx) = channel_sink();
        let sup = Supervisor::start(fake.program.clone(), vec!["watch".into(), "--jsonl".into()], fast(), sink);
        assert_eq!(next_matching(&rx, "watcher_started")["attempt"], 1);
        assert_eq!(next_matching(&rx, "model_opened")["model"], "edificio.EDB");
        assert_eq!(next_matching(&rx, "pier_designed")["pier"], "P1");
        sup.stop();
        sup.join();
    }

    #[test]
    fn stopping_closes_stdin_so_the_watcher_ends_by_itself_and_is_not_restarted() {
        let fake = FakeWatcher::new("stop", "{\"event\":\"heartbeat\",\"state\":\"up_to_date\"}\n", "", 0, true);
        let (sink, rx) = channel_sink();
        let sup = Supervisor::start(fake.program.clone(), vec!["watch".into()], fast(), sink);
        next_matching(&rx, "heartbeat");
        assert!(sup.is_running());
        sup.stop();
        assert!(!sup.is_running());
        sup.join();
        assert_eq!(fake.starts(), 1, "a stopped watcher must not come back");
        while let Ok(ev) = rx.try_recv() {
            assert_ne!(ev["event"], "watcher_exited", "a requested stop is not a crash");
        }
    }

    #[test]
    fn a_watcher_that_dies_is_restarted_and_reports_why() {
        let fake = FakeWatcher::new("restart", "{\"event\":\"heartbeat\"}\n", "ModuleNotFoundError: placaia", 1, false);
        let (sink, rx) = channel_sink();
        let sup = Supervisor::start(fake.program.clone(), vec!["watch".into()], fast(), sink);
        let exited = next_matching(&rx, "watcher_exited");
        assert_eq!(exited["code"], 1);
        assert!(exited["stderr"].as_str().unwrap().contains("ModuleNotFoundError"), "{exited}");
        assert!(exited["restart_in_ms"].as_u64().unwrap() >= 20);
        assert_eq!(next_matching(&rx, "watcher_started")["attempt"], 2);
        assert_eq!(next_matching(&rx, "watcher_started")["attempt"], 3);
        sup.stop();
        sup.join();
        assert!(fake.starts() >= 3);
    }

    #[test]
    fn a_missing_program_is_reported_once_and_keeps_retrying_quietly() {
        let (sink, rx) = channel_sink();
        let sup = Supervisor::start("placaia-que-no-existe-en-este-equipo".into(), vec![], fast(), sink);
        let err = next_matching(&rx, "error");
        assert_eq!(err["kind"], "spawn");
        assert!(err["message"].as_str().unwrap().contains("No se encontró"), "{err}");
        std::thread::sleep(Duration::from_millis(300));
        sup.stop();
        sup.join();
        let repeated = std::iter::from_fn(|| rx.try_recv().ok()).filter(|e| e["event"] == "error").count();
        assert_eq!(repeated, 0, "the same spawn error must not flood the log");
    }
}
