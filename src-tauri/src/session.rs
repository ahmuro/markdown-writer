//! Session restore: which documents were open, plus drafts of text that was
//! never saved. Both live in the app data folder, so closing the window never
//! loses work and untitled documents come back on the next launch.

use std::fs;
use std::io::ErrorKind;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

use crate::files::blocking;

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(dir.join("drafts")).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    Ok(dir)
}

/// Draft ids come from the frontend; keep them to a safe file name.
fn draft_path(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let ok = !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if !ok {
        return Err(format!("Invalid draft id: {id}"));
    }
    Ok(data_dir(app)?.join("drafts").join(format!("{id}.md")))
}

fn write(path: PathBuf, contents: String) -> Result<(), String> {
    crate::files::write_text(&path.to_string_lossy(), &contents)
}

#[tauri::command]
pub async fn session_read(app: AppHandle) -> Result<Option<String>, String> {
    blocking(move || match fs::read_to_string(data_dir(&app)?.join("session.json")) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Could not read the last session: {e}")),
    })
    .await?
}

#[tauri::command]
pub async fn session_write(app: AppHandle, json: String) -> Result<(), String> {
    blocking(move || write(data_dir(&app)?.join("session.json"), json)).await?
}

#[tauri::command]
pub async fn draft_read(app: AppHandle, id: String) -> Result<String, String> {
    blocking(move || fs::read_to_string(draft_path(&app, &id)?).map_err(|e| format!("Could not read draft {id}: {e}"))).await?
}

#[tauri::command]
pub async fn draft_write(app: AppHandle, id: String, contents: String) -> Result<(), String> {
    blocking(move || write(draft_path(&app, &id)?, contents)).await?
}

#[tauri::command]
pub async fn draft_delete(app: AppHandle, id: String) -> Result<(), String> {
    blocking(move || match fs::remove_file(draft_path(&app, &id)?) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    })
    .await?
}

/// Delete drafts that no open document refers to.
#[tauri::command]
pub async fn drafts_prune(app: AppHandle, keep: Vec<String>) -> Result<(), String> {
    blocking(move || {
        let dir = data_dir(&app)?.join("drafts");
        for entry in fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let id = name.strip_suffix(".md").unwrap_or(&name);
            if !keep.iter().any(|k| k == id) {
                let _ = fs::remove_file(entry.path());
            }
        }
        Ok(())
    })
    .await?
}
