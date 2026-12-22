//! Debug-build helpers for automated UI checks. Compiled out of release
//! builds' behaviour: the commands exist but refuse to run.
//!
//! `MDW_EVAL=/path/script.js` evaluates a script after the page loads; the
//! script can call `dev_snapshot` / `dev_exit` through the IPC bridge.

use tauri::Runtime;

pub fn install<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    #[cfg(debug_assertions)]
    if let Ok(script_path) = std::env::var("MDW_EVAL") {
        return builder.on_page_load(move |webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                match std::fs::read_to_string(&script_path) {
                    Ok(js) => {
                        let _ = webview.eval(&js);
                    }
                    Err(e) => eprintln!("MDW_EVAL: {e}"),
                }
            }
        });
    }
    builder
}

#[tauri::command]
pub async fn dev_snapshot(window: tauri::WebviewWindow, path: String) -> Result<(), String> {
    if !cfg!(debug_assertions) {
        return Err("unavailable".into());
    }
    #[cfg(target_os = "linux")]
    {
        use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};
        let (tx, mut rx) = tauri::async_runtime::channel::<Result<(), String>>(1);
        window
            .with_webview(move |wv| {
                let webview = wv.inner();
                webview.snapshot(
                    SnapshotRegion::Visible,
                    SnapshotOptions::NONE,
                    None::<&gtk::gio::Cancellable>,
                    move |res| {
                        let out = res.map_err(|e| e.to_string()).and_then(|surface| {
                            let img = gtk::cairo::ImageSurface::try_from(surface)
                                .map_err(|_| "not an image surface".to_string())?;
                            let mut f = std::fs::File::create(&path).map_err(|e| e.to_string())?;
                            img.write_to_png(&mut f).map_err(|e| e.to_string())
                        });
                        let _ = tx.try_send(out);
                    },
                );
            })
            .map_err(|e| e.to_string())?;
        return rx.recv().await.unwrap_or_else(|| Err("snapshot interrupted".into()));
    }
    #[allow(unreachable_code)]
    {
        let _ = (window, path);
        Err("unsupported".into())
    }
}

/// A real mouse click (press and release) at viewport coordinates, fed
/// through GTK so WebKit does its own hit-testing, selection handling and
/// context-menu triggering, unlike events dispatched from JavaScript.
#[tauri::command]
pub async fn dev_click(window: tauri::WebviewWindow, x: f64, y: f64, button: u32) -> Result<(), String> {
    if !cfg!(debug_assertions) {
        return Err("unavailable".into());
    }
    #[cfg(target_os = "linux")]
    {
        use gtk::gdk;
        use gtk::glib::translate::{IntoGlib, ToGlibPtr, ToGlibPtrMut};
        use gtk::prelude::*;
        let (tx, mut rx) = tauri::async_runtime::channel::<Result<(), String>>(1);
        window
            .with_webview(move |wv| {
                let out = (|| {
                    let widget: gtk::Widget = wv.inner().upcast();
                    let win = widget.window().ok_or("web view has no window")?;
                    let pointer = gdk::Display::default()
                        .and_then(|d| d.default_seat())
                        .and_then(|s| s.pointer())
                        .ok_or("no pointer device")?;
                    let (_, ox, oy) = win.origin();
                    let time = (gtk::glib::monotonic_time() / 1000) as u32;
                    let mask = match button {
                        1 => gdk::ModifierType::BUTTON1_MASK,
                        2 => gdk::ModifierType::BUTTON2_MASK,
                        _ => gdk::ModifierType::BUTTON3_MASK,
                    };
                    for (ty, state) in [
                        (gdk::EventType::ButtonPress, gdk::ModifierType::empty()),
                        (gdk::EventType::ButtonRelease, mask),
                    ] {
                        let mut ev = gdk::Event::new(ty);
                        ev.set_device(Some(&pointer));
                        // SAFETY: `ev` is a button event, so its union holds a
                        // GdkEventButton; the window reference is owned by
                        // the event and released when it's freed.
                        unsafe {
                            let raw = ToGlibPtrMut::<*mut gdk::ffi::GdkEvent>::to_glib_none_mut(&mut ev).0 as *mut gdk::ffi::GdkEventButton;
                            (*raw).window = win.to_glib_full();
                            (*raw).send_event = 1;
                            (*raw).time = time + if state.is_empty() { 0 } else { 60 };
                            (*raw).x = x;
                            (*raw).y = y;
                            (*raw).x_root = ox as f64 + x;
                            (*raw).y_root = oy as f64 + y;
                            (*raw).button = button;
                            (*raw).state = state.into_glib();
                        }
                        gtk::main_do_event(&mut ev);
                    }
                    Ok(())
                })();
                let _ = tx.try_send(out);
            })
            .map_err(|e| e.to_string())?;
        return rx.recv().await.unwrap_or_else(|| Err("click interrupted".into()));
    }
    #[allow(unreachable_code)]
    {
        let _ = (window, x, y, button);
        Err("unsupported".into())
    }
}

#[tauri::command]
pub fn dev_exit(app: tauri::AppHandle, code: i32) -> Result<(), String> {
    if !cfg!(debug_assertions) {
        return Err("unavailable".into());
    }
    app.exit(code);
    Ok(())
}

/// Delete a file, so tests can simulate another program removing it.
#[tauri::command]
pub fn dev_remove_file(path: String) -> Result<(), String> {
    if !cfg!(debug_assertions) {
        return Err("unavailable".into());
    }
    std::fs::remove_file(path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn dev_log(message: String) {
    if cfg!(debug_assertions) {
        eprintln!("[webview] {message}");
    }
}

/// Put a PNG on the system clipboard (kept alive for the session) so tests
/// can exercise the clipboard-image paste fallback.
#[tauri::command]
pub fn dev_set_clipboard_image(path: String) -> Result<(), String> {
    if !cfg!(debug_assertions) {
        return Err("unavailable".into());
    }
    use std::sync::{Mutex, OnceLock};
    static CLIP: OnceLock<Mutex<arboard::Clipboard>> = OnceLock::new();
    let img = image::open(&path).map_err(|e| e.to_string())?.to_rgba8();
    let (w, h) = img.dimensions();
    let clip = CLIP.get_or_init(|| Mutex::new(arboard::Clipboard::new().expect("clipboard")));
    clip.lock()
        .unwrap()
        .set_image(arboard::ImageData { width: w as usize, height: h as usize, bytes: img.into_raw().into() })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn dev_set_clipboard_text(text: String) -> Result<(), String> {
    if !cfg!(debug_assertions) {
        return Err("unavailable".into());
    }
    use std::sync::{Mutex, OnceLock};
    static CLIP: OnceLock<Mutex<arboard::Clipboard>> = OnceLock::new();
    let clip = CLIP.get_or_init(|| Mutex::new(arboard::Clipboard::new().expect("clipboard")));
    clip.lock().unwrap().set_text(text).map_err(|e| e.to_string())
}

/// Put files on the clipboard as a file manager's Copy does (a URI list),
/// which WebKit hides from the page.
#[tauri::command]
pub fn dev_set_clipboard_files(paths: Vec<String>) -> Result<(), String> {
    if !cfg!(debug_assertions) {
        return Err("unavailable".into());
    }
    use std::sync::{Mutex, OnceLock};
    static CLIP: OnceLock<Mutex<arboard::Clipboard>> = OnceLock::new();
    let clip = CLIP.get_or_init(|| Mutex::new(arboard::Clipboard::new().expect("clipboard")));
    clip.lock().unwrap().set().file_list(&paths).map_err(|e| e.to_string())
}

/// The clipboard text as GTK holds it in this process, to check what the
/// app's Copy put there. The compositor's clipboard can't be read back here:
/// Wayland only accepts a new clipboard from real input, which `dev_click`
/// can't supply.
#[tauri::command]
pub async fn dev_get_clipboard_text(window: tauri::WebviewWindow) -> Result<String, String> {
    if !cfg!(debug_assertions) {
        return Err("unavailable".into());
    }
    #[cfg(target_os = "linux")]
    {
        let (tx, mut rx) = tauri::async_runtime::channel::<Option<String>>(1);
        window
            .with_webview(move |_| {
                let clip = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
                clip.request_text(move |_, text| {
                    let _ = tx.try_send(text.map(String::from));
                });
            })
            .map_err(|e| e.to_string())?;
        return rx.recv().await.flatten().ok_or_else(|| "no text on the clipboard".into());
    }
    #[allow(unreachable_code)]
    {
        let _ = window;
        Err("unsupported".into())
    }
}
