// Preferences dialog. Changes apply immediately, as in GNOME apps; the menus
// keep only the everyday options (theme, text size, spell check).
import { invoke } from "@tauri-apps/api/core";
import { accentIn, ACCENTS, BUNDLED_FONTS, getSystemAccent, listSystemFonts, type AccentName } from "./appearance";
import { icon } from "./icons";
import { showError, toast } from "./modal";
import { isMac, shortcutLabel } from "./platform";
import { addressKind, dictionaryName, grammarState, GRAMMAR_SERVERS, installedDictionaries, onGrammarState } from "./proofing";
import {
  DEFAULT_SETTINGS,
  settings,
  updateSettings,
  type AccentChoice,
  type FontSettings,
  type GrammarServer,
  type GrammarSettings,
  type Palette,
  type ThemeChoice,
} from "./settings";

const MIN_SIZE = 12;
const MAX_SIZE = 28;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function group(title: string, ...rows: HTMLElement[]): HTMLElement {
  const section = el("section", "pref-group");
  section.append(el("h3", "pref-group-title", title));
  const list = el("div", "pref-list");
  list.append(...rows);
  section.append(list);
  return section;
}

function row(title: string, subtitle: string | null, control: HTMLElement, opts: { activates?: HTMLElement } = {}): HTMLElement {
  const r = el("div", "pref-row");
  const text = el("div", "pref-text");
  const t = el("div", "pref-title", title);
  text.append(t);
  if (subtitle !== null) text.append(el("div", "pref-subtitle", subtitle));
  r.append(text, control);
  const target = opts.activates;
  if (target) {
    r.classList.add("pref-row-activatable");
    r.addEventListener("click", (e) => {
      if (!(e.target as HTMLElement).closest("button, select, input")) target.click();
    });
  }
  return r;
}

function toggle(value: boolean, onChange: (v: boolean) => void): HTMLButtonElement {
  const b = el("button", "switch");
  b.setAttribute("role", "switch");
  const set = (v: boolean) => b.setAttribute("aria-checked", String(v));
  set(value);
  b.addEventListener("click", () => {
    const v = b.getAttribute("aria-checked") !== "true";
    set(v);
    onChange(v);
  });
  return b;
}

function segmented<T extends string>(options: [T, string][], value: T, onChange: (v: T) => void): HTMLElement {
  const wrap = el("div", "segmented");
  wrap.setAttribute("role", "radiogroup");
  const buttons = options.map(([v, label]) => {
    const b = el("button", "segment", label);
    b.setAttribute("role", "radio");
    b.addEventListener("click", () => {
      buttons.forEach((x) => x.setAttribute("aria-checked", String(x === b)));
      onChange(v);
    });
    b.setAttribute("aria-checked", String(v === value));
    return b;
  });
  wrap.append(...buttons);
  return wrap;
}

/** The accent swatches, in the colours of the current palette; call
 *  `repaint` after the palette changes. */
function accentPicker(): { el: HTMLElement; repaint: () => void } {
  const wrap = el("div", "accent-picker");
  wrap.setAttribute("role", "radiogroup");
  let systemName: AccentName | null = null;
  const paint = (b: HTMLElement, choice: AccentChoice) => {
    let label: string;
    if (choice === "system") {
      const names = Object.keys(ACCENTS) as AccentName[];
      const wheel = [...names, names[0]].map((n) => accentIn(n, settings.palette).color);
      b.style.background = `conic-gradient(${wheel.join(", ")})`;
      b.style.setProperty("--swatch", "var(--text-muted)");
      label = `Follow system (${systemName ? accentIn(systemName, settings.palette).label.toLowerCase() : "?"})`;
    } else {
      const a = accentIn(choice, settings.palette);
      b.style.setProperty("--swatch", a.color);
      label = a.label;
    }
    b.title = label;
    b.setAttribute("aria-label", label);
  };
  const add = (choice: AccentChoice) => {
    const b = el("button", "accent-swatch");
    b.dataset.accent = choice;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(settings.accent === choice));
    paint(b, choice);
    b.addEventListener("click", () => {
      wrap.querySelectorAll(".accent-swatch").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
      updateSettings({ accent: choice });
    });
    wrap.append(b);
  };
  for (const key of Object.keys(ACCENTS)) add(key as AccentName);
  // "Follow system" only where the desktop has an accent setting (GNOME 47+, macOS).
  void getSystemAccent().then((name) => {
    if (!name || !(name in ACCENTS)) return;
    systemName = name as AccentName;
    add("system");
    wrap.prepend(wrap.lastElementChild!);
  });
  const repaint = () =>
    wrap.querySelectorAll<HTMLElement>(".accent-swatch").forEach((b) => paint(b, b.dataset.accent as AccentChoice));
  return { el: wrap, repaint };
}

function sizeStepper(): HTMLElement {
  const wrap = el("div", "stepper");
  const minus = el("button", "stepper-btn");
  minus.title = `Smaller (${shortcutLabel("Ctrl+-")})`;
  minus.append(icon("minus"));
  const value = el("span", "stepper-value");
  const plus = el("button", "stepper-btn");
  plus.title = `Larger (${shortcutLabel("Ctrl+=")})`;
  plus.append(icon("plus"));
  const render = () => {
    value.textContent = `${settings.fontSize} px`;
    minus.disabled = settings.fontSize <= MIN_SIZE;
    plus.disabled = settings.fontSize >= MAX_SIZE;
  };
  const step = (d: number) => {
    updateSettings({ fontSize: Math.max(MIN_SIZE, Math.min(MAX_SIZE, settings.fontSize + d)) });
    render();
  };
  minus.addEventListener("click", () => step(-1));
  plus.addEventListener("click", () => step(1));
  render();
  wrap.append(minus, value, plus);
  return wrap;
}

/** A font picker: the bundled fonts first, then everything installed. */
function fontSelect(slot: keyof FontSettings): HTMLSelectElement {
  const s = el("select", "pref-select");
  s.setAttribute("aria-label", slot === "body" ? "Body text font" : slot === "heading" ? "Heading font" : "Monospace font");
  const fill = (system: { name: string; mono: boolean }[]) => {
    const current = settings.fonts[slot];
    s.replaceChildren();
    const bundled = el("optgroup");
    bundled.label = "Included";
    for (const f of BUNDLED_FONTS) {
      if ((slot === "mono") !== (f.kind === "mono")) continue;
      bundled.append(new Option(f.label, f.name));
    }
    s.append(bundled);
    const names = system.filter((f) => (slot === "mono" ? f.mono : true)).map((f) => f.name);
    const known = new Set([...BUNDLED_FONTS.map((f) => f.name), ...names]);
    if (!known.has(current)) {
      bundled.append(new Option(`${current} (not found)`, current));
    }
    if (names.length) {
      const sys = el("optgroup");
      sys.label = slot === "mono" ? "Installed monospace fonts" : "Installed fonts";
      for (const n of names) sys.append(new Option(n, n));
      s.append(sys);
    }
    s.value = current;
  };
  fill([]);
  void listSystemFonts().then(fill);
  s.addEventListener("change", () => updateSettings({ fonts: { ...settings.fonts, [slot]: s.value } }));
  return s;
}

function fontPreview(): HTMLElement {
  const box = el("div", "font-preview");
  const h = el("div", "font-preview-heading", "The quick brown fox");
  const p = el("p", "font-preview-body");
  p.append("Jumps over the lazy dog, then writes ");
  p.append(el("code", "font-preview-code", "fox.jump()"));
  p.append(" in a notebook.");
  box.append(h, p);
  return box;
}

function textInput(value: string, opts: { placeholder?: string; secret?: boolean; label: string }, onChange: (v: string) => void) {
  const input = el("input", "pref-input");
  input.type = opts.secret ? "password" : "text";
  input.value = value;
  input.placeholder = opts.placeholder ?? "";
  input.spellcheck = false;
  input.setAttribute("aria-label", opts.label);
  input.addEventListener("change", () => onChange(input.value.trim()));
  return input;
}

const setGrammar = (patch: Partial<GrammarSettings>) => updateSettings({ grammar: { ...settings.grammar, ...patch } });

const INSTALL_HINT =
  "No spelling dictionaries are installed. Install hunspell-en_us and hunspell-es_any (Arch, CachyOS) " +
  "or hunspell-en and hunspell-es (Fedora), then reopen Preferences.";

/** Spelling languages as toggle chips; none selected means all of them. */
function languageChips(codes: string[]): HTMLElement {
  const wrap = el("div", "lang-chips");
  const isOn = (c: string) => !settings.spellLanguages.length || settings.spellLanguages.includes(c);
  for (const code of codes) {
    const chip = el("button", "lang-chip", dictionaryName(code));
    chip.title = code;
    chip.setAttribute("aria-pressed", String(isOn(code)));
    chip.addEventListener("click", () => {
      const on = new Set(codes.filter(isOn));
      if (on.has(code)) on.delete(code);
      else on.add(code);
      if (!on.size) return; // keep at least one
      chip.setAttribute("aria-pressed", String(on.has(code)));
      updateSettings({ spellLanguages: on.size === codes.length ? [] : codes.filter((c) => on.has(c)) });
    });
    wrap.append(chip);
  }
  return wrap;
}

function spellingGroup(cleanup: (() => void)[]): HTMLElement {
  const spell = toggle(settings.spellcheck, (v) => updateSettings({ spellcheck: v }));
  const langRow = row("Languages", "Loading…", el("span"));
  const spellRow = row("Check spelling", "Offline, with the system's dictionaries. Right-click an underlined word for suggestions.", spell, {
    activates: spell,
  });
  // macOS has no Hunspell dictionaries of its own, so there the spelling rows
  // only appear once some are installed (in ~/Library/Spelling).
  const title = (text: string) => (section.querySelector(".pref-group-title")!.textContent = text);
  if (isMac) spellRow.hidden = langRow.hidden = true;
  void installedDictionaries(true).then((codes) => {
    const sub = langRow.querySelector(".pref-subtitle")!;
    if (isMac) {
      if (!codes.length) return;
      spellRow.hidden = langRow.hidden = false;
      title("Spelling & grammar");
    }
    if (!codes.length) {
      sub.textContent = INSTALL_HINT;
      langRow.classList.add("pref-row-warning");
      return;
    }
    sub.textContent = "A word is correct if any of these knows it, so languages can be mixed freely";
    langRow.lastElementChild!.replaceWith(languageChips(codes));
  });

  const grammar = toggle(settings.grammar.enabled, (v) => {
    setGrammar({ enabled: v });
    sync();
  });
  const server = el("select", "pref-select");
  server.setAttribute("aria-label", "LanguageTool server");
  for (const [k, label] of Object.entries(GRAMMAR_SERVERS)) server.append(new Option(label, k));
  server.value = settings.grammar.server;
  server.addEventListener("change", () => {
    setGrammar({ server: server.value as GrammarServer });
    sync();
  });
  const serverRow = row("Server", "", server);
  const user = row("Username", "Your LanguageTool account e-mail", textInput(settings.grammar.username, { label: "Username" }, (v) => setGrammar({ username: v })));
  const key = row("API key", "From languagetool.org → Account → API access", textInput(settings.grammar.apiKey, { secret: true, label: "API key" }, (v) => setGrammar({ apiKey: v })));
  const url = row("Server address", "e.g. http://localhost:8081", textInput(settings.grammar.customUrl, { placeholder: "http://localhost:8081", label: "Server address" }, (v) => {
    setGrammar({ customUrl: v });
    sync();
  }));
  const picky = toggle(settings.grammar.picky, (v) => setGrammar({ picky: v }));
  const pickyRow = row("Style suggestions", "Also flag wordiness, repetition and other style issues", picky, { activates: picky });

  const SERVER_NOTES: Record<GrammarServer, string> = {
    local: "Runs LanguageTool on this computer, started when needed. Private and unlimited; needs the languagetool package.",
    public: "Free, with limits (20 checks a minute). Your text is sent to languagetool.org.",
    premium: "Your text is sent to LanguageTool with your account.",
    custom: "Any LanguageTool server, such as one you host yourself. Your text is sent to it.",
  };
  const ADDRESS_NOTES: Record<ReturnType<typeof addressKind>, string> = {
    invalid: "Enter an address that starts with http:// or https://",
    local: "On this computer, so your text stays here",
    encrypted: "Your text is sent to this server over an encrypted connection",
    unencrypted: "Your text is sent to this server without encryption. Use https:// if the server offers it.",
  };
  const sync = () => {
    const g = settings.grammar;
    for (const r of [serverRow, pickyRow]) r.hidden = !g.enabled;
    user.hidden = key.hidden = !g.enabled || g.server !== "premium";
    url.hidden = !g.enabled || g.server !== "custom";
    const address = addressKind(g.customUrl);
    url.querySelector(".pref-subtitle")!.textContent = ADDRESS_NOTES[address];
    url.classList.toggle("pref-row-warning", address === "invalid" || address === "unencrypted");
    const { state, message } = grammarState();
    const sub = serverRow.querySelector(".pref-subtitle")!;
    sub.textContent =
      state === "starting" ? "Starting LanguageTool…" : state === "error" ? message : state === "ready" ? "Connected. " + SERVER_NOTES[g.server] : SERVER_NOTES[g.server];
    serverRow.classList.toggle("pref-row-warning", state === "error");
  };
  cleanup.push(onGrammarState(sync));
  sync();

  const section = group(
    isMac ? "Grammar" : "Spelling & grammar",
    spellRow,
    langRow,
    row("Check grammar", "With LanguageTool: grammar, punctuation and style, in the language of each paragraph", grammar, { activates: grammar }),
    serverRow,
    user,
    key,
    url,
    pickyRow,
  );
  return section;
}

interface DesktopInfo {
  appimage: string | null;
  entry: string | null;
  entryCurrent: boolean;
  /** The entry was made by an AppImage manager (Gear Lever and the like). */
  entryForeign: boolean;
  defaultApp: string | null;
}

/** Applications menu entry (AppImage) and default app for .md files. */
function systemGroup(): HTMLElement {
  const section = group("System");
  const list = section.querySelector(".pref-list")!;
  const render = async () => {
    const info = await invoke<DesktopInfo>("desktop_info").catch(() => null);
    list.replaceChildren();
    if (!info) return;
    if (info.appimage && info.entry && info.entryForeign) {
      // Adding our own entry next to it would list the app twice.
      const sub = info.entryCurrent
        ? "Markdown Writer is in your applications. Another app added it, such as an AppImage manager, so it's managed there."
        : "Another app added Markdown Writer to your applications, for a different copy of the AppImage. Update it in that app.";
      list.append(row("In your applications", sub, el("span")));
    } else if (info.appimage) {
      const b = el("button", "btn", info.entry && info.entryCurrent ? "Update" : "Add");
      b.addEventListener("click", async () => {
        try {
          await invoke("desktop_install");
          toast("Added to your applications");
          void render();
        } catch (err) {
          showError(err);
        }
      });
      const sub = info.entry && info.entryCurrent
        ? "Markdown Writer is in your applications, with its icon in the dock and overview."
        : info.entry
          ? "The applications entry points to another copy of the AppImage. Update it to use this one."
          : "Show Markdown Writer in the app grid and dock with its icon, and offer it for Markdown files.";
      list.append(row("Add to applications", sub, b));
    }
    const ours = info.entry && info.defaultApp === info.entry;
    const make = el("button", "btn", ours ? "Default" : "Make default");
    make.disabled = !!ours || !info.entry;
    make.addEventListener("click", async () => {
      try {
        await invoke("desktop_set_default");
        toast("Markdown files now open in Markdown Writer");
        void render();
      } catch (err) {
        showError(err);
      }
    });
    const current = info.defaultApp ? info.defaultApp.replace(/\.desktop$/, "") : "nothing";
    const sub = ours
      ? "Markdown files open in Markdown Writer."
      : !info.entry
        ? "Add Markdown Writer to your applications first."
        : `Markdown files currently open with ${current}.`;
    list.append(row("Default app for Markdown files", sub, make));
  };
  void render();
  return section;
}

let openDialog: HTMLElement | null = null;

export function openPreferences() {
  if (openDialog) return;
  const prevFocus = document.activeElement as HTMLElement | null;
  const bg = el("div", "modal-backdrop prefs-backdrop");
  const dlg = el("div", "prefs");
  dlg.setAttribute("role", "dialog");
  dlg.setAttribute("aria-modal", "true");
  dlg.setAttribute("aria-label", "Preferences");

  const header = el("header", "prefs-header");
  header.append(el("h2", "prefs-title", "Preferences"));
  const close = el("button", "icon-btn prefs-close");
  close.title = "Close (Esc)";
  close.append(icon("x"));
  header.append(close);

  const body = el("div", "prefs-body");
  const fonts = { body: fontSelect("body"), heading: fontSelect("heading"), mono: fontSelect("mono") };
  const resetFonts = el("button", "btn btn-flat", "Reset fonts");
  resetFonts.addEventListener("click", () => {
    updateSettings({ fonts: { ...DEFAULT_SETTINGS.fonts } });
    for (const k of Object.keys(fonts) as (keyof FontSettings)[]) fonts[k].value = settings.fonts[k];
  });
  const fontsTitle = el("div", "pref-group-head");
  fontsTitle.append(el("h3", "pref-group-title", "Fonts"), resetFonts);

  const readable = toggle(settings.readableWidth, (v) => updateSettings({ readableWidth: v }));
  const cleanup: (() => void)[] = [];
  const strict = toggle(settings.strictLineBreaks, (v) => updateSettings({ strictLineBreaks: v }));
  const restore = toggle(settings.restoreSession, (v) => updateSettings({ restoreSession: v }));

  const fontGroup = group(
    "Fonts",
    row("Body text", null, fonts.body),
    row("Headings", null, fonts.heading),
    row("Monospace", "Code, and math source while editing", fonts.mono),
    fontPreview(),
  );
  fontGroup.querySelector(".pref-group-title")!.replaceWith(fontsTitle);

  const accents = accentPicker();
  body.append(
    group(
      "Appearance",
      row(
        "Theme",
        null,
        segmented<Palette>([["adwaita", "Adwaita"], ["macos", "macOS"]], settings.palette, (v) => {
          updateSettings({ palette: v });
          accents.repaint();
        }),
      ),
      row(
        "Style",
        null,
        segmented<ThemeChoice>([["system", "Follow system"], ["light", "Light"], ["dark", "Dark"]], settings.theme, (v) =>
          updateSettings({ theme: v }),
        ),
      ),
      row("Accent colour", null, accents.el),
      row("Text size", null, sizeStepper()),
      row("Readable line length", "Keep lines to a comfortable width in wide windows", readable, { activates: readable }),
    ),
    fontGroup,
    spellingGroup(cleanup),
    group(
      "Editor",
      row("Strict line breaks", "A single line break in the source doesn't start a new line", strict, { activates: strict }),
    ),
    group(
      "Documents",
      row("Reopen documents on launch", "Unsaved and untitled documents are kept as drafts and come back too", restore, {
        activates: restore,
      }),
    ),
    // Applications entry and default app: Linux only (on macOS the app
    // bundle registers itself for Markdown files).
    ...(isMac ? [] : [systemGroup()]),
  );

  dlg.append(header, body);
  bg.append(dlg);
  document.body.append(bg);
  openDialog = bg;

  const done = () => {
    cleanup.forEach((fn) => fn());
    document.removeEventListener("keydown", onKey, true);
    bg.remove();
    openDialog = null;
    prevFocus?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      done();
    }
  };
  document.addEventListener("keydown", onKey, true);
  bg.addEventListener("mousedown", (e) => {
    if (e.target === bg) done();
  });
  close.addEventListener("click", done);
  dlg.tabIndex = -1;
  dlg.focus();
}

