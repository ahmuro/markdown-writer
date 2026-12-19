import { isMac } from "./platform";

const THEMES = ["system", "dark", "light"] as const;
/** Colour palette: GNOME's (libadwaita) or macOS's, each with a light and a dark variant. */
const PALETTES = ["adwaita", "macos"] as const;
const PAPERS = ["iso_a4", "na_letter", "na_legal", "iso_a5", "iso_a3"] as const;
const MARGINS = ["normal", "narrow", "wide"] as const;
const ACCENTS = ["system", "blue", "teal", "green", "yellow", "orange", "red", "pink", "purple", "slate"] as const;
const SERVERS = ["local", "public", "premium", "custom"] as const;

export type ThemeChoice = (typeof THEMES)[number];
export type Palette = (typeof PALETTES)[number];
export type Paper = (typeof PAPERS)[number];
export type MarginPreset = (typeof MARGINS)[number];
export type AccentChoice = (typeof ACCENTS)[number];
export type GrammarServer = (typeof SERVERS)[number];

export interface GrammarSettings {
  enabled: boolean;
  server: GrammarServer;
  customUrl: string;
  /** LanguageTool Premium account. */
  username: string;
  apiKey: string;
  /** More style suggestions ("picky" level). */
  picky: boolean;
}

/** Font family names; the bundled ones are listed in appearance.ts. */
export interface FontSettings {
  body: string;
  heading: string;
  mono: string;
}

export interface PdfSettings {
  paper: Paper;
  landscape: boolean;
  margin: MarginPreset;
  pageNumbers: boolean;
}

export interface Settings {
  theme: ThemeChoice;
  palette: Palette;
  accent: AccentChoice;
  fonts: FontSettings;
  fontSize: number;
  readableWidth: boolean;
  spellcheck: boolean;
  /** Dictionaries to check against; empty means every installed one. */
  spellLanguages: string[];
  grammar: GrammarSettings;
  strictLineBreaks: boolean;
  outlineOpen: boolean;
  /** Reopen documents (and drafts of unsaved ones) on the next launch. */
  restoreSession: boolean;
  pdf: PdfSettings;
  recent: string[];
  /** Tags seen in documents, offered as completions. */
  knownTags: string[];
}

const KEY = "mdw.settings.v1";

const DEFAULTS: Settings = {
  theme: "system",
  palette: isMac ? "macos" : "adwaita",
  accent: "blue",
  fonts: { body: "Source Serif 4 Variable", heading: "Inter Variable", mono: "JetBrains Mono Variable" },
  fontSize: 17,
  readableWidth: true,
  spellcheck: true,
  spellLanguages: [],
  grammar: { enabled: false, server: "local", customUrl: "http://localhost:8081", username: "", apiKey: "", picky: false },
  strictLineBreaks: false,
  outlineOpen: false,
  restoreSession: true,
  pdf: { paper: "iso_a4", landscape: false, margin: "normal", pageNumbers: true },
  recent: [],
  knownTags: [],
};

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const fonts = { ...DEFAULTS.fonts, ...parsed.fonts };
      // Before font choices existed there was a serif/sans switch.
      if (!parsed.fonts && parsed.bodyFont === "sans") fonts.body = DEFAULTS.fonts.heading;
      delete parsed.bodyFont;
      // Spelling used to be WebKit's and off by default; it's ours now.
      if (parsed.spellcheck === false && !parsed.grammar) delete parsed.spellcheck;
      return validate({ ...parsed, fonts });
    }
  } catch {
    /* fall back to defaults */
  }
  return structuredClone(DEFAULTS);
}

/** Allowed values of the settings that are a choice from a list. */
const CHOICES: Record<string, readonly unknown[]> = {
  theme: THEMES,
  palette: PALETTES,
  accent: ACCENTS,
  "grammar.server": SERVERS,
  "pdf.paper": PAPERS,
  "pdf.margin": MARGINS,
};

/**
 * Stored settings shaped like DEFAULTS: anything missing, of the wrong type
 * or not one of the allowed choices takes the default, lists keep only
 * their strings, and unknown keys are dropped. A damaged settings entry
 * can't stop the app from starting.
 */
export function validate(stored: unknown): Settings {
  const walk = (value: unknown, defaults: Record<string, unknown>, prefix: string): Record<string, unknown> => {
    const src = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const out: Record<string, unknown> = {};
    for (const [key, d] of Object.entries(defaults)) {
      const v = src[key];
      const path = prefix + key;
      if (Array.isArray(d)) out[key] = Array.isArray(v) ? v.filter((x) => typeof x === "string") : structuredClone(d);
      else if (d && typeof d === "object") out[key] = walk(v, d as Record<string, unknown>, path + ".");
      else if (typeof v !== typeof d || (typeof v === "number" && !Number.isFinite(v))) out[key] = d;
      else if (CHOICES[path] && !CHOICES[path].includes(v)) out[key] = d;
      else out[key] = v;
    }
    return out;
  };
  const s = walk(stored, DEFAULTS as unknown as Record<string, unknown>, "") as unknown as Settings;
  s.fontSize = Math.max(12, Math.min(28, Math.round(s.fontSize)));
  return s;
}

export const settings: Settings = load();
type Listener = (s: Settings, changed: (keyof Settings)[]) => void;
const listeners: Listener[] = [];

export function updateSettings(patch: Partial<Settings>) {
  const changed = (Object.keys(patch) as (keyof Settings)[]).filter(
    (k) => JSON.stringify(settings[k]) !== JSON.stringify(patch[k]),
  );
  if (!changed.length) return;
  Object.assign(settings, patch);
  localStorage.setItem(KEY, JSON.stringify(settings));
  listeners.forEach((fn) => fn(settings, changed));
}

export const DEFAULT_SETTINGS: Readonly<Settings> = DEFAULTS;

export function onSettingsChange(fn: Listener) {
  listeners.push(fn);
}

export function addRecent(path: string) {
  const recent = [path, ...settings.recent.filter((p) => p !== path)].slice(0, 12);
  updateSettings({ recent });
}

export const MARGINS_MM: Record<MarginPreset, [number, number, number, number]> = {
  narrow: [12, 12, 12, 12],
  normal: [20, 20, 20, 20],
  wide: [28, 30, 28, 30],
};
