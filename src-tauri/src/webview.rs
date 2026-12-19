//! Native webview settings that aren't exposed through Tauri's config.

use tauri::Manager;

/// Let the editor's own Cut/Copy/Paste menu items use the clipboard.
pub fn configure(app: &tauri::App) {
    let Some(win) = app.get_webview_window("main") else { return };
    #[cfg(target_os = "linux")]
    let _ = win.with_webview(|wv| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = wv.inner().settings() {
            settings.set_javascript_can_access_clipboard(true);
        }
    });
    #[cfg(not(target_os = "linux"))]
    let _ = win;
}

/// The clipboard's text. Used for the context menu's Paste on macOS, where
/// WebKit shows a "Paste" bubble before every read from the page.
#[tauri::command]
pub fn clipboard_text() -> Result<String, String> {
    arboard::Clipboard::new().and_then(|mut c| c.get_text()).map_err(|e| e.to_string())
}

/// Spell checking languages: the system locale plus English.
#[cfg(target_os = "linux")]
fn spell_languages() -> Vec<String> {
    let mut langs = Vec::new();
    for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(v) = std::env::var(var) {
            let code = v.split(['.', '@']).next().unwrap_or("").to_string();
            if code.len() >= 2 && code != "C" && code != "POSIX" {
                langs.push(code);
                break;
            }
        }
    }
    if !langs.iter().any(|l| l.starts_with("en")) {
        langs.push("en_US".into());
    }
    langs
}

#[tauri::command]
pub fn set_spellcheck(window: tauri::WebviewWindow, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        window
            .with_webview(move |wv| {
                use webkit2gtk::{WebContextExt, WebViewExt};
                if let Some(ctx) = wv.inner().context() {
                    ctx.set_spell_checking_enabled(enabled);
                    if enabled {
                        let langs = spell_languages();
                        let refs: Vec<&str> = langs.iter().map(String::as_str).collect();
                        ctx.set_spell_checking_languages(&refs);
                    }
                }
            })
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (window, enabled);
        Ok(())
    }
}
