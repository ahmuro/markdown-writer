//! Images inserted into a document are stored in an `assets/` folder next to
//! the markdown file and referenced with a relative path.

use std::fs;
use std::path::{Path, PathBuf};
use tauri::ipc::{InvokeBody, Request};

const ASSETS_DIR: &str = "assets";
const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico"];

fn doc_dir(doc_path: &str) -> Result<PathBuf, String> {
    if doc_path.is_empty() {
        return Err("Save the document before adding images.".into());
    }
    Path::new(doc_path)
        .parent()
        .filter(|d| !d.as_os_str().is_empty())
        .map(Path::to_path_buf)
        .ok_or_else(|| "Save the document before adding images.".into())
}

/// Make a file stem safe for a markdown link (no spaces or brackets).
fn sanitize_stem(stem: &str) -> String {
    let mut out = String::with_capacity(stem.len());
    for c in stem.chars() {
        let c = if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '-' };
        if c == '-' && out.ends_with('-') {
            continue;
        }
        out.push(c);
    }
    let out = out.trim_matches(|c| c == '-' || c == '.').to_string();
    if out.is_empty() { "image".into() } else { out.chars().take(80).collect() }
}

fn sanitize_ext(ext: &str) -> Result<String, String> {
    let ext = ext.trim_start_matches('.').to_ascii_lowercase();
    if IMAGE_EXTS.contains(&ext.as_str()) {
        Ok(ext)
    } else {
        Err(format!("Unsupported image type: .{ext}"))
    }
}

fn unique_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut candidate = dir.join(format!("{stem}.{ext}"));
    let mut n = 1;
    while candidate.exists() {
        candidate = dir.join(format!("{stem}-{n}.{ext}"));
        n += 1;
    }
    candidate
}

/// Path of `file` relative to `base`, using forward slashes.
fn relative_link(base: &Path, file: &Path) -> String {
    match file.strip_prefix(base) {
        Ok(rel) => rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"),
        Err(_) => file.to_string_lossy().into_owned(),
    }
}

fn store_bytes(doc_path: &str, bytes: &[u8], ext: &str, stem: Option<&str>) -> Result<String, String> {
    let base = doc_dir(doc_path)?;
    let assets = base.join(ASSETS_DIR);
    fs::create_dir_all(&assets).map_err(|e| format!("Could not create {}: {e}", assets.display()))?;
    let stem = match stem.map(sanitize_stem) {
        Some(s) if s != "image" => s,
        _ => format!("pasted-image-{}", chrono::Local::now().format("%Y%m%d-%H%M%S")),
    };
    let dest = unique_path(&assets, &stem, ext);
    fs::write(&dest, bytes).map_err(|e| format!("Could not write {}: {e}", dest.display()))?;
    Ok(relative_link(&base, &dest))
}

fn header<'a>(req: &'a Request<'_>, name: &str) -> Option<String> {
    req.headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(|v| percent_encoding::percent_decode_str(v).decode_utf8_lossy().into_owned())
}

/// Save raw image bytes (pasted or dropped from another app).
/// Headers: `x-doc-path` (URI-encoded), `x-ext`, optional `x-name`.
#[tauri::command]
pub async fn save_image_bytes(request: Request<'_>) -> Result<String, String> {
    let doc_path = header(&request, "x-doc-path").unwrap_or_default();
    let ext = sanitize_ext(&header(&request, "x-ext").unwrap_or_else(|| "png".into()))?;
    let name = header(&request, "x-name");
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected raw image data".into());
    };
    if bytes.is_empty() {
        return Err("The image is empty".into());
    }
    let bytes = bytes.clone();
    crate::files::blocking(move || store_bytes(&doc_path, &bytes, &ext, name.as_deref())).await?
}

/// Copy an image file into the document's assets folder.
/// Files already inside that folder are linked without copying.
#[tauri::command]
pub async fn import_image_file(doc_path: String, src_path: String) -> Result<String, String> {
    crate::files::blocking(move || import_file(&doc_path, &src_path)).await?
}

fn import_file(doc_path: &str, src_path: &str) -> Result<String, String> {
    let base = doc_dir(&doc_path)?;
    let src = Path::new(&src_path);
    let src = src.canonicalize().map_err(|e| format!("Could not read {src_path}: {e}"))?;
    let ext = sanitize_ext(&src.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default())?;

    let assets = base.join(ASSETS_DIR);
    let canon_base = base.canonicalize().unwrap_or(base.clone());
    if let Ok(canon_assets) = assets.canonicalize() {
        if src.starts_with(&canon_assets) {
            return Ok(relative_link(&canon_base, &src));
        }
    }

    fs::create_dir_all(&assets).map_err(|e| format!("Could not create {}: {e}", assets.display()))?;
    let stem = sanitize_stem(&src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default());

    // Re-inserting the same image reuses the earlier copy.
    let same_name = assets.join(format!("{stem}.{ext}"));
    let same_size = |a: &Path, b: &Path| matches!((fs::metadata(a), fs::metadata(b)), (Ok(x), Ok(y)) if x.len() == y.len());
    if same_name.is_file() && same_size(&same_name, &src) {
        if let (Ok(a), Ok(b)) = (fs::read(&same_name), fs::read(&src)) {
            if a == b {
                return Ok(relative_link(&base, &same_name));
            }
        }
    }

    let dest = unique_path(&assets, &stem, &ext);
    fs::copy(&src, &dest).map_err(|e| format!("Could not copy image: {e}"))?;
    Ok(relative_link(&base, &dest))
}

/// Fallback for pastes where the webview exposes no image data: read the
/// system clipboard directly and store it as PNG. Returns `None` when the
/// clipboard holds no image, and the error `NEEDS_SAVE` when there is an
/// image but the document has no location yet.
#[tauri::command]
pub async fn clipboard_image(doc_path: String) -> Result<Option<String>, String> {
    let img = tauri::async_runtime::spawn_blocking(|| {
        let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
        match cb.get_image() {
            Ok(img) => Ok(Some(img)),
            Err(arboard::Error::ContentNotAvailable) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())??;

    let Some(img) = img else { return Ok(None) };
    if doc_path.is_empty() {
        return Err("NEEDS_SAVE".into());
    }
    let rgba = image::RgbaImage::from_raw(img.width as u32, img.height as u32, img.bytes.into_owned())
        .ok_or("Clipboard image has an unexpected size")?;
    let mut png = std::io::Cursor::new(Vec::new());
    rgba.write_to(&mut png, image::ImageFormat::Png).map_err(|e| e.to_string())?;
    store_bytes(&doc_path, png.get_ref(), "png", None).map(Some)
}

/// Files and folders copied in a file manager. WebKit keeps their paths from
/// the page, so paste asks for them here.
#[tauri::command]
pub async fn clipboard_files() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
        match cb.get().file_list() {
            Ok(paths) => Ok(paths.into_iter().map(|p| p.to_string_lossy().into_owned()).collect()),
            Err(arboard::Error::ContentNotAvailable) => Ok(Vec::new()),
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stems_are_link_safe() {
        assert_eq!(sanitize_stem("My Screenshot (2)"), "My-Screenshot-2");
        assert_eq!(sanitize_stem("  "), "image");
        assert_eq!(sanitize_stem("ok_name-1"), "ok_name-1");
        assert_eq!(sanitize_stem("ñandú café"), "ñandú-café");
    }

    #[test]
    fn relative_links_use_forward_slashes() {
        let base = Path::new("/home/u/notes");
        assert_eq!(relative_link(base, Path::new("/home/u/notes/assets/a.png")), "assets/a.png");
    }
}
