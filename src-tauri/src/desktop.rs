//! Desktop integration: an applications-menu entry for the AppImage (rpm and
//! deb installs come with one), making the app the default for Markdown
//! files, and file timestamps for noticing outside changes.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Matches the window's Wayland app id / X11 class, so the dock shows the
/// right icon for the running window.
const DESKTOP_ID: &str = "markdown-writer.desktop";
/// What the rpm/deb bundles install.
const BUNDLE_ID: &str = "Markdown Writer.desktop";
const MIME_TYPES: [&str; 2] = ["text/markdown", "text/x-markdown"];

const ICONS: [(u32, &[u8]); 5] = [
    (32, include_bytes!("../icons/32x32.png")),
    (64, include_bytes!("../icons/64x64.png")),
    (128, include_bytes!("../icons/128x128.png")),
    (256, include_bytes!("../icons/128x128@2x.png")),
    (512, include_bytes!("../icons/icon.png")),
];

fn data_home() -> Option<PathBuf> {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))
}

fn application_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = data_home().into_iter().map(|d| d.join("applications")).collect();
    let data_dirs = std::env::var("XDG_DATA_DIRS")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    dirs.extend(data_dirs.split(':').filter(|d| !d.is_empty()).map(|d| Path::new(d).join("applications")));
    dirs
}

/// The `Key=value` lines of a desktop entry's main group.
fn entry_keys(text: &str) -> impl Iterator<Item = (&str, &str)> {
    text.lines()
        .skip_while(|l| l.trim() != "[Desktop Entry]")
        .skip(1)
        .take_while(|l| !l.starts_with('['))
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.trim(), v.trim()))
}

/// Does this entry start the given AppImage? (As written by hand or by an
/// AppImage manager, or escaped as `exec_quote` writes it.)
fn runs(text: &str, appimage: &str) -> bool {
    let quoted = exec_quote(appimage).unwrap_or_default();
    entry_keys(text).any(|(k, v)| (k == "Exec" || k == "TryExec") && (v.contains(appimage) || (!quoted.is_empty() && v.contains(&quoted))))
}

/// Is this an entry for this app, made by something else (an AppImage
/// manager such as Gear Lever or AppImageLauncher)? They copy the bundled
/// entry's window class.
fn is_ours_by_class(text: &str) -> bool {
    entry_keys(text).any(|(k, v)| k == "StartupWMClass" && v == "markdown-writer")
}

struct Entry {
    id: String,
    path: PathBuf,
    /// Written by another program rather than by this app or its package.
    foreign: bool,
}

/// The desktop entry that launches this app, if one is installed. AppImage
/// managers name their entries as they like, so when running from an
/// AppImage, an entry that starts it counts whatever its name.
fn installed_entry() -> Option<Entry> {
    let appimage = std::env::var("APPIMAGE").ok().filter(|p| !p.is_empty());
    let user_entries: Vec<(String, PathBuf, String)> = data_home()
        .and_then(|d| fs::read_dir(d.join("applications")).ok())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let id = e.file_name().to_string_lossy().into_owned();
            if !id.ends_with(".desktop") {
                return None;
            }
            let text = fs::read_to_string(e.path()).ok()?;
            Some((id, e.path(), text))
        })
        .collect();
    let own = |id: &str| id == DESKTOP_ID || id == BUNDLE_ID;
    let entry = |(id, path, _): &(String, PathBuf, String)| Entry { foreign: !own(id), id: id.clone(), path: path.clone() };

    if let Some(img) = &appimage {
        // Prefer our own entry if both exist, so Update keeps working.
        let mut running: Vec<_> = user_entries.iter().filter(|(_, _, t)| runs(t, img)).collect();
        running.sort_by_key(|(id, _, _)| !own(id));
        if let Some(e) = running.first() {
            return Some(entry(e));
        }
    }
    for dir in application_dirs() {
        for id in [DESKTOP_ID, BUNDLE_ID] {
            let path = dir.join(id);
            if path.is_file() {
                return Some(Entry { id: id.to_owned(), path, foreign: false });
            }
        }
    }
    user_entries.iter().find(|(_, _, t)| is_ours_by_class(t)).map(entry)
}

fn query_default() -> Option<String> {
    let out = Command::new("xdg-mime").args(["query", "default", MIME_TYPES[0]]).output().ok()?;
    let id = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    (!id.is_empty()).then_some(id)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopInfo {
    /// Path of the running AppImage, when started from one.
    appimage: Option<String>,
    /// Desktop entry id for this app, if installed.
    entry: Option<String>,
    /// Does that entry point at the running AppImage?
    entry_current: bool,
    /// Was that entry made by another program (an AppImage manager)?
    entry_foreign: bool,
    /// The app that opens .md files now.
    default_app: Option<String>,
}

#[tauri::command]
pub async fn desktop_info() -> DesktopInfo {
    tauri::async_runtime::spawn_blocking(|| {
        let appimage = std::env::var("APPIMAGE").ok().filter(|p| !p.is_empty());
        let entry = installed_entry();
        let entry_current = match (&entry, &appimage) {
            (Some(e), Some(img)) => fs::read_to_string(&e.path).map(|s| runs(&s, img)).unwrap_or(false),
            (Some(_), None) => true,
            _ => false,
        };
        DesktopInfo {
            appimage,
            entry_foreign: entry.as_ref().is_some_and(|e| e.foreign),
            entry: entry.map(|e| e.id),
            entry_current,
            default_app: query_default(),
        }
    })
    .await
    .unwrap_or(DesktopInfo { appimage: None, entry: None, entry_current: false, entry_foreign: false, default_app: None })
}

/// Quote a path for a desktop entry's Exec key. The spec applies two layers:
/// inside double quotes, `"`, `` ` ``, `$` and `\` take a backslash; then the
/// key file's own escaping doubles every backslash. `%` is doubled so it
/// isn't read as a field code. Control characters can't be written at all.
fn exec_quote(path: &str) -> Option<String> {
    let mut s = String::from("\"");
    for c in path.chars() {
        match c {
            c if c.is_control() => return None,
            '%' => s.push_str("%%"),
            '\\' => s.push_str("\\\\\\\\"),
            '"' | '`' | '$' => {
                s.push_str("\\\\");
                s.push(c);
            }
            c => s.push(c),
        }
    }
    s.push('"');
    Some(s)
}

/// Add the running AppImage to the applications menu (icon, file types).
#[tauri::command]
pub async fn desktop_install() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let appimage = std::env::var("APPIMAGE").map_err(|_| "Only needed when running the AppImage.".to_string())?;
        if installed_entry().is_some_and(|e| e.foreign) {
            // A second entry would show the app twice in the app grid.
            return Err("Markdown Writer was added to your applications by another app. Manage it there.".into());
        }
        let home = data_home().ok_or("No home folder")?;
        for (size, bytes) in ICONS {
            let dir = home.join(format!("icons/hicolor/{size}x{size}/apps"));
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            fs::write(dir.join("markdown-writer.png"), bytes).map_err(|e| e.to_string())?;
        }
        let apps = home.join("applications");
        fs::create_dir_all(&apps).map_err(|e| e.to_string())?;
        let entry = format!(
            "[Desktop Entry]\nType=Application\nName=Markdown Writer\nGenericName=Markdown Editor\n\
             Comment=Markdown editor with live preview\nExec={} %F\nIcon=markdown-writer\nTerminal=false\n\
             StartupWMClass=markdown-writer\nStartupNotify=true\nCategories=Utility;TextEditor;\n\
             MimeType={};\nKeywords=markdown;md;notes;writer;editor;\n",
            exec_quote(&appimage).ok_or("The AppImage's path can't be used in a desktop entry.")?,
            MIME_TYPES.join(";")
        );
        let path = apps.join(DESKTOP_ID);
        crate::files::write_text(&path.to_string_lossy(), &entry)?;
        let _ = Command::new("update-desktop-database").arg(&apps).status();
        let _ = Command::new("gtk-update-icon-cache").args(["-f", "-t"]).arg(home.join("icons/hicolor")).status();
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Make this app the default for Markdown files.
#[tauri::command]
pub async fn desktop_set_default() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let id = installed_entry().ok_or("Add Markdown Writer to your applications first.")?.id;
        let status = Command::new("xdg-mime")
            .arg("default")
            .arg(&id)
            .args(MIME_TYPES)
            .status()
            .map_err(|e| format!("Couldn't run xdg-mime: {e}"))?;
        if !status.success() {
            return Err(format!("xdg-mime failed ({status})"));
        }
        Ok(id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize, PartialEq)]
pub struct FileStamp {
    mtime: f64,
    size: u64,
}

/// Modification time (ms) and size, or nothing if the file is gone.
#[tauri::command]
pub async fn file_stamp(path: String) -> Option<FileStamp> {
    let meta = fs::metadata(&path).ok()?;
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs_f64()
        * 1000.0;
    Some(FileStamp { mtime, size: meta.len() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exec_paths_are_escaped_for_both_layers() {
        let path = r#"/home/u/My Apps/100% "x" $y\z.AppImage"#;
        let quoted = exec_quote(path).unwrap();
        assert_eq!(quoted, r#""/home/u/My Apps/100%% \\"x\\" \\$y\\\\z.AppImage""#);
        assert!(runs(&format!("[Desktop Entry]\nExec={quoted} %F\n"), path));
        assert_eq!(exec_quote("/tmp/a\nb"), None);
    }

    const GEAR_LEVER: &str = "[Desktop Entry]\nType=Application\nName=Markdown Writer\n\
        TryExec=/home/u/Applications/markdown_writer.appimage\n\
        Exec=env DESKTOPINTEGRATION=1 /home/u/Applications/markdown_writer.appimage %F\n\
        StartupWMClass=markdown-writer\nX-AppImage-Name=Markdown Writer\n";
    const LAUNCHER: &str = "[Desktop Entry]\nName=Markdown Writer\n\
        Exec=\"/home/u/My Apps/Markdown Writer.AppImage\" %F\nStartupWMClass=markdown-writer\n\
        [Desktop Action New]\nExec=/somewhere/else %F\n";
    const OTHER: &str = "[Desktop Entry]\nName=Other\nExec=/usr/bin/other %F\nStartupWMClass=other\n\
        Comment=not /home/u/Applications/markdown_writer.appimage\n";

    #[test]
    fn finds_entries_that_run_the_appimage() {
        assert!(runs(GEAR_LEVER, "/home/u/Applications/markdown_writer.appimage"));
        assert!(runs(LAUNCHER, "/home/u/My Apps/Markdown Writer.AppImage"));
        assert!(!runs(GEAR_LEVER, "/home/u/Downloads/markdown_writer.appimage"));
        // Only Exec/TryExec of the main group count, not comments or actions.
        assert!(!runs(OTHER, "/home/u/Applications/markdown_writer.appimage"));
        assert!(!runs(LAUNCHER, "/somewhere/else"));
    }

    #[test]
    fn recognises_this_app_by_window_class() {
        assert!(is_ours_by_class(GEAR_LEVER));
        assert!(is_ours_by_class(LAUNCHER));
        assert!(!is_ours_by_class(OTHER));
    }
}
