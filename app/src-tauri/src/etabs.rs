//! "Desde ETABS": runs the PlacaIA command line (`placaia status|displacement|design|building --json`)
//! as a child process and parses its JSON. The app never talks to ETABS and never computes: the
//! Python adapter reads the open model and the engine designs; this module only launches it and
//! reports what it printed. Free of Tauri types so it is testable with a fake CLI (no ETABS).

use std::collections::BTreeMap;
use std::path::Path;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Environment variable that overrides every other way of locating the CLI.
pub const CLI_ENV: &str = "PLACAIA_CLI";
const SETTINGS_FILE: &str = "settings.json";
const SETTING_KEY: &str = "placaia_cli";
const DEFAULT_PROGRAM: &str = "placaia";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CliSource {
    Env,
    Setting,
    Path,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CliInfo {
    pub program: String,
    pub source: CliSource,
}

/// Where the CLI is: the environment variable, else the setting saved in the app data folder,
/// else `placaia` on PATH. Blank values count as absent.
/// The CLI setting must name the `placaia` program, never a model file: ETABS models are opened in
/// ETABS itself and the CLI reads whichever model is open there.
pub fn validate_cli_path(path: &str) -> Result<(), String> {
    let lower = path.trim().to_lowercase();
    if [".edb", ".e2k", ".$et", ".json", ".xlsx", ".csv"].iter().any(|ext| lower.ends_with(ext)) {
        return Err(format!(
            r"«{}» es un archivo de datos, no el programa placaia. Abra el modelo en ETABS e indique aquí la ruta de placaia.exe (por ejemplo D:\proyectos\placaia\.venv\Scripts\placaia.exe).",
            path.trim()
        ));
    }
    Ok(())
}

pub fn resolve_cli(env: Option<&str>, setting: Option<&str>) -> CliInfo {
    let clean = |v: Option<&str>| v.map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
    if let Some(program) = clean(env) {
        return CliInfo { program, source: CliSource::Env };
    }
    if let Some(program) = clean(setting).filter(|p| validate_cli_path(p).is_ok()) {
        return CliInfo { program, source: CliSource::Setting };
    }
    CliInfo { program: DEFAULT_PROGRAM.into(), source: CliSource::Path }
}

/// The CLI to run now, reading the environment and the setting stored in `data_dir`.
pub fn current_cli(data_dir: &Path) -> CliInfo {
    resolve_cli(std::env::var(CLI_ENV).ok().as_deref(), read_setting(data_dir).as_deref())
}

fn read_setting(data_dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(data_dir.join(SETTINGS_FILE)).ok()?;
    let doc: Value = serde_json::from_str(&text).ok()?;
    doc.get(SETTING_KEY)?.as_str().map(str::to_string)
}

/// Save (or clear, with `None`/blank) the CLI path. Other keys of the settings file are kept.
pub fn write_setting(data_dir: &Path, program: Option<&str>) -> Result<(), String> {
    let path = data_dir.join(SETTINGS_FILE);
    let mut doc: serde_json::Map<String, Value> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    match program.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => doc.insert(SETTING_KEY.into(), Value::String(p.into())),
        None => doc.remove(SETTING_KEY),
    };
    std::fs::create_dir_all(data_dir).map_err(|e| format!("No se pudo guardar la configuración: {e}"))?;
    let text = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("No se pudo guardar la configuración: {e}"))
}

// ---- running the CLI -------------------------------------------------------------------------

fn error_for(kind: &str, message: &str) -> String {
    match kind {
        "etabs_not_open" => "ETABS no está abierto: abre el modelo en ETABS y vuelve a intentarlo.".into(),
        "not_analysed" => "El modelo abierto no tiene resultados: ejecuta el análisis en ETABS y vuelve a intentarlo.".into(),
        _ => format!("placaia: {message}"),
    }
}

fn not_found(program: &str) -> String {
    format!(
        "No se encontró el programa «{program}». Instala la herramienta de línea de comandos de PlacaIA \
         (el paquete Python placaia) o indica su ruta en «Ruta de placaia» o en la variable PLACAIA_CLI."
    )
}

/// The JSON document on stdout. The CLI promises one document; if something stray got in front of it
/// the last non-empty line is tried as well.
fn parse_stdout(stdout: &str) -> Option<Value> {
    let text = stdout.trim();
    serde_json::from_str(text)
        .ok()
        .or_else(|| text.lines().rev().find(|l| !l.trim().is_empty()).and_then(|l| serde_json::from_str(l.trim()).ok()))
}

fn stderr_tail(stderr: &str) -> String {
    let lines: Vec<&str> = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    lines[lines.len().saturating_sub(3)..].join(" | ")
}

/// Run `program args…`. Exit 0 (complete) and 1 (designed, incomplete) return the JSON; exit 2 and
/// anything unreadable become a Spanish error.
fn run_cli(program: &str, args: &[String]) -> Result<Value, String> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flashing over the app
    }
    let out = cmd.output().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => not_found(program),
        _ => format!("No se pudo ejecutar «{program}»: {e}"),
    })?;
    let code = out.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    match parse_stdout(&stdout) {
        Some(doc) => {
            if let Some(message) = doc.get("error").and_then(Value::as_str) {
                let kind = doc.get("kind").and_then(Value::as_str).unwrap_or("error");
                return Err(error_for(kind, message));
            }
            if code == 0 || code == 1 {
                Ok(doc)
            } else {
                Err(format!("placaia terminó con error (código {code}). {}", stderr_tail(&stderr)))
            }
        }
        None => {
            let tail = stderr_tail(&stderr);
            Err(format!(
                "placaia terminó con error (código {code}) y no devolvió datos legibles.{}",
                if tail.is_empty() { String::new() } else { format!(" {tail}") }
            ))
        }
    }
}

fn parse<T: for<'de> Deserialize<'de>>(doc: Value) -> Result<T, String> {
    serde_json::from_value(doc).map_err(|e| format!("La respuesta de placaia no tiene el formato esperado: {e}"))
}

// ---- status ----------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct EtabsStatus {
    pub model: String,
    pub version: Option<String>,
    pub analysed: bool,
    pub piers: Vec<String>,
    /// Top-down, as ETABS lists them.
    pub stories: Vec<String>,
    pub combos: Vec<String>,
}

pub fn status(cli: &str) -> Result<EtabsStatus, String> {
    parse(run_cli(cli, &["status".into(), "--json".into()])?)
}

// ---- displacement ----------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct EtabsDisplacement {
    pub pier: String,
    pub hm_m: f64,
    pub two_stories_m: f64,
    /// Elastic top displacement (cm) of the governing case: δu is this times the engineer's factor.
    pub top_elastic_displacement_cm: f64,
    pub seismic_case: String,
    pub per_case: BTreeMap<String, f64>,
}

fn check_names(what: &str, names: &[String]) -> Result<(), String> {
    if names.is_empty() {
        return Err(format!("Elige al menos {what}."));
    }
    if names.iter().any(|n| n.trim().is_empty() || n.contains(',')) {
        return Err(format!("Los nombres de {what} no pueden estar vacíos ni llevar comas."));
    }
    Ok(())
}

pub fn displacement(cli: &str, pier: &str, cases: &[String]) -> Result<EtabsDisplacement, String> {
    if pier.trim().is_empty() {
        return Err("Elige la placa.".into());
    }
    check_names("un caso sísmico", cases)?;
    let args = vec!["displacement".into(), format!("--pier={pier}"), format!("--cases={}", cases.join(",")), "--json".into()];
    parse(run_cli(cli, &args)?)
}

// ---- design ----------------------------------------------------------------------------------

/// What the engineer chose in "Desde ETABS". R, the δu factor, the combinations and the seismic
/// cases are theirs: nothing here has a default.
#[derive(Debug, Clone, Deserialize)]
pub struct DesignRequest {
    /// One pier, or `None` for every wall of the model.
    pub pier: Option<String>,
    pub r: f64,
    pub drift_factor: f64,
    pub combos: Vec<String>,
    pub seismic: Vec<String>,
    /// Confirmed sign conventions; empty designs for both.
    #[serde(default)]
    pub signs: Vec<String>,
    /// `base` (default) or `critical_max`.
    pub mua_at: Option<String>,
    pub out_dir: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Layout {
    pub core_bar: String,
    pub core_spacing: f64,
    pub core_length: f64,
    pub web_bar: String,
    pub web_spacing: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ShearStory {
    pub story: String,
    pub bar: String,
    pub spacing: f64,
    pub ok: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Steel {
    pub total_kg: f64,
}

/// One story group of a pier: the layout the engine found (or why it found none) and its checks.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct GroupOutcome {
    pub stories: Vec<String>,
    pub title: Option<String>,
    pub found: bool,
    pub reason: Option<String>,
    pub layout: Option<Layout>,
    pub max_demand_capacity: BTreeMap<String, f64>,
    pub biaxial_demand_capacity: BTreeMap<String, f64>,
    pub flexure_ok: bool,
    pub biaxial_ok: bool,
    pub shear: Vec<ShearStory>,
    pub shear_ok: bool,
    pub boundary_needed_cm: f64,
    pub cores_failing_hx: Vec<Value>,
    pub steel: Option<Steel>,
    /// PlacaIA section file of the group: what "Abrir" loads.
    pub section: Option<String>,
    pub dxf: Option<String>,
    pub memoria: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct PierOutcome {
    pub pier: String,
    pub found: bool,
    pub complete: bool,
    pub hm_m: Option<f64>,
    pub delta_u_cm: Option<f64>,
    pub seismic_case: Option<String>,
    pub steel_total_kg: f64,
    pub infeasible_stories: Vec<String>,
    pub advice: Option<String>,
    pub groups: Vec<GroupOutcome>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct DesignOutcome {
    pub out_dir: String,
    pub piers: Vec<PierOutcome>,
    /// Piers the building run left out (columns, non-orthogonal walls) with the reason.
    pub skipped: BTreeMap<String, String>,
    pub takeoff: Option<String>,
    pub steel_total_kg: f64,
    pub complete: bool,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct BuildingDoc {
    designed: BTreeMap<String, PierOutcome>,
    skipped: BTreeMap<String, String>,
    takeoff: Option<String>,
    steel_total_kg: f64,
    complete: bool,
}

fn validate(req: &DesignRequest) -> Result<(), String> {
    if !(req.r.is_finite() && req.r >= 1.0) {
        return Err("R debe ser al menos 1.".into());
    }
    if !(req.drift_factor.is_finite() && req.drift_factor > 0.0) {
        return Err("El factor de δu debe ser positivo.".into());
    }
    check_names("una combinación de diseño", &req.combos)?;
    check_names("un caso sísmico", &req.seismic)?;
    if let Some(s) = req.signs.iter().find(|s| !matches!(s.as_str(), "as_exported" | "inverted")) {
        return Err(format!("Signo desconocido: {s}."));
    }
    if let Some(m) = req.mua_at.as_deref()
        && !matches!(m, "base" | "critical_max")
    {
        return Err(format!("Criterio de Mua desconocido: {m}."));
    }
    if req.out_dir.trim().is_empty() {
        return Err("Elige la carpeta de salida.".into());
    }
    Ok(())
}

fn pier_of(req: &DesignRequest) -> Option<&str> {
    req.pier.as_deref().map(str::trim).filter(|p| !p.is_empty())
}

/// `placaia design --pier P …` for one wall, `placaia building …` for all of them.
fn design_args(req: &DesignRequest) -> Vec<String> {
    let mut args: Vec<String> = Vec::new();
    match pier_of(req) {
        Some(p) => {
            args.push("design".into());
            args.push(format!("--pier={p}"));
        }
        None => args.push("building".into()),
    }
    args.push(format!("--out={}", req.out_dir.trim()));
    args.push(format!("--r={}", req.r));
    args.push(format!("--drift={}", req.drift_factor));
    args.push(format!("--combos={}", req.combos.join(",")));
    args.push(format!("--seismic={}", req.seismic.join(",")));
    for s in &req.signs {
        args.push(format!("--sign={s}"));
    }
    if let Some(m) = req.mua_at.as_deref() {
        args.push(format!("--mua={m}"));
    }
    args.push("--json".into());
    args
}

/// Design one pier or the whole building with the open ETABS model. Slow (minutes): call off the UI thread.
pub fn design(cli: &str, req: &DesignRequest) -> Result<DesignOutcome, String> {
    validate(req)?;
    let doc = run_cli(cli, &design_args(req))?;
    let out_dir = req.out_dir.trim().to_string();
    if pier_of(req).is_some() {
        let mut pier: PierOutcome = parse(doc)?;
        if pier.pier.is_empty() {
            pier.pier = pier_of(req).unwrap_or_default().to_string();
        }
        let (steel, complete) = (pier.steel_total_kg, pier.complete);
        return Ok(DesignOutcome { out_dir, piers: vec![pier], skipped: BTreeMap::new(), takeoff: None, steel_total_kg: steel, complete });
    }
    let b: BuildingDoc = parse(doc)?;
    let piers = b.designed.into_iter().map(|(name, mut p)| {
        p.pier = name;
        p
    });
    Ok(DesignOutcome {
        out_dir,
        piers: piers.collect(),
        skipped: b.skipped,
        takeoff: b.takeoff,
        steel_total_kg: b.steel_total_kg,
        complete: b.complete,
    })
}

// ---- improve ---------------------------------------------------------------------------------

/// `placaia improve` for one wall: the design parameters the engineer already chose, plus the
/// `resultado_design.json` of that design when it is known (it saves designing the wall again).
#[derive(Debug, Clone, Deserialize)]
pub struct ImproveRequest {
    #[serde(flatten)]
    pub design: DesignRequest,
    pub baseline: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AlternativeFiles {
    pub sections: Vec<String>,
    pub dxf: Vec<String>,
    pub memoria: Vec<String>,
}

/// One way of designing the pier (or the current design), as the engine evaluated it. The ranking,
/// the deltas and the flags come from the CLI; nothing is computed here.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Alternative {
    pub id: String,
    pub label: String,
    /// `baseline`, `groups`, `grid` or `mua`.
    pub kind: String,
    pub changes: Vec<String>,
    /// Mua criterion and section changes are the engineer's call: shown, never suggested.
    pub requires_engineer_decision: bool,
    pub decision: Option<String>,
    pub note: Option<String>,
    pub found: bool,
    pub complete: bool,
    pub shear_ok: bool,
    pub steel_total_kg: f64,
    pub max_demand_capacity: f64,
    pub delta_steel_kg: f64,
    pub delta_max_demand_capacity: f64,
    pub rank: u32,
    pub files: AlternativeFiles,
    pub run_id: Option<String>,
    /// Mua criterion this design used (`base` or `critical_max`).
    pub mua_at: Option<String>,
    /// `resultado_design.json` of this design: the baseline of a later improvement.
    pub design_file: Option<String>,
    /// The full pier outcome (groups and their files): what replaces the row when it is used.
    pub design: Option<PierOutcome>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ThicknessGroup {
    pub stories: Vec<String>,
    pub failing_stories: Vec<String>,
    pub current_thickness_cm: f64,
    /// `None` when even the largest step tried does not carry the shear.
    pub needed_thickness_cm: Option<f64>,
    pub found: bool,
}

/// Web thickness the engine's shear design accepts where Vn max is exceeded. A suggestion about the
/// model: never applied, never written to ETABS.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SectionChange {
    pub found: bool,
    pub groups: Vec<ThicknessGroup>,
    pub step_cm: f64,
    pub max_extra_cm: f64,
    pub requires_engineer_decision: bool,
    pub applied: bool,
    pub note: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ImproveOutcome {
    pub pier: String,
    pub mua_at: String,
    pub baseline: Alternative,
    pub alternatives: Vec<Alternative>,
    /// Ids, best first (the current design included).
    pub ranking: Vec<String>,
    pub suggested: Option<String>,
    pub notes: Vec<String>,
    pub section_change: Option<SectionChange>,
}

/// `placaia improve --pier P …`. Slow (it designs the wall several times): call off the UI thread.
pub fn improve(cli: &str, req: &ImproveRequest) -> Result<ImproveOutcome, String> {
    validate(&req.design)?;
    let pier = pier_of(&req.design).ok_or("Elige la placa que quieres mejorar.")?;
    let mut args: Vec<String> = vec!["improve".into(), format!("--pier={pier}")];
    args.extend(design_args(&req.design).into_iter().skip(2)); // keep --out … --json, drop `design --pier=`
    if let Some(b) = req.baseline.as_deref().map(str::trim).filter(|b| !b.is_empty()) {
        args.insert(args.len() - 1, format!("--baseline={b}")); // before --json
    }
    parse(run_cli(cli, &args)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A throwaway "placaia" that logs its arguments, prints a canned stdout/stderr and exits with a code.
    struct FakeCli {
        dir: PathBuf,
        program: String,
    }

    impl FakeCli {
        fn new(name: &str, stdout: &str, stderr: &str, code: i32) -> Self {
            let dir = std::env::temp_dir().join(format!("placaia_etabs_{}_{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("stdout.txt"), stdout).unwrap();
            std::fs::write(dir.join("stderr.txt"), stderr).unwrap();
            let script = dir.join(if cfg!(windows) { "placaia.cmd" } else { "placaia.sh" });
            let body = if cfg!(windows) {
                format!("@echo off\r\necho %* >> \"%~dp0args.log\"\r\ntype \"%~dp0stdout.txt\"\r\ntype \"%~dp0stderr.txt\" 1>&2\r\nexit /b {code}\r\n")
            } else {
                format!("#!/bin/sh\nd=$(dirname \"$0\")\necho \"$@\" >> \"$d/args.log\"\ncat \"$d/stdout.txt\"\ncat \"$d/stderr.txt\" >&2\nexit {code}\n")
            };
            std::fs::write(&script, body).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            Self { dir, program: script.to_string_lossy().into_owned() }
        }

        fn ok(name: &str, stdout: &str) -> Self {
            Self::new(name, stdout, "", 0)
        }

        /// What the CLI was called with (one line per call).
        fn calls(&self) -> String {
            std::fs::read_to_string(self.dir.join("args.log")).unwrap_or_default()
        }
    }

    impl Drop for FakeCli {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn request(pier: Option<&str>) -> DesignRequest {
        DesignRequest {
            pier: pier.map(str::to_string),
            r: 4.86,
            drift_factor: 4.131,
            combos: vec!["Comb1".into(), "Comb2".into()],
            seismic: vec!["SX".into(), "SY".into()],
            signs: vec![],
            mua_at: None,
            out_dir: "salida".into(),
        }
    }

    const STATUS: &str = r#"{"model":"edificio.EDB","version":"22.1","units":12,"analysed":true,
        "piers":["P1","P2"],"stories":["N3","N2","N1"],"combos":["Comb1","Comb2"]}"#;

    const GROUP: &str = r#"{"stories":["N1","N2"],"title":"N1-N2","found":true,
        "layout":{"core_bar":"3/4\"","core_spacing":10.0,"core_length":60.0,"web_bar":"1/2\"","web_spacing":20.0},
        "max_demand_capacity":{"as_exported":0.81,"inverted":0.77},
        "biaxial_demand_capacity":{"as_exported":0.9,"inverted":0.85},
        "flexure_ok":true,"biaxial_ok":true,"shear_ok":true,"boundary_needed_cm":45.0,
        "shear":[{"story":"N1","bar":"3/8\"","spacing":15.0,"ok":true,"vu":30.0}],
        "cores_failing_hx":[],"steel":{"total_kg":1234.5,"net_kg":1200.0},
        "section":"C:/out/P1/P1_N1-N2.json","dxf":"C:/out/P1/P1_N1-N2.dxf","memoria":"C:/out/P1/memoria.xlsx"}"#;

    #[test]
    fn the_cli_comes_from_the_env_then_the_saved_setting_then_the_path() {
        assert_eq!(resolve_cli(Some("C:/x/placaia.exe"), Some("D:/y")), CliInfo { program: "C:/x/placaia.exe".into(), source: CliSource::Env });
        assert_eq!(resolve_cli(None, Some(" D:/y/placaia.exe ")), CliInfo { program: "D:/y/placaia.exe".into(), source: CliSource::Setting });
        assert_eq!(resolve_cli(Some("  "), None), CliInfo { program: "placaia".into(), source: CliSource::Path });
        assert_eq!(resolve_cli(None, Some("")).source, CliSource::Path);
    }

    #[test]
    fn the_setting_is_stored_in_the_data_folder_and_can_be_cleared() {
        let dir = std::env::temp_dir().join(format!("placaia_etabs_{}_settings", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(read_setting(&dir), None);
        write_setting(&dir, Some("C:/herramientas/placaia.exe")).unwrap();
        assert_eq!(read_setting(&dir).as_deref(), Some("C:/herramientas/placaia.exe"));
        std::fs::write(dir.join(SETTINGS_FILE), r#"{"placaia_cli":"a","otra":1}"#).unwrap();
        write_setting(&dir, None).unwrap();
        assert_eq!(read_setting(&dir), None);
        assert!(std::fs::read_to_string(dir.join(SETTINGS_FILE)).unwrap().contains("\"otra\""));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn status_parses_the_model_summary() {
        let cli = FakeCli::ok("status", STATUS);
        let s = status(&cli.program).unwrap();
        assert_eq!((s.model.as_str(), s.analysed), ("edificio.EDB", true));
        assert_eq!(s.piers, ["P1", "P2"]);
        assert_eq!(s.stories, ["N3", "N2", "N1"]);
        assert_eq!(s.combos, ["Comb1", "Comb2"]);
        assert!(cli.calls().contains("status --json"), "{}", cli.calls());
    }

    #[test]
    fn a_missing_cli_is_explained_in_spanish() {
        let e = status("placaia-que-no-existe-en-este-equipo").unwrap_err();
        assert!(e.contains("No se encontró") && e.contains("PLACAIA_CLI"), "{e}");
    }

    #[test]
    fn etabs_closed_and_not_analysed_have_their_own_messages() {
        let closed = FakeCli::new("closed", r#"{"error":"ETABS no está abierto","kind":"etabs_not_open"}"#, "placaia: ETABS", 2);
        assert!(status(&closed.program).unwrap_err().contains("ETABS no está abierto: abre el modelo"));
        let locked = FakeCli::new("locked", r#"{"error":"x","kind":"not_analysed"}"#, "", 2);
        assert!(status(&locked.program).unwrap_err().contains("ejecuta el análisis"));
        let other = FakeCli::new("other", r#"{"error":"el pier PZ no tiene muros","kind":"error"}"#, "", 2);
        assert_eq!(status(&other.program).unwrap_err(), "placaia: el pier PZ no tiene muros");
    }

    #[test]
    fn unreadable_output_reports_the_exit_code_and_the_end_of_stderr() {
        let cli = FakeCli::new("crash", "Traceback...", "line1\nImportError: no comtypes\n", 3);
        let e = status(&cli.program).unwrap_err();
        assert!(e.contains("código 3") && e.contains("ImportError: no comtypes"), "{e}");
    }

    #[test]
    fn stray_lines_before_the_json_do_not_break_parsing() {
        let cli = FakeCli::ok("stray", &format!("aviso de una librería\n{}", STATUS.replace('\n', " ")));
        assert_eq!(status(&cli.program).unwrap().model, "edificio.EDB");
    }

    #[test]
    fn displacement_asks_for_the_cases_and_parses_hm_and_the_elastic_top_displacement() {
        let cli = FakeCli::ok(
            "disp",
            r#"{"pier":"P1","hm_m":24.3,"stories_m":{"N1":[0,3]},"two_stories_m":6.0,
                "top_elastic_displacement_cm":1.234,"seismic_case":"SX","per_case":{"SX":1.234,"SY":0.9}}"#,
        );
        let d = displacement(&cli.program, "P1", &["SX".into(), "SY".into()]).unwrap();
        assert_eq!((d.hm_m, d.top_elastic_displacement_cm, d.seismic_case.as_str()), (24.3, 1.234, "SX"));
        assert_eq!(d.per_case["SY"], 0.9);
        let calls = cli.calls();
        assert!(calls.contains("displacement") && calls.contains("--pier=P1") && calls.contains("--cases=SX,SY") && calls.contains("--json"), "{calls}");
        assert!(displacement(&cli.program, "P1", &[]).unwrap_err().contains("caso sísmico"));
        assert!(displacement(&cli.program, " ", &["SX".into()]).is_err());
    }

    #[test]
    fn one_pier_runs_design_and_is_normalised_like_a_building_pier() {
        let doc = format!(
            r#"{{"pier":"P1","hm_m":24.3,"delta_u_cm":5.1,"seismic_case":"SX","found":true,"complete":true,
                "steel_total_kg":1234.5,"groups":[{GROUP}]}}"#
        );
        let cli = FakeCli::ok("one", &doc);
        let mut req = request(Some("P1"));
        req.signs = vec!["inverted".into()];
        req.mua_at = Some("critical_max".into());
        let out = design(&cli.program, &req).unwrap();
        let calls = cli.calls();
        for want in ["design", "--pier=P1", "--out=salida", "--r=4.86", "--drift=4.131", "--combos=Comb1,Comb2", "--seismic=SX,SY", "--sign=inverted", "--mua=critical_max", "--json"] {
            assert!(calls.contains(want), "falta {want} en {calls}");
        }
        assert!(!calls.contains("building"));
        assert_eq!((out.out_dir.as_str(), out.complete, out.steel_total_kg), ("salida", true, 1234.5));
        let p = &out.piers[0];
        assert_eq!((p.pier.as_str(), p.hm_m, p.delta_u_cm), ("P1", Some(24.3), Some(5.1)));
        let g = &p.groups[0];
        assert_eq!(g.section.as_deref(), Some("C:/out/P1/P1_N1-N2.json"));
        assert_eq!(g.layout.as_ref().unwrap().core_bar, "3/4\"");
        assert_eq!(g.biaxial_demand_capacity["inverted"], 0.85);
        assert_eq!((g.shear[0].spacing, g.steel.as_ref().unwrap().total_kg), (15.0, 1234.5));
    }

    #[test]
    fn all_piers_run_building_and_each_pier_is_named_from_the_map() {
        let doc = format!(
            r#"{{"model":"edificio.EDB","designed":{{"P2":{{"complete":false,"found":false,"hm_m":24.3,"delta_u_cm":5.1,
                "steel_total_kg":0.0,"infeasible_stories":["N2"],"groups":[{{"stories":["N2"],"found":false,"reason":"sin armado","boundary_needed_cm":80.0}}]}},
                "P1":{{"complete":true,"found":true,"hm_m":24.3,"delta_u_cm":5.1,"steel_total_kg":1234.5,"groups":[{GROUP}]}}}},
                "skipped":{{"C1":"no es un muro"}},"takeoff":"C:/out/metrado.xlsx","steel_total_kg":1234.5,"complete":false}}"#
        );
        let cli = FakeCli::new("all", &doc, "", 1); // designed but incomplete: still a result
        let out = design(&cli.program, &request(None)).unwrap();
        let calls = cli.calls();
        assert!(calls.contains("building") && !calls.contains("--pier") && !calls.contains("--sign") && !calls.contains("--mua"), "{calls}");
        assert_eq!(out.piers.iter().map(|p| p.pier.as_str()).collect::<Vec<_>>(), ["P1", "P2"]);
        assert!(!out.complete);
        assert_eq!(out.skipped["C1"], "no es un muro");
        assert_eq!(out.takeoff.as_deref(), Some("C:/out/metrado.xlsx"));
        let bad = &out.piers[1].groups[0];
        assert!(!bad.found && bad.reason.as_deref() == Some("sin armado") && bad.section.is_none());
        assert_eq!(out.piers[1].infeasible_stories, ["N2"]);
    }

    #[test]
    fn the_request_is_checked_before_launching_anything() {
        let cli = FakeCli::ok("never", "{}");
        let bad = |edit: fn(&mut DesignRequest)| {
            let mut r = request(Some("P1"));
            edit(&mut r);
            design(&cli.program, &r).unwrap_err()
        };
        assert!(bad(|r| r.r = 0.5).contains("R debe"));
        assert!(bad(|r| r.drift_factor = 0.0).contains("factor"));
        assert!(bad(|r| r.combos.clear()).contains("combinación"));
        assert!(bad(|r| r.seismic = vec!["SX,SY".into()]).contains("comas"));
        assert!(bad(|r| r.signs = vec!["raro".into()]).contains("Signo"));
        assert!(bad(|r| r.mua_at = Some("otro".into())).contains("Mua"));
        assert!(bad(|r| r.out_dir = "  ".into()).contains("carpeta"));
        assert_eq!(cli.calls(), "", "the CLI must not run for an invalid request");
    }

    const ALTERNATIVE_BASE: &str = r#""changes":[],"requires_engineer_decision":false,"decision":null,"note":null,
        "found":true,"complete":true,"shear_ok":true,"max_demand_capacity":0.8,"delta_max_demand_capacity":0.0,
        "files":{"sections":["C:/o/a.json"],"dxf":["C:/o/a.dxf"],"memoria":["C:/o/a.xlsx"]},"run_id":"r1",
        "mua_at":"base","design_file":"C:/o/mejoras_P4/a/resultado_design.json""#;

    fn improvement_doc() -> String {
        let design = format!(
            r#"{{"pier":"P4","found":true,"complete":true,"hm_m":24.3,"delta_u_cm":5.1,"steel_total_kg":100.0,"groups":[{GROUP}]}}"#
        );
        format!(
            r#"{{"pier":"P4","mua_at":"base","max_groups":2,
            "baseline":{{"id":"actual","label":"Diseño actual","kind":"baseline","steel_total_kg":120.0,"delta_steel_kg":0.0,"rank":2,{ALTERNATIVE_BASE},
                "design":{{"pier":"P4","found":true,"complete":true,"steel_total_kg":120.0,"groups":[]}}}},
            "alternatives":[
              {{"id":"groups_3","label":"3 grupos de pisos","kind":"groups","steel_total_kg":100.0,"delta_steel_kg":-20.0,"rank":1,{ALTERNATIVE_BASE},
                "design":{design}}},
              {{"id":"mua_critical_max","label":"Mua: máximo en el piso base","kind":"mua","steel_total_kg":125.0,"delta_steel_kg":5.0,"rank":3,
                "changes":["Criterio de Mua: base a máximo"],"requires_engineer_decision":true,"decision":"mua_criterion",
                "note":"El criterio de Mua es decisión del ingeniero","found":true,"complete":true,"shear_ok":true,
                "max_demand_capacity":0.8,"delta_max_demand_capacity":0.0,"files":{{"sections":[],"dxf":[],"memoria":[]}},"run_id":"r2","design":null}}],
            "ranking":["groups_3","actual","mua_critical_max"],"suggested":"groups_3","notes":["La grilla ya estaba extendida"],
            "section_change":{{"kind":"section_change","decision":"section_change","found":true,"step_cm":5,"max_extra_cm":50,
              "groups":[{{"stories":["N1","N2"],"failing_stories":["N1"],"current_thickness_cm":25.0,"needed_thickness_cm":30.0,"found":true}}],
              "requires_engineer_decision":true,"applied":false,"note":"Cambio estructural"}}}}"#
        )
        .replace('\n', " ")
    }

    fn improve_request(pier: &str) -> ImproveRequest {
        ImproveRequest { design: request(Some(pier)), baseline: None }
    }

    #[test]
    fn improving_a_pier_runs_improve_with_the_engineers_parameters_and_parses_the_comparison() {
        let cli = FakeCli::ok("improve", &improvement_doc());
        let mut req = improve_request("P4");
        req.design.signs = vec!["inverted".into()];
        req.design.mua_at = Some("critical_max".into());
        req.baseline = Some("C:/o/resultado_design.json".into());
        let out = improve(&cli.program, &req).unwrap();
        let calls = cli.calls();
        for want in ["improve", "--pier=P4", "--out=salida", "--r=4.86", "--drift=4.131", "--combos=Comb1,Comb2", "--seismic=SX,SY", "--sign=inverted", "--mua=critical_max", "--baseline=C:/o/resultado_design.json", "--json"] {
            assert!(calls.contains(want), "falta {want} en {calls}");
        }
        assert_eq!((out.pier.as_str(), out.suggested.as_deref()), ("P4", Some("groups_3")));
        assert_eq!(out.ranking, ["groups_3", "actual", "mua_critical_max"]);
        assert_eq!((out.baseline.id.as_str(), out.baseline.steel_total_kg, out.baseline.rank), ("actual", 120.0, 2));
        let best = &out.alternatives[0];
        assert_eq!((best.delta_steel_kg, best.requires_engineer_decision), (-20.0, false));
        let design = best.design.as_ref().unwrap();
        assert_eq!(design.groups[0].section.as_deref(), Some("C:/out/P1/P1_N1-N2.json"));
        assert_eq!(best.files.sections, ["C:/o/a.json"]);
        assert_eq!((best.mua_at.as_deref(), best.design_file.as_deref()), (Some("base"), Some("C:/o/mejoras_P4/a/resultado_design.json")));
        let mua = &out.alternatives[1];
        assert!(mua.requires_engineer_decision && mua.design.is_none());
        assert_eq!(mua.decision.as_deref(), Some("mua_criterion"));
        let sc = out.section_change.unwrap();
        assert!(sc.requires_engineer_decision && !sc.applied);
        assert_eq!((sc.groups[0].current_thickness_cm, sc.groups[0].needed_thickness_cm), (25.0, Some(30.0)));
        assert_eq!(out.notes.len(), 1);
    }

    #[test]
    fn improving_without_a_baseline_does_not_pass_one_and_accepts_an_incomplete_best_option() {
        let cli = FakeCli::new("improve1", &improvement_doc(), "", 1); // exit 1: designed but incomplete is still a result
        let out = improve(&cli.program, &improve_request("P4")).unwrap();
        let calls = cli.calls();
        assert!(!calls.contains("--baseline") && !calls.contains("--sign") && !calls.contains("--mua"), "{calls}");
        assert_eq!(out.alternatives.len(), 2);
    }

    #[test]
    fn improving_needs_one_pier_and_a_valid_request_before_launching_anything() {
        let cli = FakeCli::ok("improve_never", "{}");
        let mut all = improve_request("P4");
        all.design.pier = None;
        assert!(improve(&cli.program, &all).unwrap_err().contains("placa"));
        assert!(improve(&cli.program, &improve_request("  ")).unwrap_err().contains("placa"));
        let mut bad = improve_request("P4");
        bad.design.r = 0.2;
        assert!(improve(&cli.program, &bad).unwrap_err().contains("R debe"));
        assert_eq!(cli.calls(), "", "the CLI must not run for an invalid request");
    }

    #[test]
    fn improving_reports_etabs_closed_in_spanish() {
        let closed = FakeCli::new("improve_closed", r#"{"error":"x","kind":"etabs_not_open"}"#, "", 2);
        assert!(improve(&closed.program, &improve_request("P4")).unwrap_err().contains("ETABS no está abierto"));
    }

    #[test]
    fn the_improve_request_from_the_webview_flattens_the_design_fields() {
        let with: ImproveRequest = serde_json::from_str(
            r#"{"pier":"P4","r":4.86,"drift_factor":4.131,"combos":["A"],"seismic":["SX"],"mua_at":null,"out_dir":"C:/o","baseline":"C:/o/resultado_design.json"}"#,
        )
        .unwrap();
        assert_eq!((with.design.pier.as_deref(), with.baseline.as_deref()), (Some("P4"), Some("C:/o/resultado_design.json")));
        let without: ImproveRequest = serde_json::from_str(
            r#"{"pier":"P4","r":4.86,"drift_factor":4.131,"combos":["A"],"seismic":["SX"],"mua_at":null,"out_dir":"C:/o"}"#,
        )
        .unwrap();
        assert!(without.baseline.is_none());
    }

    #[test]
    fn request_json_from_the_webview_deserialises_with_optional_fields_missing() {
        let r: DesignRequest = serde_json::from_str(
            r#"{"pier":null,"r":4.86,"drift_factor":4.131,"combos":["A"],"seismic":["SX"],"mua_at":null,"out_dir":"C:/o"}"#,
        )
        .unwrap();
        assert!(r.pier.is_none() && r.signs.is_empty());
    }
}

#[cfg(test)]
mod cli_path_tests {
    use super::validate_cli_path;

    #[test]
    fn a_model_file_is_not_accepted_as_the_cli() {
        let err = validate_cli_path(r"D:\datos\EDIF FINAL-MODIFICADO.EDB").unwrap_err();
        assert!(err.contains("Abra el modelo en ETABS"));
        assert!(validate_cli_path(r"D:\proyectos\placaia\.venv\Scripts\placaia.exe").is_ok());
        assert!(validate_cli_path("placaia").is_ok());
    }

    #[test]
    fn a_saved_model_path_falls_back_to_the_cli_on_path() {
        let info = super::resolve_cli(None, Some(r"D:\datos\EDIF.EDB"));
        assert_eq!(info.program, "placaia");
    }
}
