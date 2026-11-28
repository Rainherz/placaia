//! "Zapatas": a separate footing-design program (Diseño de zapatas, a project by jhosepzaa) that runs on its
//! own as a local web server. PlacaIA does not contain, compile or compute any of it: this module only
//! remembers where it lives, checks whether it answers, optionally starts it as a child process and
//! stops that process when the app exits. The webview shows the running program in an iframe.
//! Free of Tauri types so it is testable without a window.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;

const URL_KEY: &str = "zapatas_url";
const DIR_KEY: &str = "zapatas_dir";
pub const DEFAULT_URL: &str = "http://localhost:8000";
/// The entry point the teammate's project is started from (relative to its folder).
const SERVER_FILE: [&str; 2] = ["api", "server.py"];
const PROBE_TIMEOUT: Duration = Duration::from_millis(800);
pub const START_TIMEOUT: Duration = Duration::from_secs(30);
const POLL_EVERY: Duration = Duration::from_millis(400);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ZapatasSettings {
    pub url: String,
    pub dir: String,
}

// ---- settings --------------------------------------------------------------------------------

/// Saved values, or the defaults (`http://localhost:8000`, no folder) for what is absent or blank.
pub fn read_settings(data_dir: &Path) -> ZapatasSettings {
    let get = |key: &str| {
        crate::etabs::read_string_setting(data_dir, key)
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    };
    ZapatasSettings { url: get(URL_KEY).unwrap_or_else(|| DEFAULT_URL.into()), dir: get(DIR_KEY).unwrap_or_default() }
}

/// Save the address and the project folder (blank clears either). Other settings are kept.
pub fn write_settings(data_dir: &Path, url: &str, dir: &str) -> Result<ZapatasSettings, String> {
    let url = url.trim();
    let dir = dir.trim();
    if !url.is_empty() {
        parse_url(url)?;
    }
    crate::etabs::update_settings(data_dir, |doc| {
        for (key, value) in [(URL_KEY, url), (DIR_KEY, dir)] {
            if value.is_empty() {
                doc.remove(key);
            } else {
                doc.insert(key.into(), serde_json::Value::String(value.into()));
            }
        }
    })?;
    Ok(read_settings(data_dir))
}

// ---- address ---------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoint {
    pub host: String,
    pub port: u16,
}

/// Only plain-HTTP addresses on this computer are accepted: the program is local, and the same check
/// keeps the webview from framing (or the app from probing) anything else.
pub fn parse_url(url: &str) -> Result<Endpoint, String> {
    let bad = || format!("La dirección «{}» no es válida. Usa una dirección local, por ejemplo {DEFAULT_URL}.", url.trim());
    let trimmed = url.trim();
    let rest = trimmed
        .get(..7)
        .filter(|scheme| scheme.eq_ignore_ascii_case("http://"))
        .map(|_| &trimmed[7..])
        .ok_or_else(bad)?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) => (host, port.parse::<u16>().ok().filter(|p| *p != 0).ok_or_else(bad)?),
        None => (authority, 80),
    };
    let host = host.to_ascii_lowercase();
    if host != "localhost" && host != "127.0.0.1" {
        return Err(bad());
    }
    Ok(Endpoint { host, port })
}

// ---- is it running? --------------------------------------------------------------------------

/// True when something on that address answers an HTTP request. Errors only for an invalid address.
pub fn is_reachable(url: &str) -> Result<bool, String> {
    let ep = parse_url(url)?;
    Ok(probe(&ep, PROBE_TIMEOUT))
}

fn probe(ep: &Endpoint, timeout: Duration) -> bool {
    let Ok(addrs) = (ep.host.as_str(), ep.port).to_socket_addrs() else { return false };
    addrs.into_iter().any(|addr| {
        let Ok(mut stream) = TcpStream::connect_timeout(&addr, timeout) else { return false };
        let _ = stream.set_read_timeout(Some(timeout));
        let _ = stream.set_write_timeout(Some(timeout));
        let request = format!("GET / HTTP/1.0\r\nHost: {}:{}\r\nConnection: close\r\n\r\n", ep.host, ep.port);
        let mut head = [0u8; 5];
        stream.write_all(request.as_bytes()).is_ok() && stream.read_exact(&mut head).is_ok() && &head == b"HTTP/"
    })
}

// ---- starting it -----------------------------------------------------------------------------

/// The teammate's project folder: set, existing, and holding `api/server.py`.
pub fn validate_dir(dir: &str) -> Result<&Path, String> {
    let dir = dir.trim();
    if dir.is_empty() {
        return Err("Indica la carpeta del proyecto de zapatas (la que contiene la carpeta «api») para poder iniciarlo desde PlacaIA.".into());
    }
    let path = Path::new(dir);
    if !path.is_dir() {
        return Err(format!("La carpeta «{dir}» no existe."));
    }
    if !SERVER_FILE.iter().fold(path.to_path_buf(), |p, part| p.join(part)).is_file() {
        return Err(format!("La carpeta «{dir}» no parece el proyecto de zapatas: falta api/server.py."));
    }
    Ok(path)
}

/// Programs tried in order to run the server: the Windows Python launcher, then `python`.
pub fn launch_commands(port: u16) -> Vec<(&'static str, Vec<String>)> {
    let uvicorn = ["-m", "uvicorn", "api.server:app", "--port"];
    let tail = |head: &[&str]| head.iter().chain(uvicorn.iter()).map(|s| s.to_string()).chain([port.to_string()]).collect();
    vec![("py", tail(&["-3"])), ("python", tail(&[]))]
}

fn spawn_server(dir: &Path, port: u16) -> Result<Child, String> {
    for (program, args) in launch_commands(port) {
        let mut cmd = Command::new(program);
        cmd.args(&args).current_dir(dir).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console over the app
        }
        match cmd.spawn() {
            Ok(child) => return Ok(child),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(format!("No se pudo iniciar el programa de zapatas con «{program}»: {e}")),
        }
    }
    Err("No se encontró Python (ni «py» ni «python»). Instálalo o inicia el programa de zapatas por su cuenta con su «Abrir programa.bat».".into())
}

/// Kill the child and, on Windows, the processes it started (the `py` launcher runs Python as a child).
fn kill_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// The program started by PlacaIA, if any. At most one: starting again reuses it.
#[derive(Default)]
pub struct Runner(Mutex<Option<Child>>);

impl Runner {
    /// Whether the child this app started is still alive.
    pub fn is_running(&self) -> bool {
        self.0.lock().map(|mut g| g.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None)))).unwrap_or(false)
    }

    /// Start the program from `dir` and wait for it to answer at `url`. Already answering: nothing is spawned.
    pub fn start(&self, url: &str, dir: &str, timeout: Duration) -> Result<(), String> {
        let ep = parse_url(url)?;
        let dir = validate_dir(dir)?;
        self.start_with(&ep, || spawn_server(dir, ep.port), timeout)
    }

    fn start_with(&self, ep: &Endpoint, spawn: impl FnOnce() -> Result<Child, String>, timeout: Duration) -> Result<(), String> {
        if probe(ep, PROBE_TIMEOUT) {
            return Ok(());
        }
        if !self.is_running() {
            let child = spawn()?;
            *self.0.lock().map_err(|e| e.to_string())? = Some(child);
        }
        let deadline = Instant::now() + timeout;
        loop {
            if probe(ep, PROBE_TIMEOUT) {
                return Ok(());
            }
            if let Some(code) = self.exited() {
                self.stop();
                return Err(format!(
                    "El programa de zapatas se cerró al iniciar (código {code}). Revisa que Python tenga instalados fastapi y uvicorn, \
                     o inícialo con su «Abrir programa.bat»."
                ));
            }
            if Instant::now() >= deadline {
                self.stop();
                return Err(format!(
                    "El programa de zapatas no respondió en {} s. Revisa la carpeta y la dirección, o inícialo con su «Abrir programa.bat».",
                    timeout.as_secs()
                ));
            }
            std::thread::sleep(POLL_EVERY);
        }
    }

    /// Exit code of the child if it already finished.
    fn exited(&self) -> Option<String> {
        let mut guard = self.0.lock().ok()?;
        let status = guard.as_mut()?.try_wait().ok().flatten()?;
        Some(status.code().map_or_else(|| "desconocido".into(), |c| c.to_string()))
    }

    /// Stop the child this app started (a program started by someone else is never touched).
    pub fn stop(&self) {
        if let Some(mut child) = self.0.lock().ok().and_then(|mut g| g.take()) {
            kill_tree(&mut child);
        }
    }
}

/// Open the address in the system browser. Only validated local addresses reach the operating system.
pub fn open_in_browser(url: &str) -> Result<(), String> {
    parse_url(url)?;
    let url = url.trim();
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("explorer");
        c.arg(url).creation_flags(0x0800_0000);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        c.arg(url);
        c
    };
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(url);
        c
    };
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.spawn().map(|_| ()).map_err(|e| format!("No se pudo abrir el navegador: {e}"))
}

/// Open a local report page (the design's `.html` diagrams) with the system's default program.
/// Only an existing `.html` file is accepted: the path goes to the operating system as given.
pub fn open_file(path: &str) -> Result<(), String> {
    let path = path.trim();
    let p = Path::new(path);
    if !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm")) {
        return Err("Solo se abren páginas .html generadas por el diseño.".into());
    }
    if !p.is_file() {
        return Err(format!("No existe el archivo {path}."));
    }
    spawn_open(p, false)
}

/// Hand a validated local file to the operating system: its default program, or (`reveal`) the file
/// shown selected in the file manager. The caller has already checked the path.
pub(crate) fn spawn_open(path: &Path, reveal: bool) -> Result<(), String> {
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("explorer");
        if reveal {
            c.arg(format!("/select,{}", path.display()));
        } else {
            c.arg(path);
        }
        c.creation_flags(0x0800_0000);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        if reveal {
            c.arg("-R");
        }
        c.arg(path);
        c
    };
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(if reveal { path.parent().unwrap_or(path) } else { path });
        c
    };
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    cmd.spawn().map(|_| ()).map_err(|e| format!("No se pudo abrir el archivo: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("placaia_zapatas_{}_{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A tiny HTTP server on a free port: answers every connection with a 200 until the test ends.
    fn serve() -> (u16, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            for stream in listener.incoming().take(3) {
                let Ok(mut s) = stream else { break };
                let mut buf = [0u8; 256];
                let _ = s.read(&mut buf);
                let _ = s.write_all(b"HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\nok");
            }
        });
        (port, handle)
    }

    fn free_port() -> u16 {
        TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    fn sleeper() -> Child {
        #[cfg(windows)]
        let mut c = {
            use std::os::windows::process::CommandExt;
            let mut c = Command::new("ping");
            c.args(["-n", "30", "127.0.0.1"]).creation_flags(0x0800_0000);
            c
        };
        #[cfg(not(windows))]
        let mut c = {
            let mut c = Command::new("sleep");
            c.arg("30");
            c
        };
        c.stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap()
    }

    #[test]
    fn only_an_existing_html_page_is_opened_as_a_file() {
        assert!(open_file("C:/x/programa.exe").unwrap_err().contains(".html"));
        assert!(open_file("C:/no/existe/diagramas.html").unwrap_err().contains("No existe"));
    }

    #[test]
    fn local_http_addresses_parse_and_anything_else_is_refused() {
        assert_eq!(parse_url("http://localhost:8000").unwrap(), Endpoint { host: "localhost".into(), port: 8000 });
        assert_eq!(parse_url(" HTTP://127.0.0.1:9001/app?x=1 ").unwrap(), Endpoint { host: "127.0.0.1".into(), port: 9001 });
        assert_eq!(parse_url("http://localhost/").unwrap().port, 80);
        for bad in ["", "localhost:8000", "https://localhost:8000", "http://example.com:8000", "http://localhost:0", "http://localhost:abc", "http://user@localhost:8000", "http://localhost.evil.com:8000"] {
            assert!(parse_url(bad).unwrap_err().contains("no es válida"), "{bad}");
        }
    }

    #[test]
    fn status_is_reachable_only_when_something_speaks_http() {
        let (port, server) = serve();
        assert!(is_reachable(&format!("http://127.0.0.1:{port}")).unwrap());
        assert!(!is_reachable(&format!("http://127.0.0.1:{}", free_port())).unwrap());
        assert!(is_reachable("http://example.com").is_err());
        drop(server); // the thread ends with the process: its listener only serves three requests
    }

    #[test]
    fn a_listener_that_does_not_speak_http_is_not_the_program() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let silent = std::thread::spawn(move || {
            if let Ok((mut s, _)) = listener.accept() {
                let _ = s.write_all(b"SSH-2.0-x\r\n");
            }
        });
        assert!(!is_reachable(&format!("http://127.0.0.1:{port}")).unwrap());
        silent.join().unwrap();
    }

    #[test]
    fn start_refuses_with_a_clear_message_when_the_folder_is_missing_or_wrong() {
        let runner = Runner::default();
        let err = runner.start(DEFAULT_URL, "  ", Duration::from_millis(50)).unwrap_err();
        assert!(err.contains("Indica la carpeta del proyecto de zapatas"), "{err}");

        let err = runner.start(DEFAULT_URL, r"Z:\no\existe\nunca", Duration::from_millis(50)).unwrap_err();
        assert!(err.contains("no existe"), "{err}");

        let empty = temp("empty");
        let err = runner.start(DEFAULT_URL, empty.to_str().unwrap(), Duration::from_millis(50)).unwrap_err();
        assert!(err.contains("falta api/server.py"), "{err}");
        assert!(!runner.is_running());

        let ok = temp("ok");
        std::fs::create_dir_all(ok.join("api")).unwrap();
        std::fs::write(ok.join("api").join("server.py"), "").unwrap();
        assert!(validate_dir(ok.to_str().unwrap()).is_ok());
    }

    #[test]
    fn the_server_command_runs_uvicorn_on_the_port_of_the_address() {
        let commands = launch_commands(8123);
        assert_eq!(commands[0].0, "py");
        assert_eq!(commands[0].1, ["-3", "-m", "uvicorn", "api.server:app", "--port", "8123"]);
        assert_eq!(commands[1].0, "python");
        assert_eq!(commands[1].1, ["-m", "uvicorn", "api.server:app", "--port", "8123"]);
    }

    #[test]
    fn something_already_answering_is_not_started_again() {
        let (port, _server) = serve();
        let ep = Endpoint { host: "127.0.0.1".into(), port };
        let runner = Runner::default();
        let spawn = || -> Result<Child, String> { panic!("must not spawn") };
        assert!(runner.start_with(&ep, spawn, Duration::from_secs(1)).is_ok());
        assert!(!runner.is_running());
    }

    #[test]
    fn start_waits_until_the_program_answers_and_keeps_the_child_until_stopped() {
        let port = free_port();
        let ep = Endpoint { host: "127.0.0.1".into(), port };
        let late = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(700));
            let listener = TcpListener::bind(("127.0.0.1", port)).unwrap();
            for stream in listener.incoming().take(1) {
                let Ok(mut s) = stream else { break };
                let mut buf = [0u8; 64];
                let _ = s.read(&mut buf);
                let _ = s.write_all(b"HTTP/1.0 200 OK\r\n\r\n");
            }
        });
        let runner = Runner::default();
        assert!(runner.start_with(&ep, || Ok(sleeper()), Duration::from_secs(10)).is_ok());
        assert!(runner.is_running());
        runner.stop();
        assert!(!runner.is_running());
        late.join().unwrap();
    }

    #[test]
    fn a_program_that_never_answers_is_stopped_and_reported() {
        let ep = Endpoint { host: "127.0.0.1".into(), port: free_port() };
        let runner = Runner::default();
        let err = runner.start_with(&ep, || Ok(sleeper()), Duration::from_millis(900)).unwrap_err();
        assert!(err.contains("no respondió"), "{err}");
        assert!(!runner.is_running());
    }

    #[test]
    fn a_program_that_exits_at_once_is_reported_with_its_code() {
        let ep = Endpoint { host: "127.0.0.1".into(), port: free_port() };
        let runner = Runner::default();
        let quick = || {
            #[cfg(windows)]
            let mut c = {
                use std::os::windows::process::CommandExt;
                let mut c = Command::new("cmd");
                c.args(["/C", "exit 3"]).creation_flags(0x0800_0000);
                c
            };
            #[cfg(not(windows))]
            let mut c = {
                let mut c = Command::new("sh");
                c.args(["-c", "exit 3"]);
                c
            };
            c.spawn().map_err(|e| e.to_string())
        };
        let err = runner.start_with(&ep, quick, Duration::from_secs(10)).unwrap_err();
        assert!(err.contains("se cerró al iniciar (código 3)"), "{err}");
    }

    #[test]
    fn settings_default_then_round_trip_and_keep_other_keys() {
        let dir = temp("settings");
        assert_eq!(read_settings(&dir), ZapatasSettings { url: DEFAULT_URL.into(), dir: String::new() });

        std::fs::write(dir.join("settings.json"), r#"{"placaia_cli":"placaia.exe"}"#).unwrap();
        let saved = write_settings(&dir, " http://localhost:8010 ", r"D:\zapatas").unwrap();
        assert_eq!(saved, ZapatasSettings { url: "http://localhost:8010".into(), dir: r"D:\zapatas".into() });
        assert_eq!(read_settings(&dir), saved);
        let text = std::fs::read_to_string(dir.join("settings.json")).unwrap();
        assert!(text.contains("placaia_cli"), "{text}");
        assert!(text.contains("zapatas_url") && text.contains("zapatas_dir"), "{text}");

        assert!(write_settings(&dir, "https://x.com", "").unwrap_err().contains("no es válida"));
        assert_eq!(read_settings(&dir), saved, "a refused address saves nothing");

        let cleared = write_settings(&dir, "", "").unwrap();
        assert_eq!(cleared, ZapatasSettings { url: DEFAULT_URL.into(), dir: String::new() });
        assert!(std::fs::read_to_string(dir.join("settings.json")).unwrap().contains("placaia_cli"));
    }
}
