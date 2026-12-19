//! Offline spell checking with the system's Hunspell dictionaries, through
//! spellbook (a pure-Rust Hunspell). Several languages are checked at once:
//! a word is correct if any enabled dictionary knows it, so English and
//! Spanish can be mixed in the same document without switching.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct Speller {
    dicts: Vec<(String, spellbook::Dictionary)>,
    personal: HashSet<String>,
}

impl Speller {
    fn known(&self, word: &str) -> bool {
        self.personal.contains(word)
            || self.personal.contains(&word.to_lowercase())
            || self.dicts.iter().any(|(_, d)| d.check(word))
    }
}

#[derive(Default, Clone)]
pub struct Spell(pub Arc<RwLock<Speller>>);

/// Where Hunspell dictionaries are installed, most specific first.
fn dict_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let data_home = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| home.map(|h| h.join(".local/share")));
    if let Some(d) = data_home {
        dirs.push(d.join("hunspell"));
    }
    let data_dirs = std::env::var("XDG_DATA_DIRS")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    for d in data_dirs.split(':').filter(|d| !d.is_empty()) {
        dirs.push(Path::new(d).join("hunspell"));
        dirs.push(Path::new(d).join("myspell"));
    }
    dirs.push("/usr/share/hunspell".into());
    dirs.push("/usr/share/myspell/dicts".into());
    // macOS has no Hunspell dictionaries of its own; these are where they go
    // by hand (~/Library/Spelling) or from Homebrew.
    #[cfg(target_os = "macos")]
    {
        if let Some(h) = std::env::var_os("HOME").map(PathBuf::from) {
            dirs.push(h.join("Library/Spelling"));
        }
        dirs.push("/Library/Spelling".into());
        dirs.push("/opt/homebrew/share/hunspell".into());
    }
    let mut seen = HashSet::new();
    dirs.retain(|d| seen.insert(d.clone()));
    dirs
}

/// Installed dictionaries by language code (e.g. "en_US", "es_ANY"), each
/// file once.
fn find_dictionaries() -> BTreeMap<String, PathBuf> {
    distinct(all_dictionaries())
}

/// Every installed dictionary name, including names linked to the same file.
fn all_dictionaries() -> BTreeMap<String, PathBuf> {
    let mut found = BTreeMap::new();
    for dir in dict_dirs() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("dic") || !path.with_extension("aff").is_file() {
                continue;
            }
            let Some(code) = path.file_stem().and_then(|s| s.to_str()) else { continue };
            if code.starts_with("hyph") || code.starts_with("th_") {
                continue;
            }
            found.entry(code.to_owned()).or_insert(path);
        }
    }
    found
}

fn real_path(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_owned())
}

/// Drops names that are the same file as another: Arch links `en_US` to
/// `en_US-large`, and loading both would only double the work (and make
/// every English paragraph a tie in `spell_detect`). The shorter, plain
/// name is kept.
fn distinct(found: BTreeMap<String, PathBuf>) -> BTreeMap<String, PathBuf> {
    let mut by_file: BTreeMap<PathBuf, String> = BTreeMap::new();
    for (code, path) in &found {
        let keep = by_file.entry(real_path(path)).or_insert_with(|| code.clone());
        if (code.len(), code) < (keep.len(), &*keep) {
            *keep = code.clone();
        }
    }
    let keep: HashSet<String> = by_file.into_values().collect();
    found.into_iter().filter(|(code, _)| keep.contains(code)).collect()
}

/// "en_US" → "en", "es_ANY" → "es".
fn base_language(code: &str) -> &str {
    code.split(['_', '-']).next().unwrap_or(code)
}

/// The dictionary that knows most of a paragraph's words. A tie between
/// variants of one language (en_US and en_GB) still settles the language;
/// a tie between languages doesn't.
fn best_language<'a>(scores: &[(usize, &'a str)]) -> Option<&'a str> {
    let top = scores.iter().map(|(n, _)| *n).max().filter(|n| *n > 0)?;
    let mut tied = scores.iter().filter(|(n, _)| *n == top).map(|(_, c)| *c);
    let first = tied.next()?;
    tied.all(|c| base_language(c) == base_language(first)).then_some(first)
}

/// Dictionaries declare their encoding with `SET`; most are UTF-8, older
/// ones ISO-8859-1/15, which map byte-for-byte to Unicode closely enough.
fn decode(bytes: &[u8], utf8: bool) -> String {
    if utf8 {
        String::from_utf8_lossy(bytes).into_owned()
    } else {
        bytes.iter().map(|&b| b as char).collect()
    }
}

fn load(dic: &Path) -> Result<spellbook::Dictionary, String> {
    let aff_bytes = fs::read(dic.with_extension("aff")).map_err(|e| e.to_string())?;
    let set = aff_bytes
        .split(|&b| b == b'\n')
        .find_map(|l| l.strip_prefix(b"SET "))
        .map(|v| String::from_utf8_lossy(v).trim().to_uppercase())
        .unwrap_or_else(|| "UTF-8".into());
    let utf8 = set == "UTF-8" || set == "UTF8";
    let aff = decode(&aff_bytes, utf8);
    let dic = decode(&fs::read(dic).map_err(|e| e.to_string())?, utf8);
    spellbook::Dictionary::new(&aff, &dic).map_err(|e| e.to_string())
}

fn personal_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("dictionary.txt"))
}

/// Language codes of the installed dictionaries.
#[tauri::command]
pub async fn spell_dictionaries() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| find_dictionaries().into_keys().collect())
        .await
        .unwrap_or_default()
}

/// Load the given dictionaries (all installed ones when empty) plus the
/// personal word list. Returns the codes that loaded.
#[tauri::command]
pub async fn spell_configure(app: AppHandle, state: State<'_, Spell>, languages: Vec<String>) -> Result<Vec<String>, String> {
    let personal = personal_path(&app)?;
    let (dicts, words) = tauri::async_runtime::spawn_blocking(move || {
        let all = all_dictionaries();
        let found = distinct(all.clone());
        let wanted: Vec<String> = if languages.is_empty() {
            found.keys().cloned().collect()
        } else {
            // A saved name may be another name for a listed file (en_US-large).
            let mut seen = HashSet::new();
            languages
                .iter()
                .filter_map(|code| {
                    let file = real_path(all.get(code)?);
                    found.iter().find(|(_, p)| real_path(p) == file).map(|(c, _)| c.clone())
                })
                .filter(|c| seen.insert(c.clone()))
                .collect()
        };
        let dicts: Vec<(String, spellbook::Dictionary)> = wanted
            .iter()
            .filter_map(|code| {
                let path = found.get(code)?;
                match load(path) {
                    Ok(d) => Some((code.clone(), d)),
                    Err(e) => {
                        eprintln!("dictionary {code}: {e}");
                        None
                    }
                }
            })
            .collect();
        let words: HashSet<String> = fs::read_to_string(personal)
            .map(|s| s.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect())
            .unwrap_or_default();
        (dicts, words)
    })
    .await
    .map_err(|e| e.to_string())?;
    let mut sp = state.0.write().map_err(|e| e.to_string())?;
    sp.dicts = dicts;
    sp.personal = words;
    Ok(sp.dicts.iter().map(|(c, _)| c.clone()).collect())
}

/// The words in `words` that no enabled dictionary knows.
#[tauri::command]
pub async fn spell_check(state: State<'_, Spell>, words: Vec<String>) -> Result<Vec<String>, String> {
    let speller = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let sp = speller.read().map_err(|e| e.to_string())?;
        if sp.dicts.is_empty() {
            return Ok(Vec::new());
        }
        Ok(words.into_iter().filter(|w| !sp.known(w)).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// For each list of words (one per paragraph), the dictionary that knows the
/// most of them, so grammar checking can be told the paragraph's language.
#[tauri::command]
pub async fn spell_detect(state: State<'_, Spell>, paragraphs: Vec<Vec<String>>) -> Result<Vec<Option<String>>, String> {
    let speller = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let sp = speller.read().map_err(|e| e.to_string())?;
        Ok(paragraphs
            .iter()
            .map(|words| {
                let scores: Vec<(usize, &str)> =
                    sp.dicts.iter().map(|(code, d)| (words.iter().filter(|w| d.check(w)).count(), code.as_str())).collect();
                best_language(&scores).map(str::to_owned)
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Suggestions from every enabled dictionary, best first.
#[tauri::command]
pub async fn spell_suggest(state: State<'_, Spell>, word: String) -> Result<Vec<String>, String> {
    let speller = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let sp = speller.read().map_err(|e| e.to_string())?;
        let lists: Vec<Vec<String>> = sp
            .dicts
            .iter()
            .map(|(_, d)| {
                let mut out = Vec::new();
                d.suggest(&word, &mut out);
                out
            })
            .collect();
        // Interleave so each language's best guesses come first.
        let mut merged: Vec<String> = Vec::new();
        for i in 0..lists.iter().map(Vec::len).max().unwrap_or(0) {
            for list in &lists {
                if let Some(s) = list.get(i) {
                    if !merged.contains(s) {
                        merged.push(s.clone());
                    }
                }
            }
        }
        merged.truncate(7);
        Ok(merged)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Add a word to the personal dictionary (kept in the app data folder).
#[tauri::command]
pub async fn spell_add_word(app: AppHandle, state: State<'_, Spell>, word: String) -> Result<(), String> {
    let word = word.trim().to_owned();
    if word.is_empty() || word.contains('\n') {
        return Err("Invalid word".into());
    }
    state.0.write().map_err(|e| e.to_string())?.personal.insert(word.clone());
    let path = personal_path(&app)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut f = fs::OpenOptions::new().create(true).append(true).open(&path).map_err(|e| e.to_string())?;
    writeln!(f, "{word}").map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_file_under_two_names_is_listed_once() {
        let dir = std::env::temp_dir().join(format!("mdw-dicts-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for f in ["en_US-large.dic", "en_GB.dic", "es.dic"] {
            fs::write(dir.join(f), "1\nword\n").unwrap();
        }
        std::os::unix::fs::symlink(dir.join("en_US-large.dic"), dir.join("en_US.dic")).unwrap();
        let found: BTreeMap<String, PathBuf> = ["en_US-large", "en_US", "en_GB", "es"]
            .into_iter()
            .map(|c| (c.to_owned(), dir.join(format!("{c}.dic"))))
            .collect();
        let codes: Vec<String> = distinct(found).into_keys().collect();
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(codes, ["en_GB", "en_US", "es"]);
    }

    #[test]
    fn ties_within_a_language_still_pick_it() {
        assert_eq!(best_language(&[(9, "en_GB"), (9, "en_US"), (2, "es_ANY")]), Some("en_GB"));
        assert_eq!(best_language(&[(3, "en_US"), (8, "es_ANY")]), Some("es_ANY"));
        assert_eq!(best_language(&[(4, "en_US"), (4, "es_ANY")]), None);
        assert_eq!(best_language(&[(0, "en_US"), (0, "es_ANY")]), None);
        assert_eq!(best_language(&[]), None);
    }
}
