//! Desktop integration: the window-button layout, installed fonts and the
//! accent colour (GNOME's, or macOS's mapped to GNOME's names). Each returns
//! nothing on platforms without them.

use serde::Serialize;

/// GTK's window-button layout, e.g. "appmenu:minimize,maximize,close".
/// Synchronous on purpose: Tauri runs it on the main (GTK) thread.
#[tauri::command]
pub fn decoration_layout() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::GtkSettingsExt;
        gtk::Settings::default()
            .and_then(|s| s.gtk_decoration_layout())
            .map(|s| s.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    None
}

#[derive(Serialize)]
pub struct FontFamily {
    pub name: String,
    pub mono: bool,
}

/// Font families installed on the system, sorted by name: from fontconfig
/// on Linux, from AppKit's font manager on macOS.
#[tauri::command]
pub async fn list_fonts() -> Vec<FontFamily> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        #[cfg(target_os = "linux")]
        let out = std::process::Command::new("fc-list")
            .args(["--format", "%{family[0]}\t%{spacing}\n"])
            .output();
        #[cfg(target_os = "macos")]
        let out = std::process::Command::new("/usr/bin/osascript")
            .args(["-l", "JavaScript", "-e", MAC_FONTS])
            .output();
        let Ok(out) = out else { return Vec::new() };
        font_families(&String::from_utf8_lossy(&out.stdout))
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    Vec::new()
}

/// JavaScript for Automation: every family, with fontconfig's spacing values
/// (100 when a member is fixed-pitch, NSFixedPitchFontMask) so one parser
/// reads both.
#[cfg(target_os = "macos")]
const MAC_FONTS: &str = r#"ObjC.import("AppKit");
const fm = $.NSFontManager.sharedFontManager;
const lines = [];
for (const name of ObjC.deepUnwrap(fm.availableFontFamilies) || []) {
  const members = ObjC.deepUnwrap(fm.availableMembersOfFontFamily(name)) || [];
  const mono = members.some((m) => (m[3] & 0x400) !== 0);
  lines.push(name + "\t" + (mono ? "100" : "0"));
}
lines.join("\n");"#;

/// "family<TAB>spacing" lines into families, one per name (any monospace
/// member makes the family monospace); hidden ".Name" families are skipped.
#[cfg_attr(not(any(target_os = "linux", target_os = "macos")), allow(dead_code))]
fn font_families(listing: &str) -> Vec<FontFamily> {
    use std::collections::BTreeMap;
    let mut families: BTreeMap<String, (String, bool)> = BTreeMap::new();
    for line in listing.lines() {
        let (name, spacing) = line.split_once('\t').unwrap_or((line, ""));
        let name = name.trim();
        if name.is_empty() || name.starts_with('.') {
            continue;
        }
        // fontconfig: 90 = dual width, 100 = monospace, 110 = charcell
        let mono = matches!(spacing.trim(), "90" | "100" | "110");
        let entry = families.entry(name.to_lowercase()).or_insert_with(|| (name.to_owned(), false));
        entry.1 |= mono;
    }
    families.into_values().map(|(name, mono)| FontFamily { name, mono }).collect()
}

/// GNOME's accent colour name (GNOME 47+), e.g. "blue" or "teal". On macOS,
/// the nearest of those names to the system accent.
#[tauri::command]
pub async fn system_accent() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        // No value means "Multicolor", which shows as blue.
        let out = std::process::Command::new("/usr/bin/defaults")
            .args(["read", "-g", "AppleAccentColor"])
            .output()
            .ok()?;
        let value = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        return Some(macos_accent(out.status.success().then_some(value.as_str())).to_owned());
    }
    #[cfg(target_os = "linux")]
    {
        let out = std::process::Command::new("gsettings")
            .args(["get", "org.gnome.desktop.interface", "accent-color"])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let name = String::from_utf8_lossy(&out.stdout).trim().trim_matches('\'').to_owned();
        (!name.is_empty()).then_some(name)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    None
}

/// macOS's AppleAccentColor setting as one of GNOME's accent names.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn macos_accent(value: Option<&str>) -> &'static str {
    match value {
        Some("-1") => "slate", // Graphite
        Some("0") => "red",
        Some("1") => "orange",
        Some("2") => "yellow",
        Some("3") => "green",
        Some("5") => "purple",
        Some("6") => "pink",
        _ => "blue",
    }
}

#[cfg(test)]
mod tests {
    use super::{font_families, macos_accent};

    #[test]
    fn font_listing_is_merged_by_family() {
        let fams = font_families("Inter\t0\nJetBrains Mono\t100\ninter\t\n.Hidden UI\t0\nMenlo\t0\nMenlo\t100\n\n");
        let got: Vec<(&str, bool)> = fams.iter().map(|f| (f.name.as_str(), f.mono)).collect();
        assert_eq!(got, [("Inter", false), ("JetBrains Mono", true), ("Menlo", true)]);
    }

    #[test]
    fn macos_accents_map_to_gnome_names() {
        assert_eq!(macos_accent(None), "blue");
        assert_eq!(macos_accent(Some("4")), "blue");
        assert_eq!(macos_accent(Some("-1")), "slate");
        assert_eq!(macos_accent(Some("6")), "pink");
    }
}
