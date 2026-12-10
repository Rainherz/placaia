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
const LAST_USED_KEY: &str = "etabs_last_used";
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
    read_string_setting(data_dir, SETTING_KEY)
}

/// One text value of the settings file (shared with the settings of the other external programs).
pub(crate) fn read_string_setting(data_dir: &Path, key: &str) -> Option<String> {
    let text = std::fs::read_to_string(data_dir.join(SETTINGS_FILE)).ok()?;
    let doc: Value = serde_json::from_str(&text).ok()?;
    doc.get(key)?.as_str().map(str::to_string)
}

/// Read the settings file, change it and write it back; keys the closure does not touch are kept.
pub(crate) fn update_settings(data_dir: &Path, edit: impl FnOnce(&mut serde_json::Map<String, Value>)) -> Result<(), String> {
    let path = data_dir.join(SETTINGS_FILE);
    let mut doc: serde_json::Map<String, Value> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    edit(&mut doc);
    std::fs::create_dir_all(data_dir).map_err(|e| format!("No se pudo guardar la configuración: {e}"))?;
    let text = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("No se pudo guardar la configuración: {e}"))
}

/// Save (or clear, with `None`/blank) the CLI path. Other keys of the settings file are kept.
pub fn write_setting(data_dir: &Path, program: Option<&str>) -> Result<(), String> {
    update_settings(data_dir, |doc| {
        match program.map(str::trim).filter(|p| !p.is_empty()) {
            Some(p) => doc.insert(SETTING_KEY.into(), Value::String(p.into())),
            None => doc.remove(SETTING_KEY),
        };
    })
}

// ---- last used values -------------------------------------------------------------------------

/// What the engineer last designed a model with. R and the δu factor cannot be derived from the model,
/// so the app offers these back, marked "confirmar": they are suggestions, never silent defaults.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct LastUsed {
    pub r: Option<f64>,
    pub drift_factor: Option<f64>,
    /// `regular` or `irregular`: how the δu factor was chosen (0.75 R or 0.85 R, E.030 Art. 31).
    pub regularity: Option<String>,
    /// Number of lowest stories that are basements.
    pub basements: Option<u32>,
}

/// One model file, however Windows spells its path (case, slash direction).
fn model_key(model: &str) -> String {
    model.trim().replace('\\', "/").to_lowercase()
}

pub fn read_last_used(data_dir: &Path, model: &str) -> Option<LastUsed> {
    if model.trim().is_empty() {
        return None;
    }
    let text = std::fs::read_to_string(data_dir.join(SETTINGS_FILE)).ok()?;
    let doc: Value = serde_json::from_str(&text).ok()?;
    let entry = doc.get(LAST_USED_KEY)?.get(model_key(model))?;
    serde_json::from_value(entry.clone()).ok()
}

pub fn write_last_used(data_dir: &Path, model: &str, used: &LastUsed) -> Result<(), String> {
    if model.trim().is_empty() {
        return Err("El modelo no tiene archivo: no hay dónde recordar los valores.".into());
    }
    if used.r.is_none() && used.drift_factor.is_none() && used.regularity.is_none() && used.basements.is_none() {
        return Err("No hay valores que recordar.".into());
    }
    if used.regularity.as_deref().is_some_and(|g| !matches!(g, "regular" | "irregular")) {
        return Err("La regularidad debe ser regular o irregular.".into());
    }
    if used.r.is_some_and(|r| !r.is_finite() || r < 1.0) || used.drift_factor.is_some_and(|f| !f.is_finite() || f <= 0.0) {
        return Err("R debe ser al menos 1 y el factor de δu mayor que 0.".into());
    }
    let value = serde_json::to_value(used).map_err(|e| e.to_string())?;
    update_settings(data_dir, |doc| {
        let entry = doc.entry(LAST_USED_KEY).or_insert_with(|| Value::Object(Default::default()));
        if !entry.is_object() {
            *entry = Value::Object(Default::default());
        }
        if let Some(models) = entry.as_object_mut() {
            models.insert(model_key(model), value);
        }
    })
}

// ---- running the CLI -------------------------------------------------------------------------

fn error_for(kind: &str, message: &str) -> String {
    match kind {
        "etabs_not_open" => "ETABS no está abierto: abre el modelo en ETABS y vuelve a intentarlo.".into(),
        "approval_refused" => format!("AutoCAD: aprobación no válida. {message}"),
        "not_analysed" => "El modelo abierto no tiene resultados: ejecuta el análisis en ETABS y vuelve a intentarlo.".into(),
        _ => format!("placaia: {message}"),
    }
}

pub(crate) fn not_found(program: &str) -> String {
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
pub(crate) fn run_cli(program: &str, args: &[String]) -> Result<Value, String> {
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

/// placaia's JSON may carry explicit nulls where a list, map, flag or number is expected;
/// `#[serde(default)]` only covers absent keys, so read null as the default too.
fn null_default<'de, D, T>(d: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de> + Default,
{
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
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
    /// Hints read from the model; absent when the installed `placaia` predates them.
    pub suggested: Option<Suggested>,
}

/// Read-only proposals the form is pre-filled with. The engineer confirms or changes every one.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Suggested {
    pub combos: Vec<SuggestedCombo>,
    pub seismic_cases: Vec<SeismicCase>,
    pub piers: Vec<SuggestedPier>,
    /// A folder next to the model file for the results.
    pub out_dir: Option<String>,
    /// What could not be read from the model.
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SuggestedCombo {
    pub name: String,
    pub selected: bool,
    /// seismic | gravity | service | envelope | other
    pub kind: String,
    pub reason: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SeismicCase {
    pub name: String,
    pub direction: Option<String>,
    pub spectrum: Option<Spectrum>,
}

/// The spectrum behind a response-spectrum case. `peak`/`plateau_g` exist only for user-defined functions.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Spectrum {
    pub function: String,
    pub peak: Option<f64>,
    pub scale_factor: Option<f64>,
    /// Plateau Sa in g (peak × scale factor), for the engineer to compare with ZUCS/R.
    pub plateau_g: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SuggestedPier {
    pub pier: String,
    pub from_story: String,
    pub to_story: String,
    pub stories: usize,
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
    /// Design rules: `ingeniero` (the criteria of the engineer's repository Proyecto_BIM, the default of
    /// the command line) or `e060`. `None` leaves the choice to the command line.
    #[serde(default)]
    pub criterio: Option<String>,
    /// A redundant wall multiplies P, M and V by 1.25 (criterion CRIT-00-§6).
    #[serde(default)]
    pub redundante: bool,
    /// Number of lowest building stories that are basements: the wall base is the first story above them
    /// and shear is not checked in them (0: no basements).
    #[serde(default)]
    pub basements: u32,
    pub out_dir: String,
}

/// One warning of the design criterion: a pending point of the source, an E.060 article the engineer's
/// rule is less strict than, or a note. Raised by the engine; the app only lists it.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Advertencia {
    #[serde(deserialize_with = "null_default")]
    pub criterio: String,
    #[serde(deserialize_with = "null_default")]
    pub tipo: String,
    pub articulo: Option<String>,
    #[serde(deserialize_with = "null_default")]
    pub mensaje: String,
    /// How many cases the engine folded into this one line (warnings arrive grouped per rule).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub casos: Option<u32>,
}

/// A criterion of the engineer's repository with its source and status (never verified by PlacaIA).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CriterioRef {
    #[serde(deserialize_with = "null_default")]
    pub id: String,
    #[serde(deserialize_with = "null_default")]
    pub descripcion: String,
    #[serde(deserialize_with = "null_default")]
    pub fuente: String,
    #[serde(deserialize_with = "null_default")]
    pub estado: String,
    #[serde(deserialize_with = "null_default")]
    pub implementado: bool,
    #[serde(deserialize_with = "null_default")]
    pub verificado: bool,
    #[serde(deserialize_with = "null_default")]
    pub referencia: String,
}

/// Which rules a result was computed with, the criteria applied, the open points and the warnings.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CriterioBlock {
    #[serde(deserialize_with = "null_default")]
    pub perfil: String,
    #[serde(deserialize_with = "null_default")]
    pub etiqueta: String,
    #[serde(deserialize_with = "null_default")]
    pub redundante: bool,
    #[serde(deserialize_with = "null_default")]
    pub criterios: Vec<CriterioRef>,
    #[serde(deserialize_with = "null_default")]
    pub pendientes: Vec<CriterioRef>,
    #[serde(deserialize_with = "null_default")]
    pub advertencias: Vec<Advertencia>,
}


#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Layout {
    #[serde(deserialize_with = "null_default")]
    pub core_bar: String,
    #[serde(deserialize_with = "null_default")]
    pub core_spacing: f64,
    #[serde(deserialize_with = "null_default")]
    pub core_length: f64,
    #[serde(deserialize_with = "null_default")]
    pub web_bar: String,
    #[serde(deserialize_with = "null_default")]
    pub web_spacing: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ShearStory {
    #[serde(deserialize_with = "null_default")]
    pub story: String,
    #[serde(deserialize_with = "null_default")]
    pub bar: String,
    #[serde(deserialize_with = "null_default")]
    pub spacing: f64,
    #[serde(deserialize_with = "null_default")]
    pub ok: bool,
    /// A basement story: shear is not checked there (`ok` stays true, `status` says why).
    #[serde(deserialize_with = "null_default")]
    pub basement: bool,
    pub status: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Steel {
    #[serde(deserialize_with = "null_default")]
    pub total_kg: f64,
    /// Concrete of the group in m³ (None: the engine did not report it).
    pub concrete_m3: Option<f64>,
}

/// One story group of a pier: the layout the engine found (or why it found none) and its checks.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct GroupOutcome {
    #[serde(deserialize_with = "null_default")]
    pub stories: Vec<String>,
    pub title: Option<String>,
    #[serde(deserialize_with = "null_default")]
    pub found: bool,
    pub reason: Option<String>,
    pub layout: Option<Layout>,
    #[serde(deserialize_with = "null_default")]
    pub max_demand_capacity: BTreeMap<String, f64>,
    #[serde(deserialize_with = "null_default")]
    pub biaxial_demand_capacity: BTreeMap<String, f64>,
    #[serde(deserialize_with = "null_default")]
    pub flexure_ok: bool,
    #[serde(deserialize_with = "null_default")]
    pub biaxial_ok: bool,
    #[serde(deserialize_with = "null_default")]
    pub shear: Vec<ShearStory>,
    #[serde(deserialize_with = "null_default")]
    pub shear_ok: bool,
    #[serde(deserialize_with = "null_default")]
    pub boundary_needed_cm: f64,
    #[serde(deserialize_with = "null_default")]
    pub cores_failing_hx: Vec<Value>,
    #[serde(deserialize_with = "null_default")]
    pub advertencias: Vec<Advertencia>,
    pub steel: Option<Steel>,
    /// PlacaIA section file of the group: what "Abrir" loads.
    pub section: Option<String>,
    pub dxf: Option<String>,
    pub memoria: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct PierOutcome {
    #[serde(deserialize_with = "null_default")]
    pub pier: String,
    #[serde(deserialize_with = "null_default")]
    pub found: bool,
    #[serde(deserialize_with = "null_default")]
    pub complete: bool,
    pub hm_m: Option<f64>,
    pub delta_u_cm: Option<f64>,
    pub seismic_case: Option<String>,
    #[serde(deserialize_with = "null_default")]
    pub steel_total_kg: f64,
    #[serde(deserialize_with = "null_default")]
    pub infeasible_stories: Vec<String>,
    pub advice: Option<String>,
    #[serde(deserialize_with = "null_default")]
    pub groups: Vec<GroupOutcome>,
    pub criterio: Option<CriterioBlock>,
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
    /// Criterion block of the whole design (profile, criteria applied, warnings of every wall).
    pub criterio: Option<CriterioBlock>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct BuildingDoc {
    #[serde(deserialize_with = "null_default")]
    designed: BTreeMap<String, PierOutcome>,
    #[serde(deserialize_with = "null_default")]
    skipped: BTreeMap<String, String>,
    takeoff: Option<String>,
    #[serde(deserialize_with = "null_default")]
    steel_total_kg: f64,
    #[serde(deserialize_with = "null_default")]
    complete: bool,
    criterio: Option<CriterioBlock>,
}

pub(crate) fn validate(req: &DesignRequest) -> Result<(), String> {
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
    if let Some(c) = req.criterio.as_deref()
        && !matches!(c, "ingeniero" | "e060")
    {
        return Err(format!("Criterio de diseño desconocido: {c}."));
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
    if req.basements > 0 {
        args.push(format!("--basements={}", req.basements));
    }
    args.push(format!("--combos={}", req.combos.join(",")));
    args.push(format!("--seismic={}", req.seismic.join(",")));
    for s in &req.signs {
        args.push(format!("--sign={s}"));
    }
    if let Some(m) = req.mua_at.as_deref() {
        args.push(format!("--mua={m}"));
    }
    if let Some(c) = req.criterio.as_deref() {
        args.push(format!("--criterio={c}"));
    }
    if req.redundante {
        args.push("--redundante".into());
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
        let (steel, complete, criterio) = (pier.steel_total_kg, pier.complete, pier.criterio.clone());
        return Ok(DesignOutcome { out_dir, piers: vec![pier], skipped: BTreeMap::new(), takeoff: None, steel_total_kg: steel, complete, criterio });
    }
    Ok(building_outcome(out_dir, parse(doc)?))
}

fn building_outcome(out_dir: String, b: BuildingDoc) -> DesignOutcome {
    let piers = b.designed.into_iter().map(|(name, mut p)| {
        p.pier = name;
        p
    });
    DesignOutcome {
        out_dir,
        piers: piers.collect(),
        skipped: b.skipped,
        takeoff: b.takeoff,
        steel_total_kg: b.steel_total_kg,
        complete: b.complete,
        criterio: b.criterio,
    }
}

// ---- unit prices of the budget card ----------------------------------------------------------------

const PRECIOS_KEY: &str = "precios";

/// Unit prices (S/) the engineer edits on the home screen. Reference values; only the app multiplies them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Precios {
    /// Steel, S/ per kg.
    pub acero: f64,
    /// Concrete f'c 280, S/ per m³.
    pub concreto: f64,
    /// Pumping, S/ per m³ (only counted when `bombeo_on`).
    pub bombeo: f64,
    pub bombeo_on: bool,
}

impl Default for Precios {
    fn default() -> Self {
        Precios { acero: 4.10, concreto: 295.0, bombeo: 38.0, bombeo_on: false }
    }
}

pub fn read_precios(data_dir: &Path) -> Precios {
    let doc = std::fs::read_to_string(data_dir.join(SETTINGS_FILE)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
    doc.and_then(|d| d.get(PRECIOS_KEY).cloned())
        .and_then(|v| serde_json::from_value::<Precios>(v).ok())
        .filter(|p| [p.acero, p.concreto, p.bombeo].iter().all(|v| v.is_finite() && *v >= 0.0))
        .unwrap_or_default()
}

pub fn write_precios(data_dir: &Path, p: &Precios) -> Result<(), String> {
    if ![p.acero, p.concreto, p.bombeo].iter().all(|v| v.is_finite() && *v >= 0.0) {
        return Err("Los precios deben ser números mayores o iguales a 0.".into());
    }
    let value = serde_json::to_value(p).map_err(|e| e.to_string())?;
    update_settings(data_dir, |doc| {
        doc.insert(PRECIOS_KEY.into(), value);
    })
}

// ---- the last design, read back from its folder (no ETABS, no engine run) -----------------------

const LAST_DESIGN_KEY: &str = "last_design_dir";
/// The building result the engine writes into the output folder of a design.
pub const BUILDING_RESULT: &str = "resultado_building.json";
const DIAGRAMS_PAGE: &str = "diagramas_interaccion.html";
const BUILDING_IFC: &str = "edificio_completo.ifc";

/// Output folder of the last building design (blank: none remembered).
pub fn read_last_design_dir(data_dir: &Path) -> Option<String> {
    read_string_setting(data_dir, LAST_DESIGN_KEY).map(|d| d.trim().to_string()).filter(|d| !d.is_empty())
}

pub fn write_last_design_dir(data_dir: &Path, dir: &str) -> Result<(), String> {
    let dir = dir.trim();
    if dir.is_empty() {
        return Err("Elige la carpeta de salida del diseño.".into());
    }
    update_settings(data_dir, |doc| {
        doc.insert(LAST_DESIGN_KEY.into(), Value::String(dir.into()));
    })
}

/// A design read back from its folder, with what was already generated next to it.
#[derive(Debug, Clone, Serialize)]
pub struct SavedDesign {
    pub design: DesignOutcome,
    /// When `resultado_building.json` was written (ms since the Unix epoch).
    pub modified_ms: Option<u64>,
    /// Paths of files already in the folder (None: not generated yet).
    pub diagrams: Option<String>,
    pub ifc: Option<String>,
    pub dxf: Option<String>,
}

fn existing(dir: &Path, name: &str) -> Option<String> {
    let p = dir.join(name);
    p.is_file().then(|| p.to_string_lossy().into_owned())
}

/// The first DXF of the folder named like the engine's drawings (`detalles_placas*.dxf`).
fn find_dxf(dir: &Path) -> Option<String> {
    let mut found: Vec<String> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| {
            let l = n.to_lowercase();
            l.starts_with("detalles_placas") && l.ends_with(".dxf")
        })
        .collect();
    found.sort();
    found.first().and_then(|n| existing(dir, n))
}

/// Read `resultado_building.json` of a design folder. `Ok(None)`: the folder has no result (yet).
pub fn read_saved_design(dir: &str) -> Result<Option<SavedDesign>, String> {
    let folder = Path::new(dir.trim());
    let file = folder.join(BUILDING_RESULT);
    if dir.trim().is_empty() || !file.is_file() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&file).map_err(|e| format!("No se pudo leer {}: {e}", file.display()))?;
    let doc: Value = serde_json::from_str(&text).map_err(|e| format!("{BUILDING_RESULT} no es un JSON válido: {e}"))?;
    let modified_ms = std::fs::metadata(&file)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);
    Ok(Some(SavedDesign {
        design: building_outcome(dir.trim().to_string(), parse(doc)?),
        modified_ms,
        diagrams: existing(folder, DIAGRAMS_PAGE),
        ifc: existing(folder, BUILDING_IFC),
        dxf: find_dxf(folder),
    }))
}

/// The saved design of the remembered folder, else of `fallback` (the folder the webview remembered).
pub fn load_saved_design(data_dir: &Path, fallback: Option<&str>) -> Result<Option<SavedDesign>, String> {
    let dirs = read_last_design_dir(data_dir).into_iter().chain(fallback.map(|d| d.trim().to_string()).filter(|d| !d.is_empty()));
    for dir in dirs {
        if let Some(saved) = read_saved_design(&dir)? {
            return Ok(Some(saved));
        }
    }
    Ok(None)
}

/// A file of the design folder the app may hand to the operating system: `.html`, `.dxf` or `.ifc`, existing,
/// and really inside `dir` (links and `..` are resolved before comparing).
pub fn checked_design_file(dir: &str, path: &str) -> Result<std::path::PathBuf, String> {
    let (dir, path) = (dir.trim(), path.trim());
    let ext = Path::new(path).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !matches!(ext.as_str(), "html" | "htm" | "dxf" | "ifc") {
        return Err("Solo se abren archivos .html, .dxf o .ifc generados por el diseño.".into());
    }
    if dir.is_empty() {
        return Err("Elige la carpeta de salida del diseño.".into());
    }
    let root = std::fs::canonicalize(dir).map_err(|_| format!("No existe la carpeta {dir}."))?;
    let file = std::fs::canonicalize(path).map_err(|_| format!("No existe el archivo {path}."))?;
    if !file.is_file() {
        return Err(format!("No existe el archivo {path}."));
    }
    if !file.starts_with(&root) {
        return Err("El archivo no está en la carpeta del diseño: no se abre.".into());
    }
    Ok(file)
}


// ---- 3D model ----------------------------------------------------------------------------------

/// `format` of the document `placaia model3d --json` prints.
pub const MODEL3D_FORMAT: &str = "placaia-model3d/1";

/// The whole designed building placed in 3D, read from a design output folder (`placaia model3d --from DIR`).
/// It needs no ETABS: the command line only reads the result and section files. The document goes to the
/// webview as it is; the app draws it and computes nothing.
pub fn model3d(cli: &str, dir: &str) -> Result<Value, String> {
    if dir.trim().is_empty() {
        return Err("Elige la carpeta de salida del diseño.".into());
    }
    let doc = run_cli(cli, &["model3d".into(), format!("--from={}", dir.trim()), "--json".into()])?;
    if doc.get("format").and_then(Value::as_str) != Some(MODEL3D_FORMAT) {
        return Err(format!("La respuesta de placaia no es un modelo 3D del formato esperado ({MODEL3D_FORMAT})."));
    }
    Ok(doc)
}

/// Write the interaction diagrams of a design folder (`placaia diagram --from DIR`) and return the path of the
/// index page (`diagramas_interaccion.html`). Reads result files only: no ETABS needed.
pub fn diagrams(cli: &str, dir: &str) -> Result<String, String> {
    if dir.trim().is_empty() {
        return Err("Elige la carpeta de salida del diseño.".into());
    }
    let doc = run_cli(cli, &["diagram".into(), format!("--from={}", dir.trim()), "--json".into()])?;
    doc.get("index")
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|p| !p.trim().is_empty())
        .ok_or_else(|| "placaia no informó de la página de diagramas escrita.".to_string())
}

/// What `placaia model3d --ifc` wrote.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct IfcExport {
    pub path: String,
    pub storeys: u32,
    pub walls: u32,
    pub bars: u32,
    /// Only with the ETABS context (`--con-contexto`): columns, beams and slabs written as IfcColumn/IfcBeam/IfcSlab.
    pub columns: u32,
    pub beams: u32,
    pub slabs: u32,
}

/// One IFC4 file for the whole building (Revit opens it). Walls the engineer has not approved are marked as such inside.
/// With `with_context` the columns, beams and slabs read from ETABS (`modelo_etabs.json`) are included too.
pub fn model3d_ifc(cli: &str, dir: &str, out: &str, with_context: bool) -> Result<IfcExport, String> {
    if dir.trim().is_empty() {
        return Err("Elige la carpeta de salida del diseño.".into());
    }
    if !out.trim().to_lowercase().ends_with(".ifc") {
        return Err("El archivo de salida debe terminar en .ifc.".into());
    }
    let mut args = vec!["model3d".into(), format!("--from={}", dir.trim()), format!("--ifc={}", out.trim())];
    if with_context {
        args.push("--con-contexto".into());
    }
    args.push("--json".into());
    let mut doc = run_cli(cli, &args)?;
    let ifc = doc.get_mut("ifc").map(Value::take).filter(|v| !v.is_null()).ok_or("placaia no informó del archivo IFC escrito.")?;
    parse(ifc)
}

/// Name of the IFC the app writes for the whole building inside the design folder.
pub const IFC_DEFAULT_NAME: &str = "edificio_completo.ifc";
/// An IFC bigger than this is refused (the 3D view reads it whole into memory).
pub const IFC_MAX_BYTES: u64 = 50 * 1024 * 1024;

/// The text of an IFC file the 3D view shows, with the path it was read from.
#[derive(Debug, Clone, Serialize)]
pub struct IfcText {
    pub path: String,
    pub text: String,
}

/// Read an IFC for the 3D view. Allowlist: the file ends in `.ifc` and is either inside the design folder `dir`
/// (no `path`: `dir/edificio_completo.ifc`) or one of `picked`, the files the engineer chose in the file dialog.
/// Regular file only, at most [`IFC_MAX_BYTES`]. Nothing else on disk is readable through this.
pub fn read_ifc(dir: &str, path: Option<&str>, picked: &[std::path::PathBuf]) -> Result<IfcText, String> {
    let dir = dir.trim();
    let target = match path.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => p.to_string(),
        None if dir.is_empty() => return Err("Elige la carpeta de salida del diseño.".into()),
        None => Path::new(dir).join(IFC_DEFAULT_NAME).display().to_string(),
    };
    if !Path::new(&target).extension().is_some_and(|e| e.eq_ignore_ascii_case("ifc")) {
        return Err("Solo se pueden leer archivos .ifc.".into());
    }
    let real = match checked_design_file(dir, &target) {
        Ok(file) => file,
        Err(inside_error) => {
            let file = std::fs::canonicalize(&target).map_err(|_| format!("No existe el archivo {target}."))?;
            if !picked.iter().any(|p| std::fs::canonicalize(p).is_ok_and(|c| c == file)) {
                return Err(inside_error);
            }
            file
        }
    };
    let meta = std::fs::metadata(&real).map_err(|e| format!("No se pudo leer {}: {e}", real.display()))?;
    if !meta.is_file() {
        return Err(format!("{} no es un archivo.", real.display()));
    }
    if meta.len() > IFC_MAX_BYTES {
        return Err(format!("El IFC pesa {} MB: el visor lee hasta {} MB.", meta.len() / (1024 * 1024), IFC_MAX_BYTES / (1024 * 1024)));
    }
    let bytes = std::fs::read(&real).map_err(|e| format!("No se pudo leer {}: {e}", real.display()))?;
    let shown = real.display().to_string();
    Ok(IfcText { path: shown.strip_prefix(r"\\?\").unwrap_or(&shown).to_string(), text: String::from_utf8_lossy(&bytes).into_owned() })
}

/// `format` of the document `placaia context --json` prints.
pub const CONTEXT_FORMAT: &str = "placaia-context/1";

/// What `placaia context` saved: where, how many elements of each kind and what ETABS could not give.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ContextInfo {
    pub path: String,
    pub counts: BTreeMap<String, u32>,
    pub warnings: Vec<String>,
}

/// Read the geometry of the whole open ETABS model (columns, beams, slabs, walls, stories) and its seismic response into
/// `modelo_etabs.json` of the design folder. `drift_factor`: inelastic factor for the engine's drift check. Read-only on the model; needs ETABS open (seconds to a minute on large models): call off the UI thread.
pub fn load_context(cli: &str, dir: &str, drift_factor: Option<f64>) -> Result<ContextInfo, String> {
    if dir.trim().is_empty() {
        return Err("Elige la carpeta de salida del diseño.".into());
    }
    let mut args = vec!["context".to_string(), format!("--out={}", dir.trim()), "--json".to_string()];
    if let Some(f) = drift_factor.filter(|f| f.is_finite() && *f > 0.0) {
        args.push(format!("--drift-factor={f}")); // the engine checks the story drifts with it (E.030-2018 arts. 31 and 32)
    }
    let doc = run_cli(cli, &args)?;
    if doc.get("format").and_then(Value::as_str) != Some(CONTEXT_FORMAT) {
        return Err(format!("La respuesta de placaia no es la geometría de ETABS del formato esperado ({CONTEXT_FORMAT})."));
    }
    parse(doc)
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
    use crate::testing::FakeCli;

    fn request(pier: Option<&str>) -> DesignRequest {
        DesignRequest {
            pier: pier.map(str::to_string),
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

    const SUGGESTED_STATUS: &str = r#"{"model":"C:/obras/edificio.EDB","version":"22.1","analysed":true,
        "piers":["P1"],"stories":["N2","N1"],"combos":["Comb1","Comb2"],
        "suggested":{"combos":[{"name":"Comb1","selected":true,"kind":"gravity","reason":"Gravedad mayorada (factor máximo 1.7)."},
                               {"name":"ENV","selected":false,"kind":"envelope","reason":"Envolvente."}],
                     "seismic_cases":[{"name":"SX","direction":"X","spectrum":{"function":"ESPEC","peak":0.1125,"scale_factor":1.81,"plateau_g":2.0e-5}},
                                      {"name":"SY","direction":null,"spectrum":null}],
                     "piers":[{"pier":"P1","from_story":"N1","to_story":"N2","stories":2}],
                     "out_dir":"C:/obras/PlacaIA","warnings":["aviso"]}}"#;

    #[test]
    fn status_carries_the_suggestions_read_from_the_model() {
        let cli = FakeCli::ok("suggested", &SUGGESTED_STATUS.replace('\n', " "));
        let sg = status(&cli.program).unwrap().suggested.expect("suggested block");
        assert_eq!(sg.combos.len(), 2);
        assert!(sg.combos[0].selected && sg.combos[0].kind == "gravity" && !sg.combos[1].selected);
        assert_eq!(sg.seismic_cases[0].direction.as_deref(), Some("X"));
        let sp = sg.seismic_cases[0].spectrum.as_ref().unwrap();
        assert_eq!((sp.function.as_str(), sp.peak), ("ESPEC", Some(0.1125)));
        assert!(sg.seismic_cases[1].spectrum.is_none());
        assert_eq!((sg.piers[0].from_story.as_str(), sg.piers[0].stories), ("N1", 2));
        assert_eq!(sg.out_dir.as_deref(), Some("C:/obras/PlacaIA"));
        assert_eq!(sg.warnings, ["aviso"]);
    }

    #[test]
    fn a_status_from_an_older_cli_has_no_suggestions() {
        let cli = FakeCli::ok("old_status", STATUS);
        assert!(status(&cli.program).unwrap().suggested.is_none());
    }

    #[test]
    fn last_used_values_are_kept_per_model_file_next_to_the_cli_setting() {
        let dir = std::env::temp_dir().join(format!("placaia_etabs_{}_lastused", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(read_last_used(&dir, "C:/obras/a.EDB"), None);
        write_setting(&dir, Some("C:/herramientas/placaia.exe")).unwrap();
        write_last_used(&dir, "C:/obras/a.EDB", &LastUsed { r: Some(4.86), drift_factor: Some(4.131), ..Default::default() }).unwrap();
        write_last_used(&dir, "C:/obras/b.EDB", &LastUsed { r: Some(6.0), ..Default::default() }).unwrap();
        // The same file spelled differently (case, slashes) is the same model.
        assert_eq!(read_last_used(&dir, r"c:\OBRAS\a.edb"),Some(LastUsed { r: Some(4.86), drift_factor: Some(4.131), ..Default::default() }));
        assert_eq!(read_last_used(&dir, "C:/obras/b.EDB").unwrap().r, Some(6.0));
        assert_eq!(read_last_used(&dir, "C:/obras/c.EDB"), None);
        assert_eq!(read_setting(&dir).as_deref(), Some("C:/herramientas/placaia.exe"), "the CLI setting survives");
        write_setting(&dir, None).unwrap();
        assert!(read_last_used(&dir, "C:/obras/a.EDB").is_some(), "clearing the CLI keeps the last-used values");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn last_used_ignores_a_blank_model_and_values_that_cannot_be_a_design() {
        let dir = std::env::temp_dir().join(format!("placaia_etabs_{}_lastused_bad", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(write_last_used(&dir, "  ", &LastUsed { r: Some(4.0), ..Default::default() }).is_err());
        assert!(write_last_used(&dir, "a.EDB", &LastUsed { r: Some(0.0), drift_factor: Some(-1.0), ..Default::default() }).is_err());
        assert_eq!(read_last_used(&dir, "a.EDB"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn last_used_remembers_the_regularity_and_the_basements_per_model() {
        let dir = std::env::temp_dir().join(format!("placaia_etabs_{}_lastused_reg", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let used = LastUsed { r: Some(4.86), drift_factor: Some(3.645), regularity: Some("regular".into()), basements: Some(2) };
        write_last_used(&dir, "C:/obras/a.EDB", &used).unwrap();
        assert_eq!(read_last_used(&dir, "c:/obras/a.edb"), Some(used));
        // only a basement count is already something to remember; an unknown regularity is not
        write_last_used(&dir, "b.EDB", &LastUsed { basements: Some(0), ..Default::default() }).unwrap();
        assert_eq!(read_last_used(&dir, "b.EDB").unwrap().basements, Some(0));
        let bad = LastUsed { regularity: Some("quizás".into()), ..Default::default() };
        assert!(write_last_used(&dir, "c.EDB", &bad).unwrap_err().contains("regular"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_basements_reach_the_command_line_only_when_there_are_any() {
        assert!(!design_args(&request(Some("P1"))).join(" ").contains("--basements"));
        let mut req = request(None);
        req.basements = 2;
        let args = design_args(&req);
        assert!(args.contains(&"--basements=2".to_string()), "{args:?}");
        assert_eq!(args.last().map(String::as_str), Some("--json"));
        // a request from the webview without the field means no basements
        let parsed: DesignRequest = serde_json::from_str(
            r#"{"pier":null,"r":4.86,"drift_factor":4.1,"combos":["A"],"seismic":["SX"],"out_dir":"C:/o"}"#).unwrap();
        assert_eq!(parsed.basements, 0);
    }

    #[test]
    fn a_basement_story_arrives_without_a_shear_design() {
        let doc = r#"{"stories":["N1","N2"],"found":true,"shear":[
            {"story":"N1","basement":true,"status":"no se revisa corte: sótano","bar":"","spacing":0.0,"ok":true},
            {"story":"N2","bar":"3/8\"","spacing":20.0,"ok":true}]}"#;
        let g: GroupOutcome = serde_json::from_str(doc).unwrap();
        assert!(g.shear[0].basement && g.shear[0].ok && g.shear[0].status.as_deref() == Some("no se revisa corte: sótano"));
        assert!(!g.shear[1].basement && g.shear[1].status.is_none());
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
    fn the_design_criterion_and_redundancy_reach_the_command_line_only_when_chosen() {
        let plain = design_args(&request(Some("P1"))).join(" ");
        assert!(!plain.contains("--criterio") && !plain.contains("--redundante"), "{plain}");
        let mut req = request(Some("P1"));
        req.criterio = Some("e060".into());
        req.redundante = true;
        let args = design_args(&req);
        assert_eq!(args[args.len() - 3..], ["--criterio=e060", "--redundante", "--json"]);
        req.criterio = Some("ingeniero".into());
        assert!(design_args(&req).contains(&"--criterio=ingeniero".to_string()));
        // improve keeps the flags before --json too
        let kept: Vec<String> = design_args(&req).into_iter().skip(2).collect();
        assert!(kept.contains(&"--redundante".to_string()) && kept.last().map(String::as_str) == Some("--json"));
    }

    #[test]
    fn an_unknown_design_criterion_is_refused_before_running_anything() {
        let mut req = request(Some("P1"));
        req.criterio = Some("aci".into());
        assert!(validate(&req).unwrap_err().contains("Criterio de diseño desconocido"));
        req.criterio = Some("ingeniero".into());
        assert!(validate(&req).is_ok());
        // a request from an older webview has no criterion at all
        let old: DesignRequest = serde_json::from_str(
            r#"{"pier":null,"r":4.86,"drift_factor":4.1,"combos":["A"],"seismic":["SX"],"out_dir":"C:/o"}"#,
        )
        .unwrap();
        assert!(old.criterio.is_none() && !old.redundante);
    }

    #[test]
    fn the_criterion_block_and_its_warnings_come_back_with_the_design() {
        let doc = String::from(
            r#"{"pier":"P1","found":true,"complete":true,"steel_total_kg":10.0,
                "criterio":{"perfil":"ingeniero","etiqueta":"Criterio del ingeniero (Proyecto_BIM)","redundante":true,
                  "criterios":[{"id":"CRIT-03-§1.2-2","descripcion":"d","fuente":"03_acero_transversal.md §1","estado":"pendiente_de_confirmar",
                                "implementado":true,"verificado":false,"referencia":"Proyecto_BIM HACKATHON/criterios/03_acero_transversal.md §1 — pendiente de confirmar por el ingeniero"}],
                  "pendientes":[],
                  "advertencias":[{"criterio":"CRIT-03-§1.no-verifica","tipo":"e060","articulo":"E060_2009.11.10.10","mensaje":"m"},
                                  {"criterio":"CRIT-01-§2","tipo":"pendiente","articulo":null,"mensaje":"p"}]},
                "groups":[{"stories":["N1"],"found":false,"advertencias":[{"criterio":"CRIT-01-§2","tipo":"pendiente","mensaje":"p"}]}]}"#
        );
        let cli = FakeCli::ok("crit", &doc);
        let mut req = request(Some("P1"));
        req.criterio = Some("ingeniero".into());
        req.redundante = true;
        let out = design(&cli.program, &req).unwrap();
        assert!(cli.calls().contains("--criterio=ingeniero") && cli.calls().contains("--redundante"));
        let block = out.criterio.expect("the design carries its criterion block");
        assert_eq!((block.perfil.as_str(), block.redundante), ("ingeniero", true));
        assert_eq!(block.criterios[0].id, "CRIT-03-§1.2-2");
        assert!(!block.criterios[0].verificado);
        assert_eq!(block.advertencias[0].articulo.as_deref(), Some("E060_2009.11.10.10"));
        assert_eq!(block.advertencias[1].tipo, "pendiente");
        assert_eq!(out.piers[0].groups[0].advertencias[0].criterio, "CRIT-01-§2");
    }

    #[test]
    fn a_result_without_criterion_block_still_parses() {
        let doc = r#"{"pier":"P1","found":true,"complete":true,"steel_total_kg":1.0,"groups":[]}"#;
        let cli = FakeCli::ok("nocrit", doc);
        assert!(design(&cli.program, &request(Some("P1"))).unwrap().criterio.is_none());
    }

    #[test]
    fn explicit_nulls_from_placaia_do_not_break_parsing() {
        // What design_building emitted for a pier that designed fine (infeasible_stories: null),
        // a failed group (nulls for its checks) and an unbounded biaxial ratio (null).
        let doc = r#"{"designed":{"P1":{"found":true,"complete":false,"steel_total_kg":10.0,"infeasible_stories":null,
            "advice":null,"groups":[
              {"stories":["N1"],"found":false,"reason":"sin armado","max_demand_capacity":null,"flexure_ok":null,
               "biaxial_demand_capacity":null,"biaxial_ok":null,"shear":null,"shear_ok":null,"cores_failing_hx":null,
               "boundary_needed_cm":null},
              {"stories":["N2"],"found":true,"max_demand_capacity":{"as_exported":0.8},
               "biaxial_demand_capacity":{"as_exported":999.0},"flexure_ok":true,"biaxial_ok":false}]}},
            "skipped":null,"takeoff":null,"steel_total_kg":10.0,"complete":false}"#;
        let b: BuildingDoc = parse(serde_json::from_str(doc).unwrap()).unwrap();
        let p = &b.designed["P1"];
        assert!(p.infeasible_stories.is_empty());
        let failed = &p.groups[0];
        assert!(failed.max_demand_capacity.is_empty() && failed.shear.is_empty() && !failed.flexure_ok);
        assert_eq!(p.groups[1].biaxial_demand_capacity["as_exported"], 999.0, "unbounded ratio arrives as DC_CAP");
        assert_eq!(p.groups[1].max_demand_capacity["as_exported"], 0.8);
        assert!(b.skipped.is_empty());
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

    /// The shape `design_building` really prints: groups without a design carry null for every list,
    /// map and flag the engine did not fill, designed piers carry `infeasible_stories: []` or null,
    /// and piers the run skipped are only a reason string.
    const REAL_BUILDING: &str = r#"{"model":"edificio.EDB","designed":{
        "P1":{"complete":false,"found":false,"run_id":7,"hm_m":24.3,"delta_u_cm":5.1,"seismic_case":"SX",
          "steel_total_kg":1234.5,"infeasible_stories":null,"groups":[
            {"title":null,"stories":["N1"],"found":false,"reason":"sin armado","layout":null,
             "max_demand_capacity":null,"biaxial_demand_capacity":null,"flexure_ok":null,"biaxial_ok":null,
             "shear":null,"shear_ok":null,"cores_failing_hx":null,"cores_needing_closer_bars":null,
             "boundary_needed_cm":null,"core_details":null,"web_layouts_rejected":null,"steel":null,
             "section":null,"dxf":null,"memoria":null},
            {"title":"PLACA P1 (2do @ 3er NIVEL)","stories":["N2","N3"],"found":true,"reason":null,
             "layout":{"core_bar":"3/4\"","core_spacing":10.0,"core_length":60.0,"web_bar":"3/8\"","web_spacing":20.0,
                       "core_layers":2,"cover":6.0},
             "max_demand_capacity":{"as_exported":0.8},"biaxial_demand_capacity":{"as_exported":999.0},
             "flexure_ok":true,"biaxial_ok":false,"biaxial_out_of_range":true,
             "shear":[{"story":"N2","bar":"3/8\"","spacing":20.0,"ok":true,"vu":30.0}],"shear_ok":false,
             "shear_note":"sin base","cores_failing_hx":[],"cores_needing_closer_bars":[],"boundary_needed_cm":40.0,
             "core_details":[{"core":0,"detail":"special","s":10.0}],"web_layouts_rejected":0,
             "steel":{"total_kg":1234.5,"net_kg":1200.0},"section":"C:/o/s.json","dxf":"C:/o/d.dxf","memoria":"C:/o/m.xlsx"}]},
        "P2":{"complete":true,"found":true,"run_id":8,"hm_m":24.3,"delta_u_cm":5.1,"seismic_case":"SX",
          "steel_total_kg":10.0,"infeasible_stories":[],"groups":[]}},
        "skipped":{"C1":"el pier C1 no tiene muros","PZ":"no es ortogonal"},"takeoff":"C:/o/metrado.xlsx",
        "steel_total_kg":1244.5,"complete":false}"#;

    #[test]
    fn a_building_with_nulls_for_lists_maps_and_flags_still_parses() {
        let cli = FakeCli::new("real", REAL_BUILDING, "", 1);
        let out = design(&cli.program, &request(None)).unwrap();
        assert_eq!(out.piers.len(), 2);
        let p1 = &out.piers[0];
        assert!(p1.infeasible_stories.is_empty());
        let bad = &p1.groups[0];
        assert!(!bad.found && bad.max_demand_capacity.is_empty() && bad.shear.is_empty() && bad.layout.is_none());
        assert!(!bad.flexure_ok && !bad.shear_ok && bad.boundary_needed_cm == 0.0 && bad.cores_failing_hx.is_empty());
        let good = &p1.groups[1];
        assert!(good.found && !good.biaxial_ok && good.biaxial_demand_capacity["as_exported"] == 999.0);
        assert_eq!(good.layout.as_ref().unwrap().core_length, 60.0);
        assert_eq!(out.skipped.len(), 2);
        assert_eq!(out.takeoff.as_deref(), Some("C:/o/metrado.xlsx"));
    }

    #[test]
    fn one_pier_document_with_nulls_parses_too() {
        let doc = r#"{"pier":"P1","found":false,"complete":false,"hm_m":null,"delta_u_cm":null,"steel_total_kg":0.0,
            "infeasible_stories":null,"advice":null,"groups":null}"#;
        let cli = FakeCli::new("onenull", doc, "", 1);
        let out = design(&cli.program, &request(Some("P1"))).unwrap();
        assert!(out.piers[0].groups.is_empty() && out.piers[0].infeasible_stories.is_empty());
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
    fn model3d_reads_the_design_folder_and_hands_the_document_over_untouched() {
        let cli = FakeCli::ok("m3d", r#"{"format":"placaia-model3d/1","stories":[],"piers":[{"pier":"P1","groups":[]}],"summary":{"groups":0}}"#);
        let doc = model3d(&cli.program, " C:/out ").unwrap();
        assert_eq!(doc["piers"][0]["pier"], "P1");
        let calls = cli.calls();
        assert!(calls.contains("model3d") && calls.contains("--from=C:/out") && calls.contains("--json") && !calls.contains("--ifc"), "{calls}");
    }

    #[test]
    fn model3d_refuses_a_blank_folder_and_a_document_of_another_format() {
        let cli = FakeCli::ok("m3d_bad", r#"{"format":"otro/9"}"#);
        assert!(model3d(&cli.program, "  ").unwrap_err().contains("carpeta"));
        assert_eq!(cli.calls(), "", "the CLI must not run without a folder");
        assert!(model3d(&cli.program, "C:/out").unwrap_err().contains("placaia-model3d/1"));
    }

    #[test]
    fn model3d_reports_a_folder_without_results_as_the_cli_says_it() {
        let cli = FakeCli::new("m3d_err", r#"{"error":"no hay archivos resultado_*.json en C:/x","kind":"error"}"#, "", 2);
        assert_eq!(model3d(&cli.program, "C:/x").unwrap_err(), "placaia: no hay archivos resultado_*.json en C:/x");
    }

    #[test]
    fn diagrams_asks_for_the_folder_and_returns_the_index_page() {
        let cli = FakeCli::ok("diag", r#"{"diagrams":[{"pier":"P1"}],"index":"C:/out/diagramas_interaccion.html"}"#);
        assert_eq!(diagrams(&cli.program, " C:/out ").unwrap(), "C:/out/diagramas_interaccion.html");
        let calls = cli.calls();
        assert!(calls.contains("diagram") && calls.contains("--from=C:/out") && calls.contains("--json"), "{calls}");
    }

    #[test]
    fn diagrams_refuses_a_blank_folder_and_an_answer_without_the_index() {
        let cli = FakeCli::ok("diag_bad", r#"{"diagrams":[]}"#);
        assert!(diagrams(&cli.program, "  ").unwrap_err().contains("carpeta"));
        assert_eq!(cli.calls(), "", "the CLI must not run without a folder");
        assert!(diagrams(&cli.program, "C:/out").unwrap_err().contains("diagramas"));
    }

    #[test]
    fn warnings_keep_how_many_cases_they_group() {
        let a: Advertencia = serde_json::from_str(r#"{"criterio":"CRIT-01","tipo":"pendiente","mensaje":"m","casos":3}"#).unwrap();
        assert_eq!(a.casos, Some(3));
        let b: Advertencia = serde_json::from_str(r#"{"criterio":"CRIT-02","tipo":"info","mensaje":"m"}"#).unwrap();
        assert_eq!(b.casos, None);
        assert!(!serde_json::to_string(&b).unwrap().contains("casos"));
    }

    #[test]
    fn model3d_ifc_asks_for_the_file_and_parses_what_was_written() {
        let cli = FakeCli::ok("m3d_ifc", r#"{"format":"placaia-model3d/1","ifc":{"path":"C:/out/e.ifc","storeys":3,"walls":5,"bars":224}}"#);
        let r = model3d_ifc(&cli.program, "C:/out", "C:/out/e.ifc", false).unwrap();
        assert_eq!((r.path.as_str(), r.storeys, r.walls, r.bars), ("C:/out/e.ifc", 3, 5, 224));
        let calls = cli.calls();
        assert!(calls.contains("--from=C:/out") && calls.contains("--ifc=C:/out/e.ifc") && calls.contains("--json"), "{calls}");
        assert!(!calls.contains("--con-contexto"), "without the option the call is what it always was: {calls}");
    }

    #[test]
    fn model3d_ifc_can_include_the_etabs_context() {
        let cli = FakeCli::ok(
            "m3d_ifc_ctx",
            r#"{"format":"placaia-model3d/1","ifc":{"path":"C:/out/e.ifc","storeys":4,"walls":5,"bars":224,"columns":12,"beams":30,"slabs":4}}"#,
        );
        let r = model3d_ifc(&cli.program, "C:/out", "C:/out/e.ifc", true).unwrap();
        assert_eq!((r.columns, r.beams, r.slabs), (12, 30, 4));
        assert!(cli.calls().contains("--con-contexto"), "{}", cli.calls());
    }

    #[test]
    fn load_context_asks_the_cli_to_read_the_open_model_into_the_design_folder() {
        let cli = FakeCli::ok(
            "ctx",
            r#"{"format":"placaia-context/1","path":"C:/out/modelo_etabs.json","counts":{"columns":12,"beams":30,"slabs":4,"walls":6,"stories":5},"warnings":["1 columnas sin sección rectangular"]}"#,
        );
        let r = load_context(&cli.program, " C:/out ", None).unwrap();
        assert_eq!(r.path, "C:/out/modelo_etabs.json");
        assert_eq!((r.counts["columns"], r.counts["slabs"]), (12, 4));
        assert_eq!(r.warnings.len(), 1);
        let calls = cli.calls();
        assert!(calls.contains("context") && calls.contains("--out=C:/out") && calls.contains("--json"), "{calls}");
        assert!(!calls.contains("--drift-factor"), "{calls}");
    }

    #[test]
    fn load_context_passes_the_drift_factor_only_when_there_is_a_valid_one() {
        let cli = FakeCli::ok("ctx_factor", r#"{"format":"placaia-context/1","path":"C:/out/modelo_etabs.json","counts":{},"warnings":[]}"#);
        load_context(&cli.program, "C:/out", Some(6.8)).unwrap();
        assert!(cli.calls().contains("--drift-factor=6.8"), "{}", cli.calls());
        let none = FakeCli::ok("ctx_factor_bad", r#"{"format":"placaia-context/1","path":"p","counts":{},"warnings":[]}"#);
        load_context(&none.program, "C:/out", Some(0.0)).unwrap();
        load_context(&none.program, "C:/out", Some(f64::NAN)).unwrap();
        assert!(!none.calls().contains("--drift-factor"), "{}", none.calls());
    }

    #[test]
    fn load_context_refuses_a_blank_folder_and_a_document_of_another_format() {
        let cli = FakeCli::ok("ctx_bad", r#"{"format":"otro/9"}"#);
        assert!(load_context(&cli.program, " ", None).unwrap_err().contains("carpeta"));
        assert_eq!(cli.calls(), "", "the CLI must not run without a folder");
        assert!(load_context(&cli.program, "C:/out", None).unwrap_err().contains("placaia-context/1"));
    }

    #[test]
    fn load_context_says_in_spanish_that_etabs_is_closed() {
        let closed = FakeCli::new("ctx_closed", r#"{"error":"x","kind":"etabs_not_open"}"#, "", 2);
        assert!(load_context(&closed.program, "C:/out", None).unwrap_err().contains("ETABS no está abierto"));
    }

    #[test]
    fn model3d_ifc_checks_the_target_before_launching_and_needs_the_report_back() {
        let cli = FakeCli::ok("m3d_ifc_bad", r#"{"format":"placaia-model3d/1"}"#);
        assert!(model3d_ifc(&cli.program, "C:/out", "C:/out/e.txt", false).unwrap_err().contains(".ifc"));
        assert!(model3d_ifc(&cli.program, "", "C:/out/e.ifc", false).unwrap_err().contains("carpeta"));
        assert_eq!(cli.calls(), "");
        assert!(model3d_ifc(&cli.program, "C:/out", "C:/out/E.IFC", false).unwrap_err().contains("IFC"));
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

#[cfg(test)]
mod saved_design_tests {
    use super::*;

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("placaia_saved_{}_{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    const RESULT: &str = r#"{"model":"m.EDB","designed":{"PX-A":{"found":true,"complete":true,"steel_total_kg":1500.5,"groups":[]},
        "PY-C":{"found":true,"complete":false,"steel_total_kg":900.0,"groups":[]}},
        "skipped":{"C1":"columna"},"steel_total_kg":2400.5,"complete":false}"#;

    #[test]
    fn a_design_folder_is_read_back_with_its_cards_and_the_files_already_there() {
        let dir = temp("read");
        std::fs::write(dir.join(BUILDING_RESULT), RESULT).unwrap();
        std::fs::write(dir.join("diagramas_interaccion.html"), "<html/>").unwrap();
        std::fs::write(dir.join("detalles_placas_BORRADOR.dxf"), "0").unwrap();
        let saved = read_saved_design(dir.to_str().unwrap()).unwrap().expect("a saved design");
        let names: Vec<&str> = saved.design.piers.iter().map(|p| p.pier.as_str()).collect();
        assert_eq!(names, ["PX-A", "PY-C"]);
        assert_eq!(saved.design.steel_total_kg, 2400.5);
        assert_eq!(saved.design.skipped.get("C1").map(String::as_str), Some("columna"));
        assert_eq!(saved.design.out_dir, dir.to_str().unwrap());
        assert!(saved.modified_ms.is_some());
        assert!(saved.diagrams.as_deref().is_some_and(|p| p.ends_with("diagramas_interaccion.html")));
        assert!(saved.dxf.as_deref().is_some_and(|p| p.ends_with("detalles_placas_BORRADOR.dxf")));
        assert!(saved.ifc.is_none(), "no IFC was generated");
    }

    #[test]
    fn a_folder_without_a_result_or_with_a_broken_one_is_told_apart() {
        let dir = temp("none");
        assert!(read_saved_design(dir.to_str().unwrap()).unwrap().is_none());
        assert!(read_saved_design("  ").unwrap().is_none());
        std::fs::write(dir.join(BUILDING_RESULT), "{no es json").unwrap();
        assert!(read_saved_design(dir.to_str().unwrap()).unwrap_err().contains("no es un JSON válido"));
    }

    #[test]
    fn the_remembered_folder_wins_and_the_fallback_is_used_when_it_has_no_result() {
        let data = temp("data");
        let remembered = temp("remembered");
        let fallback = temp("fallback");
        std::fs::write(fallback.join(BUILDING_RESULT), RESULT).unwrap();
        assert_eq!(read_last_design_dir(&data), None);
        write_last_design_dir(&data, remembered.to_str().unwrap()).unwrap();
        assert_eq!(read_last_design_dir(&data).as_deref(), remembered.to_str());
        // the remembered folder has no result: the fallback answers
        let saved = load_saved_design(&data, fallback.to_str()).unwrap().unwrap();
        assert_eq!(saved.design.out_dir, fallback.to_str().unwrap());
        std::fs::write(remembered.join(BUILDING_RESULT), RESULT.replace("1500.5", "1")).unwrap();
        let saved = load_saved_design(&data, fallback.to_str()).unwrap().unwrap();
        assert_eq!(saved.design.out_dir, remembered.to_str().unwrap());
        assert!(load_saved_design(&temp("empty-data"), None).unwrap().is_none());
        assert!(write_last_design_dir(&data, " ").is_err());
    }

    #[test]
    fn prices_default_to_the_reference_values_then_round_trip_and_refuse_bad_numbers() {
        let dir = temp("precios");
        assert_eq!(read_precios(&dir), Precios { acero: 4.10, concreto: 295.0, bombeo: 38.0, bombeo_on: false });
        std::fs::write(dir.join(SETTINGS_FILE), r#"{"placaia_cli":"x"}"#).unwrap();
        let edited = Precios { acero: 4.5, concreto: 310.0, bombeo: 40.0, bombeo_on: true };
        write_precios(&dir, &edited).unwrap();
        assert_eq!(read_precios(&dir), edited);
        assert!(std::fs::read_to_string(dir.join(SETTINGS_FILE)).unwrap().contains("placaia_cli"), "other settings are kept");
        assert!(write_precios(&dir, &Precios { acero: -1.0, ..edited.clone() }).is_err());
        assert!(write_precios(&dir, &Precios { concreto: f64::NAN, ..edited.clone() }).is_err());
        assert_eq!(read_precios(&dir), edited, "a refused price saves nothing");
    }

    #[test]
    fn the_concrete_of_each_group_survives_the_read_back() {
        let dir = temp("concrete");
        let doc = RESULT.replace(r#""groups":[]}"#, r#""groups":[{"stories":["N1"],"found":true,"steel":{"total_kg":10.0,"concrete_m3":1.68,"kg_per_m3":6.0}}]}"#);
        std::fs::write(dir.join(BUILDING_RESULT), doc).unwrap();
        let saved = read_saved_design(dir.to_str().unwrap()).unwrap().unwrap();
        let steel = saved.design.piers[0].groups[0].steel.as_ref().unwrap();
        assert_eq!((steel.total_kg, steel.concrete_m3), (10.0, Some(1.68)));
    }

    #[test]
    fn only_html_dxf_and_ifc_files_inside_the_design_folder_are_opened() {
        let dir = temp("open");
        let outside = temp("outside");
        for name in ["a.html", "b.dxf", "c.IFC", "d.exe", "e.json"] {
            std::fs::write(dir.join(name), "x").unwrap();
        }
        std::fs::write(outside.join("fuera.html"), "x").unwrap();
        let d = dir.to_str().unwrap();
        for ok in ["a.html", "b.dxf", "c.IFC"] {
            assert!(checked_design_file(d, dir.join(ok).to_str().unwrap()).is_ok(), "{ok}");
        }
        for bad in ["d.exe", "e.json"] {
            assert!(checked_design_file(d, dir.join(bad).to_str().unwrap()).unwrap_err().contains("Solo se abren"), "{bad}");
        }
        assert!(checked_design_file(d, outside.join("fuera.html").to_str().unwrap()).unwrap_err().contains("no está en la carpeta"));
        let sneaky = dir.join("..").join(outside.file_name().unwrap()).join("fuera.html");
        assert!(checked_design_file(d, sneaky.to_str().unwrap()).unwrap_err().contains("no está en la carpeta"));
        assert!(checked_design_file(d, dir.join("falta.html").to_str().unwrap()).unwrap_err().contains("No existe"));
        assert!(checked_design_file("", dir.join("a.html").to_str().unwrap()).is_err());
    }

    fn ifc_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("placaia_ifc_{}_{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn read_ifc_reads_the_default_file_of_the_design_folder() {
        let dir = ifc_dir("default");
        let d = dir.to_str().unwrap();
        std::fs::write(dir.join(IFC_DEFAULT_NAME), "ISO-10303-21;\nDATA;\nENDSEC;").unwrap();
        let r = read_ifc(d, None, &[]).unwrap();
        assert!(r.text.starts_with("ISO-10303-21;"));
        assert!(r.path.ends_with(IFC_DEFAULT_NAME) && !r.path.starts_with(r"\\?\"), "{}", r.path);
        // another .ifc of the folder is fine too, and a blank path means the default
        std::fs::write(dir.join("otro.IFC"), "x").unwrap();
        assert_eq!(read_ifc(d, Some(dir.join("otro.IFC").to_str().unwrap()), &[]).unwrap().text, "x");
        assert!(read_ifc(d, Some("  "), &[]).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_ifc_refuses_other_extensions_and_files_outside_the_folder_unless_picked() {
        let dir = ifc_dir("allow");
        let outside = ifc_dir("allow_outside");
        std::fs::write(dir.join("secreto.txt"), "no").unwrap();
        std::fs::write(outside.join("fuera.ifc"), "afuera").unwrap();
        let d = dir.to_str().unwrap();
        let fuera = outside.join("fuera.ifc");
        assert!(read_ifc(d, Some(dir.join("secreto.txt").to_str().unwrap()), &[]).unwrap_err().contains(".ifc"));
        assert!(read_ifc(d, Some(fuera.to_str().unwrap()), &[]).unwrap_err().contains("no está en la carpeta"));
        // the file the engineer picked in the dialog is allowed, and only that one
        let picked = vec![fuera.clone()];
        assert_eq!(read_ifc(d, Some(fuera.to_str().unwrap()), &picked).unwrap().text, "afuera");
        std::fs::write(outside.join("otro.ifc"), "z").unwrap();
        assert!(read_ifc(d, Some(outside.join("otro.ifc").to_str().unwrap()), &picked).is_err());
        // being picked does not switch the extension rule off
        std::fs::write(outside.join("nota.txt"), "z").unwrap();
        let nota = outside.join("nota.txt");
        assert!(read_ifc(d, Some(nota.to_str().unwrap()), std::slice::from_ref(&nota)).unwrap_err().contains(".ifc"));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn read_ifc_does_not_follow_dot_dot_out_of_the_folder() {
        let base = ifc_dir("dotdot");
        let dir = base.join("diseno");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(base.join("fuera.ifc"), "afuera").unwrap();
        let sneaky = dir.join("..").join("fuera.ifc");
        assert!(read_ifc(dir.to_str().unwrap(), Some(sneaky.to_str().unwrap()), &[]).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn read_ifc_reports_a_missing_file_a_blank_folder_a_directory_and_a_huge_file() {
        let dir = ifc_dir("errors");
        let d = dir.to_str().unwrap();
        assert!(read_ifc(d, None, &[]).unwrap_err().contains("No existe"));
        assert!(read_ifc("  ", None, &[]).unwrap_err().contains("carpeta"));
        std::fs::create_dir_all(dir.join("carpeta.ifc")).unwrap();
        assert!(read_ifc(d, Some(dir.join("carpeta.ifc").to_str().unwrap()), &[]).is_err());
        let big = std::fs::File::create(dir.join("grande.ifc")).unwrap();
        big.set_len(IFC_MAX_BYTES + 1).unwrap();
        assert!(read_ifc(d, Some(dir.join("grande.ifc").to_str().unwrap()), &[]).unwrap_err().contains("MB"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
