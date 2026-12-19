use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

/// A document's text, and the encoding it was converted from when the file
/// wasn't UTF-8 (it's saved back as UTF-8).
#[derive(Serialize)]
pub struct Document {
    text: String,
    encoding: Option<&'static str>,
}

/// Runs file work off the main thread, so a large file or a slow network
/// folder doesn't freeze the window.
pub(crate) async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn read_document(path: String) -> Result<Document, String> {
    blocking(move || read(&path)).await?
}

/// The text only (same decoding as `read_document`).
#[tauri::command]
pub async fn read_text_file(path: String) -> Result<String, String> {
    blocking(move || read(&path).map(|d| d.text)).await?
}

fn read(path: &str) -> Result<Document, String> {
    let bytes = fs::read(path).map_err(|e| format!("Could not open {path}: {e}"))?;
    decode(&bytes).ok_or_else(|| {
        let name = Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.into());
        format!("“{name}” isn't a text file, so it can't be opened.")
    })
}

/// UTF-8 (with or without a BOM); UTF-16 with a BOM; otherwise Windows-1252,
/// the usual encoding of older Western-language files, which gives every
/// byte a character, so nothing turns into "�" and is lost on saving.
/// `None` for binary files (images, PDFs…): saving those as text would
/// destroy them.
fn decode(bytes: &[u8]) -> Option<Document> {
    let utf16 = match bytes {
        [0xFF, 0xFE, rest @ ..] => Some((rest, u16::from_le_bytes as fn([u8; 2]) -> u16)),
        [0xFE, 0xFF, rest @ ..] => Some((rest, u16::from_be_bytes as fn([u8; 2]) -> u16)),
        _ => None,
    };
    if let Some((rest, unit)) = utf16 {
        if rest.len() % 2 != 0 {
            return None;
        }
        let units: Vec<u16> = rest.chunks_exact(2).map(|c| unit([c[0], c[1]])).collect();
        let text = String::from_utf16(&units).ok().filter(|t| !t.contains('\0'))?;
        return Some(Document { text, encoding: Some("UTF-16") });
    }
    // Text files don't contain NUL bytes; nearly every binary format does,
    // near the start.
    if bytes[..bytes.len().min(8192)].contains(&0) {
        return None;
    }
    let utf8 = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    if let Ok(s) = std::str::from_utf8(utf8) {
        return Some(Document { text: s.to_owned(), encoding: None });
    }
    Some(Document { text: bytes.iter().map(|&b| windows_1252(b)).collect(), encoding: Some("Windows-1252") })
}

fn windows_1252(b: u8) -> char {
    // 0x80–0x9F differ from Latin-1; the five unassigned ones stay C1
    // controls, as browsers decode them.
    const HIGH: [u16; 32] = [
        0x20AC, 0x0081, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008D,
        0x017D, 0x008F, 0x0090, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A,
        0x0153, 0x009D, 0x017E, 0x0178,
    ];
    match b {
        0x80..=0x9F => char::from_u32(HIGH[(b - 0x80) as usize] as u32).unwrap_or('\u{FFFD}'),
        _ => b as char,
    }
}

#[tauri::command]
pub async fn write_text_file(path: String, contents: String) -> Result<(), String> {
    blocking(move || write_text(&path, &contents)).await?
}

/// Write atomically: a crash mid-save never leaves a truncated document.
/// A symlink is written through (the file it points to gets the text and the
/// link stays); a file with other hard links is rewritten in place, which
/// keeps the links but isn't atomic.
pub fn write_text(path: &str, contents: &str) -> Result<(), String> {
    let target = fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path));
    write_file(&target, contents.as_bytes()).map_err(|e| format!("Could not save {path}: {e}"))
}

fn write_file(target: &Path, contents: &[u8]) -> std::io::Result<()> {
    let meta = fs::metadata(target).ok();
    if meta.as_ref().is_some_and(|m| hard_links(m) > 1) {
        let mut f = fs::OpenOptions::new().write(true).truncate(true).open(target)?;
        f.write_all(contents)?;
        return f.sync_all();
    }

    let dir = target.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let name = target
        .file_name()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid file name"))?
        .to_string_lossy();
    let (tmp, mut f) = create_temp(dir, &name, meta.is_some())?;
    let result = (|| {
        f.write_all(contents)?;
        f.sync_all()?;
        // Keep the permissions of the file being replaced. Some network
        // shares don't allow changing them; the save goes ahead regardless.
        if let Some(meta) = &meta {
            let _ = fs::set_permissions(&tmp, meta.permissions());
        }
        fs::rename(&tmp, target)?;
        // Make the rename itself durable.
        #[cfg(unix)]
        if let Ok(d) = fs::File::open(dir) {
            let _ = d.sync_all();
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// A new temporary file next to the target, with a name nobody can guess and
/// created exclusively, so a file or symlink planted in a shared folder
/// (such as /tmp) is never written through. When it replaces an existing
/// file it starts private, until it gets that file's permissions; a new
/// document gets the usual ones (0666 less the umask).
fn create_temp(dir: &Path, name: &str, replacing: bool) -> std::io::Result<(PathBuf, fs::File)> {
    use std::time::{SystemTime, UNIX_EPOCH};
    let mut last = None;
    for attempt in 0..16u32 {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let tmp = dir.join(format!(".{name}.{:x}{:x}{attempt}.mdw-tmp", std::process::id(), nanos));
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        if replacing {
            std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
        }
        match opts.open(&tmp) {
            Ok(f) => return Ok((tmp, f)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => last = Some(e),
            Err(e) => return Err(e),
        }
    }
    Err(last.unwrap_or_else(|| std::io::Error::other("no temporary file name")))
}

#[cfg(unix)]
fn hard_links(meta: &fs::Metadata) -> u64 {
    std::os::unix::fs::MetadataExt::nlink(meta)
}

#[cfg(not(unix))]
fn hard_links(_: &fs::Metadata) -> u64 {
    1
}

#[tauri::command]
pub async fn file_exists(path: String) -> bool {
    blocking(move || Path::new(&path).is_file()).await.unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mdw-files-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn save(path: &Path, text: &str) {
        write_text(&path.to_string_lossy(), text).unwrap();
    }

    #[test]
    fn decodes_legacy_encodings_without_loss() {
        let d = decode("café ñ".as_bytes()).unwrap();
        assert_eq!((d.text.as_str(), d.encoding), ("café ñ", None));
        let d = decode(b"\xEF\xBB\xBFhola").unwrap();
        assert_eq!((d.text.as_str(), d.encoding), ("hola", None));
        let d = decode(b"caf\xE9 \x93ma\xF1ana\x94 \x80").unwrap();
        assert_eq!((d.text.as_str(), d.encoding), ("café “mañana” €", Some("Windows-1252")));
        let d = decode(b"\xFF\xFEh\x00\xED\x00").unwrap();
        assert_eq!((d.text.as_str(), d.encoding), ("hí", Some("UTF-16")));
        let d = decode(b"a\r\nb\r\n").unwrap();
        assert_eq!(d.text, "a\r\nb\r\n", "line endings are kept as they are");
    }

    #[test]
    fn binary_files_are_refused() {
        assert!(decode(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR").is_none());
        assert!(decode(b"%PDF-1.7\n%\xE2\xE3\n1 0 obj\x00").is_none());
        assert!(decode(b"\xFF\xFEh\x00i").is_none(), "odd-length UTF-16");
        assert!(decode(b"").is_some(), "an empty file is text");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn new_files_get_the_usual_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let umask = fs::read_to_string("/proc/self/status")
            .unwrap()
            .lines()
            .find_map(|l| l.strip_prefix("Umask:"))
            .map(|v| u32::from_str_radix(v.trim(), 8).unwrap())
            .unwrap();
        let dir = scratch("newfile");
        let doc = dir.join("new.md");
        save(&doc, "text");
        assert_eq!(fs::metadata(&doc).unwrap().permissions().mode() & 0o777, 0o666 & !umask);
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn saving_a_symlink_writes_the_file_it_points_to() {
        let dir = scratch("symlink");
        let real = dir.join("real.md");
        let link = dir.join("link.md");
        fs::write(&real, "old").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        save(&link, "new");
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_to_string(&real).unwrap(), "new");
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn saving_keeps_hard_links_and_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch("links");
        let a = dir.join("a.md");
        let b = dir.join("b.md");
        fs::write(&a, "old").unwrap();
        fs::hard_link(&a, &b).unwrap();
        save(&a, "new");
        assert_eq!(fs::read_to_string(&b).unwrap(), "new");

        let c = dir.join("c.md");
        fs::write(&c, "old").unwrap();
        fs::set_permissions(&c, fs::Permissions::from_mode(0o640)).unwrap();
        save(&c, "new");
        assert_eq!(fs::metadata(&c).unwrap().permissions().mode() & 0o777, 0o640);
        assert_eq!(fs::read_to_string(&c).unwrap(), "new");
        let leftovers: Vec<_> = fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().ends_with(".mdw-tmp")).collect();
        assert!(leftovers.is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_planted_temp_name_is_not_written_through() {
        let dir = scratch("planted");
        let victim = dir.join("victim.txt");
        fs::write(&victim, "keep me").unwrap();
        // The old fixed temp name, pointing at another file.
        std::os::unix::fs::symlink(&victim, dir.join(".doc.md.mdw-tmp")).unwrap();
        let doc = dir.join("doc.md");
        save(&doc, "text");
        assert_eq!(fs::read_to_string(&victim).unwrap(), "keep me");
        assert_eq!(fs::read_to_string(&doc).unwrap(), "text");
        fs::remove_dir_all(dir).unwrap();
    }
}
