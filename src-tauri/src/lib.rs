mod desktop;
mod devtools;
mod files;
mod images;
mod languagetool;
mod macos;
mod pdf;
mod session;
mod spell;
mod system;
mod webview;

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

/// Markdown files to open once the frontend has booted: those passed on the
/// command line and, on macOS, those Finder hands over while launching.
#[derive(Default)]
pub struct StartupFiles(pub Mutex<Startup>);

#[derive(Default)]
pub struct Startup {
    files: Vec<String>,
    /// The frontend has taken the files and listens for "open-files".
    taken: bool,
}

/// Opens `files` in the frontend, or keeps them for it if it hasn't booted
/// (a second launch or Finder can hand files over while it's still starting).
fn open_files(app: &tauri::AppHandle, files: Vec<String>) {
    if files.is_empty() {
        return;
    }
    let state = app.state::<StartupFiles>();
    let mut startup = state.0.lock().unwrap();
    if startup.taken {
        let _ = app.emit("open-files", files);
    } else {
        startup.files.extend(files);
    }
}

/// Turn raw CLI arguments into absolute paths of existing files.
fn collect_files<I: IntoIterator<Item = String>>(args: I, cwd: &Path) -> Vec<String> {
    args.into_iter()
        .filter(|a| !a.starts_with('-'))
        .filter_map(|a| {
            let a = a.strip_prefix("file://").map(|s| {
                percent_encoding::percent_decode_str(s).decode_utf8_lossy().into_owned()
            }).unwrap_or(a);
            let p = PathBuf::from(&a);
            let abs = if p.is_absolute() { p } else { cwd.join(p) };
            if abs.is_file() {
                Some(abs.canonicalize().unwrap_or(abs).to_string_lossy().into_owned())
            } else {
                None
            }
        })
        .collect()
}

#[tauri::command]
fn take_startup_files(state: tauri::State<'_, StartupFiles>) -> Vec<String> {
    let mut startup = state.0.lock().unwrap();
    startup.taken = true;
    std::mem::take(&mut startup.files)
}

/// The window only ever shows the app's own page. The frontend opens links
/// itself (in the browser, or as documents); one that slips through to the
/// web view is stopped here instead of replacing the app.
fn app_page(url: &tauri::Url) -> bool {
    let own = match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => {
            url.host_str() == Some("tauri.localhost") || (cfg!(debug_assertions) && url.host_str() == Some("localhost"))
        }
        _ => false,
    };
    own && matches!(url.path(), "" | "/" | "/index.html")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
    let startup = collect_files(std::env::args().skip(1), &cwd);

    // Debug UI checks (MDW_EVAL) must run even while a copy of the app is open.
    let testing = cfg!(debug_assertions) && std::env::var_os("MDW_EVAL").is_some();
    let mut builder = tauri::Builder::default();
    if !testing {
        // Must be registered first: a second launch hands its files to this
        // instance and exits.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let files = collect_files(argv.into_iter().skip(1), Path::new(&cwd));
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
            open_files(app, files);
        }));
    }
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri::plugin::Builder::<tauri::Wry, ()>::new("navigation-guard").on_navigation(|_, url| app_page(url)).build())
        .manage(StartupFiles(Mutex::new(Startup { files: startup, taken: false })))
        .manage(spell::Spell::default())
        .manage(languagetool::LtServer::default());

    let builder = devtools::install(builder);

    builder
        .setup(|app| {
            webview::configure(app);
            #[cfg(target_os = "macos")]
            macos::install_menu(app.handle())?;
            // The window starts hidden so the frontend can restore its size
            // first; never leave it hidden if the frontend fails to boot.
            if let Some(win) = app.get_webview_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    if !win.is_visible().unwrap_or(true) {
                        let _ = win.show();
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            take_startup_files,
            webview::set_spellcheck,
            webview::clipboard_text,
            files::read_document,
            files::read_text_file,
            files::write_text_file,
            files::file_exists,
            images::save_image_bytes,
            images::import_image_file,
            images::clipboard_image,
            images::clipboard_files,
            pdf::export_pdf,
            session::session_read,
            session::session_write,
            session::draft_read,
            session::draft_write,
            session::draft_delete,
            session::drafts_prune,
            system::decoration_layout,
            system::list_fonts,
            system::system_accent,
            spell::spell_dictionaries,
            spell::spell_configure,
            spell::spell_check,
            spell::spell_detect,
            spell::spell_suggest,
            spell::spell_add_word,
            languagetool::lt_check,
            languagetool::lt_local_status,
            languagetool::lt_local_start,
            desktop::desktop_info,
            desktop::desktop_install,
            desktop::desktop_set_default,
            desktop::file_stamp,
            devtools::dev_snapshot,
            devtools::dev_exit,
            devtools::dev_click,
            devtools::dev_log,
            devtools::dev_remove_file,
            devtools::dev_set_clipboard_image,
            devtools::dev_set_clipboard_text,
            devtools::dev_set_clipboard_files,
            devtools::dev_get_clipboard_text,
        ])
        .build(tauri::generate_context!())
        .expect("error while starting Markdown Writer")
        .run(|app, event| {
            // Don't leave a LanguageTool server behind that this app started.
            if let tauri::RunEvent::Exit = event {
                app.state::<languagetool::LtServer>().stop();
            }
            // Finder opens files through an event rather than arguments,
            // both when launching the app and while it runs.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                let files = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .filter(|p| p.is_file())
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                open_files(app, files);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::app_page;

    #[test]
    fn only_the_app_page_can_load() {
        let ok = |u: &str| app_page(&u.parse().unwrap());
        assert!(ok("tauri://localhost"));
        assert!(ok("tauri://localhost/"));
        assert!(ok("tauri://localhost/index.html#x"));
        assert!(ok("http://tauri.localhost/"));
        assert!(!ok("tauri://localhost/notes/other.md"));
        assert!(!ok("https://example.com/"));
        assert!(!ok("file:///etc/passwd"));
        assert!(!ok("http://tauri.localhost.evil.com/"));
    }
}
