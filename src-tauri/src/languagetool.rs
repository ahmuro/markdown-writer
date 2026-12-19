//! Grammar checking through a LanguageTool server: the local one (started on
//! demand from the `languagetool` package), the public API, LanguageTool
//! Premium or any other URL. Requests go through Rust so any server works
//! without loosening the webview's content security policy.

use serde::Deserialize;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;

pub const LOCAL_PORT: u16 = 8081;

/// The server process this app started, if any (stopped when the app exits).
#[derive(Default)]
pub struct LtServer(pub Mutex<Option<Child>>);

impl LtServer {
    pub fn stop(&self) {
        if let Ok(mut guard) = self.0.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .build()
        .into()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LtCheck {
    /// Base URL, e.g. "http://127.0.0.1:8081" or "https://api.languagetool.org".
    server: String,
    /// The text as LanguageTool "annotated text" JSON (prose vs. markup).
    data: String,
    language: String,
    preferred_variants: Option<String>,
    username: Option<String>,
    api_key: Option<String>,
    disabled_rules: Option<String>,
    picky: Option<bool>,
}

/// Run one check; returns LanguageTool's JSON response unchanged.
#[tauri::command]
pub async fn lt_check(req: LtCheck) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let url = format!("{}/v2/check", req.server.trim_end_matches('/'));
        let mut form: Vec<(&str, String)> = vec![("data", req.data), ("language", req.language.clone())];
        if req.language == "auto" {
            if let Some(v) = req.preferred_variants.filter(|v| !v.is_empty()) {
                form.push(("preferredVariants", v));
            }
        }
        if let (Some(u), Some(k)) = (req.username.filter(|u| !u.is_empty()), req.api_key.filter(|k| !k.is_empty())) {
            form.push(("username", u));
            form.push(("apiKey", k));
        }
        if let Some(r) = req.disabled_rules.filter(|r| !r.is_empty()) {
            form.push(("disabledRules", r));
        }
        if req.picky == Some(true) {
            form.push(("level", "picky".into()));
        }
        let mut resp = agent(Duration::from_secs(25))
            .post(&url)
            .send_form(form.iter().map(|(k, v)| (*k, v.as_str())))
            .map_err(|e| format!("Couldn't reach LanguageTool at {}: {e}", req.server))?;
        let status = resp.status().as_u16();
        let body = resp.body_mut().read_to_string().map_err(|e| e.to_string())?;
        match status {
            200 => Ok(body),
            429 => Err("LanguageTool's rate limit was reached; checking again shortly.".into()),
            413 => Err("The text is too long for this LanguageTool server.".into()),
            _ => Err(format!("LanguageTool error {status}: {}", body.lines().next().unwrap_or(""))),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn local_url() -> String {
    format!("http://127.0.0.1:{LOCAL_PORT}")
}

fn ping_local() -> bool {
    agent(Duration::from_millis(800))
        .get(format!("{}/v2/languages", local_url()))
        .call()
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

/// The LanguageTool server jar from a distribution package (or Homebrew on
/// macOS) or an unpacked download in ~/.local/share/languagetool (also
/// ~/Library/Application Support/languagetool on macOS).
fn find_server_jar() -> Option<PathBuf> {
    let fixed = [
        "/usr/share/java/languagetool/languagetool-server.jar",
        "/usr/share/languagetool/languagetool-server.jar",
        "/usr/lib/languagetool/languagetool-server.jar",
        "/opt/languagetool/languagetool-server.jar",
        #[cfg(target_os = "macos")]
        "/opt/homebrew/opt/languagetool/libexec/languagetool-server.jar",
        #[cfg(target_os = "macos")]
        "/usr/local/opt/languagetool/libexec/languagetool-server.jar",
    ];
    if let Some(p) = fixed.iter().map(PathBuf::from).find(|p| p.is_file()) {
        return Some(p);
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let data_home = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| home.as_ref().map(|h| h.join(".local/share")));
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut bases: Vec<PathBuf> = data_home.into_iter().map(|d| d.join("languagetool")).collect();
    #[cfg(target_os = "macos")]
    bases.extend(home.map(|h| h.join("Library/Application Support/languagetool")));
    bases.into_iter().find_map(|base| {
        std::iter::once(base.clone())
            .chain(std::fs::read_dir(&base).ok()?.flatten().map(|e| e.path()))
            .map(|d| d.join("languagetool-server.jar"))
            .find(|p| p.is_file())
    })
}

/// The java to run LanguageTool with. Apps started from Finder don't get the
/// shell's PATH, and Homebrew's Java isn't on the system one, so macOS looks
/// in JAVA_HOME and Homebrew first.
fn java() -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        let candidates = std::env::var_os("JAVA_HOME")
            .map(|h| PathBuf::from(h).join("bin/java"))
            .into_iter()
            .chain(["/opt/homebrew/opt/openjdk/bin/java", "/usr/local/opt/openjdk/bin/java"].map(PathBuf::from));
        if let Some(p) = candidates.into_iter().find(|p| p.is_file()) {
            return p;
        }
    }
    PathBuf::from("java")
}

/// Is the local server answering?
#[tauri::command]
pub async fn lt_local_status() -> bool {
    tauri::async_runtime::spawn_blocking(ping_local).await.unwrap_or(false)
}

/// Make sure a local server is running, starting one if needed. Resolves
/// once it answers (Java takes a few seconds to start).
#[tauri::command]
pub async fn lt_local_start(state: State<'_, LtServer>) -> Result<String, String> {
    if tauri::async_runtime::spawn_blocking(ping_local).await.unwrap_or(false) {
        return Ok("running".into());
    }
    {
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        let alive = guard.as_mut().is_some_and(|c| c.try_wait().ok().flatten().is_none());
        if !alive {
            let jar = find_server_jar().ok_or(
                "LanguageTool isn't installed. Install the languagetool package, or pick another server in Preferences.",
            )?;
            let dir = jar.parent().unwrap_or(jar.as_path());
            let classpath = format!("{}:{}/libs/*", jar.display(), dir.display());
            let child = Command::new(java())
                .args(["-Xmx1g", "-cp", &classpath, "org.languagetool.server.HTTPServer", "--port", &LOCAL_PORT.to_string()])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| match e.kind() {
                    std::io::ErrorKind::NotFound => "Java isn't installed, and LanguageTool needs it.".to_string(),
                    _ => format!("Couldn't start LanguageTool: {e}"),
                })?;
            *guard = Some(child);
        }
    }
    for _ in 0..90 {
        tokio_sleep(Duration::from_millis(400)).await;
        if tauri::async_runtime::spawn_blocking(ping_local).await.unwrap_or(false) {
            return Ok("started".into());
        }
        let mut guard = state.0.lock().map_err(|e| e.to_string())?;
        if let Some(child) = guard.as_mut() {
            if let Ok(Some(status)) = child.try_wait() {
                guard.take();
                return Err(format!("LanguageTool stopped while starting ({status})."));
            }
        }
    }
    Err("LanguageTool is taking too long to start.".into())
}

async fn tokio_sleep(d: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(d)).await;
}
