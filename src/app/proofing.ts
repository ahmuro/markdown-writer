// Spelling and grammar: connects the editor's proofing to the Rust
// dictionaries and to LanguageTool, following the preferences.
import { invoke } from "@tauri-apps/api/core";
import { refreshProofing, resetProofing, setProofingBackend, type AnnotationPiece, type ProofingBackend, type RawMatch } from "../editor/proofing";
import { toast } from "./modal";
import { onSettingsChange, settings, type GrammarServer } from "./settings";
import { docs } from "./workspace";

export const GRAMMAR_SERVERS: Record<GrammarServer, string> = {
  local: "On this computer",
  public: "LanguageTool public API",
  premium: "LanguageTool Premium",
  custom: "Other server",
};

function serverUrl(): string {
  const g = settings.grammar;
  if (g.server === "local") return "http://127.0.0.1:8081";
  if (g.server === "public") return "https://api.languagetool.org";
  if (g.server === "premium") return "https://api.languagetoolplus.com";
  if (addressKind(g.customUrl) === "invalid") throw new Error("The LanguageTool server address must start with http:// or https://.");
  return g.customUrl.trim().replace(/\/+$/, "").replace(/\/v2(\/check)?$/, "");
}

/** Whether a server address can be used, and how text would travel to it. */
export function addressKind(address: string): "invalid" | "local" | "encrypted" | "unencrypted" {
  try {
    const { protocol, hostname } = new URL(address.trim());
    if (protocol !== "http:" && protocol !== "https:") return "invalid";
    if (/^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname)) return "local";
    return protocol === "https:" ? "encrypted" : "unencrypted";
  } catch {
    return "invalid";
  }
}

// ── Dictionaries ────────────────────────────────────────────────────────

let loaded: string[] = [];
let installed: Promise<string[]> | null = null;

/** Language codes of the installed Hunspell dictionaries. */
export function installedDictionaries(refresh = false): Promise<string[]> {
  if (refresh) installed = null;
  installed ??= invoke<string[]>("spell_dictionaries").catch(() => []);
  return installed;
}

export function loadedDictionaries(): string[] {
  return loaded;
}

/** "en_US" → "English (United States)". */
export function dictionaryName(code: string): string {
  const [lang, region, ...variant] = code.split(/[_-]/);
  try {
    const names = new Intl.DisplayNames(["en"], { type: "language" });
    const tag = region && region.toUpperCase() !== "ANY" ? `${lang}-${region.toUpperCase()}` : lang;
    const name = names.of(tag) ?? code;
    // Separate word lists for one language: "en_US-large".
    return variant.length ? `${name} (${variant.join(" ")})` : name;
  } catch {
    return code;
  }
}

/** Hunspell code → LanguageTool code ("es_ANY" → "es", "en_US" → "en-US"). */
function ltLanguage(code: string): string {
  const [lang, region] = code.split(/[_-]/);
  const l = lang.toLowerCase();
  // LanguageTool only knows regional variants for some languages.
  if (region && region.toUpperCase() !== "ANY" && ["en", "de", "pt", "ca", "nl"].includes(l)) return `${l}-${region.toUpperCase()}`;
  return l;
}

function preferredVariants(): string {
  return [...new Set(loaded.map(ltLanguage).filter((c) => c.includes("-")))].join(",");
}

// ── LanguageTool status ─────────────────────────────────────────────────

export type GrammarState = "off" | "starting" | "ready" | "error";
let state: GrammarState = "off";
let stateMessage = "";
const listeners = new Set<() => void>();

export function grammarState(): { state: GrammarState; message: string } {
  return { state, message: stateMessage };
}

export function onGrammarState(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setState(s: GrammarState, message = "") {
  if (s === state && message === stateMessage) return;
  state = s;
  stateMessage = message;
  listeners.forEach((fn) => fn());
}

let starting: Promise<void> | null = null;
/** After a failure, don't retry (and re-report) on every keystroke. */
let retryAfter = 0;
let lastReported = "";

async function ensureServer() {
  if (settings.grammar.server !== "local" || state === "ready") return;
  starting ??= (async () => {
    setState("starting", "Starting LanguageTool…");
    try {
      await invoke<string>("lt_local_start");
      setState("ready");
    } finally {
      starting = null;
    }
  })();
  await starting;
}

let lastRequest = 0;
async function rateLimit() {
  // The public API allows 20 requests a minute.
  if (settings.grammar.server !== "public") return;
  // Take the next free slot before waiting, so requests made together are
  // spaced out instead of all leaving when the first wait ends.
  const at = Math.max(Date.now(), lastRequest + 3200);
  lastRequest = at;
  const wait = at - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

class Quiet extends Error {}

const backend: ProofingBackend = {
  get spelling() {
    return settings.spellcheck && loaded.length > 0;
  },
  get grammar() {
    return settings.grammar.enabled;
  },
  get maxChars() {
    const s = settings.grammar.server;
    return s === "public" ? 15000 : s === "premium" ? 50000 : 100000;
  },
  checkWords: (words) => invoke<string[]>("spell_check", { words }),
  async detectLanguages(paragraphs) {
    if (loaded.length < 2) return paragraphs.map(() => (loaded.length === 1 ? ltLanguage(loaded[0]) : "auto"));
    const found = await invoke<(string | null)[]>("spell_detect", { paragraphs });
    return found.map((c) => (c ? ltLanguage(c) : "auto"));
  },
  async checkGrammar(annotation: AnnotationPiece[], language: string): Promise<RawMatch[]> {
    if (Date.now() < retryAfter) throw new Quiet();
    await ensureServer();
    await rateLimit();
    const g = settings.grammar;
    const json = await invoke<string>("lt_check", {
      req: {
        server: serverUrl(),
        data: JSON.stringify({ annotation }),
        language,
        preferredVariants: preferredVariants(),
        username: g.server === "premium" ? g.username : null,
        apiKey: g.server === "premium" ? g.apiKey : null,
        picky: g.picky,
      },
    });
    setState("ready");
    lastReported = "";
    return (JSON.parse(json).matches ?? []) as RawMatch[];
  },
  onError(err) {
    if (err instanceof Quiet) return;
    const msg = String(err instanceof Error ? err.message : err);
    retryAfter = Date.now() + 30_000;
    setState("error", msg);
    if (msg !== lastReported) {
      lastReported = msg;
      toast(msg, { kind: "error", timeout: 8000 });
    }
  },
};

/** Apply the current preferences: load dictionaries, reset caches, redraw. */
export async function configureProofing() {
  const wanted = settings.spellcheck || settings.grammar.enabled;
  try {
    loaded = wanted ? await invoke<string[]>("spell_configure", { languages: settings.spellLanguages }) : [];
  } catch (err) {
    loaded = [];
    toast(`Couldn't load spelling dictionaries: ${err}`, { kind: "error" });
  }
  resetProofing({ spelling: true, grammar: true });
  retryAfter = 0;
  lastReported = "";
  if (!settings.grammar.enabled) setState("off");
  else if (settings.grammar.server === "local") void ensureServer().catch((e) => backend.onError(e));
  else setState("off");
  docs.forEach((d) => refreshProofing(d.view));
}

/** Redraw every editor (after ignoring a word, adding one to the dictionary…). */
export function refreshAllProofing() {
  docs.forEach((d) => refreshProofing(d.view));
}

export function initProofing() {
  setProofingBackend(backend);
  void configureProofing();
  onSettingsChange((_s, changed) => {
    if (changed.includes("grammar") && state !== "starting") setState("off");
    if (changed.some((k) => k === "spellcheck" || k === "spellLanguages" || k === "grammar")) void configureProofing();
  });
}
