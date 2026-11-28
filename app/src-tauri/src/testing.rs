//! Test helpers shared by the modules that run the `placaia` command line.

use std::path::PathBuf;

/// A throwaway "placaia" that logs its arguments, prints a canned stdout/stderr and exits with a code.
pub(crate) struct FakeCli {
    pub dir: PathBuf,
    pub program: String,
}

impl FakeCli {
    pub fn new(name: &str, stdout: &str, stderr: &str, code: i32) -> Self {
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

    pub fn ok(name: &str, stdout: &str) -> Self {
        Self::new(name, stdout, "", 0)
    }

    /// What the CLI was called with (one line per call).
    pub fn calls(&self) -> String {
        std::fs::read_to_string(self.dir.join("args.log")).unwrap_or_default()
    }
}

impl Drop for FakeCli {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}
