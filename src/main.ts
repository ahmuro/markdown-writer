import type { Text as DocText } from "@codemirror/state";
import "@fontsource-variable/inter";
import "@fontsource-variable/source-serif-4";
import "@fontsource-variable/source-serif-4/wght-italic.css";
import "@fontsource-variable/jetbrains-mono";
import "katex/dist/katex.min.css";
import "./styles/app.css";
import "./styles/editor.css";
import "./styles/rendered.css";

import { openSearchPanel } from "@codemirror/search";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { LogicalSize, getCurrentWindow, type Theme } from "@tauri-apps/api/window";
import * as commands from "./editor/commands";
import { tableOps } from "./editor/tables";
import { formatSubmenu, insertSubmenu, paragraphSubmenu, pastePlain, showEditorMenu, showReadingMenu } from "./app/editor-menu";
import { applyAccent, applyFonts } from "./app/appearance";
import { setIcon } from "./app/icons";
import { handlePaste, insertImageBlobs, insertImageFiles } from "./app/images";
import { closeMenus, isMenuOpen, showMenu, type MenuEntry } from "./app/menu";
import { showError } from "./app/modal";
import { initOutline, toggleOutline } from "./app/outline";
import { IMAGE_EXT, basename } from "./app/path";
import { exportPdf, exportPdfTo } from "./app/pdf";
import { hasMod, isMac, shortcutLabel } from "./app/platform";
import { openPreferences } from "./app/preferences";
import { initProofing } from "./app/proofing";
import { clearSession, flushSession, initSession, restoreSession, setSessionEnabled } from "./app/session";
import { initTags } from "./app/tags";
import { checkAll as checkFiles, initWatch } from "./app/watch";
import { frontmatterEnd } from "./editor/syntax";
import { onSettingsChange, settings, updateSettings, validate as validateSettings, type ThemeChoice } from "./app/settings";
import {
  active,
  activate,
  closeDoc,
  createDoc,
  cycleTab,
  docs,
  nextMode,
  on,
  openPaths,
  opensWithDefaultApp,
  openWithDialog,
  saveAsDialog,
  saveDoc,
  saveDocAs,
  selectReading,
  setHooks,
  setRenderOptions,
  setMode,
  settleAll,
  tabListMenu,
  type DocMode,
} from "./app/workspace";

const appWindow = getCurrentWindow();
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ── Theme & typography ──────────────────────────────────────────────────

let systemTheme: Theme = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";

function effectiveTheme(): "dark" | "light" {
  return settings.theme === "system" ? (systemTheme ?? "dark") : settings.theme;
}

function applyAppearance() {
  const root = document.documentElement;
  const theme = effectiveTheme();
  root.dataset.theme = theme;
  root.dataset.palette = settings.palette;
  applyFonts(root, settings.fonts);
  void applyAccent(root, settings.accent, settings.palette);
  root.style.setProperty("--font-size", `${settings.fontSize}px`);
  root.style.setProperty("--line-width", settings.readableWidth ? "700px" : "100%");
  setRenderOptions(theme === "dark" ? "dark" : "default", !settings.strictLineBreaks);
  docs.forEach((d) => d.view.requestMeasure());
}

onSettingsChange((s, changed) => {
  applyAppearance();
  if (changed.includes("fonts")) docs.forEach((d) => d.editor.view.requestMeasure());
  if (changed.includes("restoreSession")) void setSessionEnabled(s.restoreSession).catch(showError);
  updateModeButtons();
});

function setFontSize(size: number) {
  updateSettings({ fontSize: Math.max(12, Math.min(28, Math.round(size))) });
}

// ── Menus ───────────────────────────────────────────────────────────────

function appearanceMenu(): MenuEntry[] {
  const themeItem = (value: ThemeChoice, label: string, ic: "monitor" | "moon" | "sun") => ({
    label,
    icon: ic,
    checked: settings.theme === value,
    action: () => updateSettings({ theme: value }),
  });
  return [
    { header: "Theme" },
    themeItem("system", "Follow system", "monitor"),
    themeItem("dark", "Dark", "moon"),
    themeItem("light", "Light", "sun"),
    "separator",
    { header: `Text size · ${settings.fontSize} px` },
    { label: "Larger text", icon: "plus", shortcut: "Ctrl+=", action: () => setFontSize(settings.fontSize + 1) },
    { label: "Smaller text", icon: "minus", shortcut: "Ctrl+-", action: () => setFontSize(settings.fontSize - 1) },
    { label: "Reset size", disabled: settings.fontSize === 17, action: () => setFontSize(17) },
  ];
}

function recentMenu(): MenuEntry[] {
  if (!settings.recent.length) return [{ label: "No recent files", disabled: true }];
  return [
    ...settings.recent.map((p) => ({ label: basename(p), detail: shortenPath(p), action: () => void openPaths([p]) })),
    "separator",
    { label: "Clear recent files", action: () => updateSettings({ recent: [] }) },
  ];
}

/** A file's folder for menus: home as ~ (iCloud Drive by name), long ones cut from the left. */
function shortenPath(p: string) {
  const dir = p.slice(0, p.lastIndexOf("/"));
  const short = dir
    .replace(/^\/Users\/[^/]+\/Library\/Mobile Documents\/com~apple~CloudDocs(?=\/|$)/, "iCloud Drive")
    .replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, "~");
  return short.length > 38 ? "…" + short.slice(-37) : short;
}

function appMenu(): MenuEntry[] {
  const doc = active;
  return [
    { label: "New document", icon: "file-plus", shortcut: "Ctrl+N", action: () => createDoc() },
    { label: "Open…", icon: "folder-open", shortcut: "Ctrl+O", action: () => void openWithDialog() },
    { label: "Open recent", icon: "history", submenu: recentMenu() },
    "separator",
    { label: "Save", icon: "save", shortcut: "Ctrl+S", disabled: !doc, action: () => void saveDoc() },
    { label: "Save as…", shortcut: "Ctrl+Shift+S", disabled: !doc, action: () => void saveDocAs() },
    { label: "Export to PDF…", icon: "file-down", shortcut: "Ctrl+P", disabled: !doc, action: () => doc && void exportPdf(doc) },
    "separator",
    { label: "Appearance", icon: "palette", submenu: appearanceMenu() },
    { label: "Preferences…", icon: "settings", shortcut: "Ctrl+,", action: () => openPreferences() },
    "separator",
    { label: "Close tab", icon: "x", shortcut: "Ctrl+W", action: () => void closeDoc() },
    { label: "Quit", shortcut: "Ctrl+Q", action: () => void quit() },
  ];
}

function moreMenu(): MenuEntry[] {
  const doc = active;
  if (!doc) return [];
  const reading = doc.mode === "read";
  return [
    ...viewMenu(doc.mode),
    "separator",
    { label: "Find", icon: "search", shortcut: "Ctrl+F", disabled: reading, action: () => openSearch() },
    {
      label: "Spell check",
      icon: "spell-check",
      toggle: true,
      checked: settings.spellcheck,
      action: () => updateSettings({ spellcheck: !settings.spellcheck }),
    },
    "separator",
    { label: "Format", icon: "type", disabled: reading, submenu: formatSubmenu(doc.view) },
    { label: "Paragraph", icon: "pilcrow", disabled: reading, submenu: paragraphSubmenu(doc.view) },
    { label: "Insert", icon: "plus", disabled: reading, submenu: insertSubmenu(doc.view, doc) },
    "separator",
    { label: "Export to PDF…", icon: "file-down", shortcut: "Ctrl+P", action: () => void exportPdf(doc) },
    {
      label: "Outline",
      icon: "panel-right",
      shortcut: "Ctrl+Shift+O",
      toggle: true,
      checked: !$("outline").hidden,
      action: () => toggleOutline(),
    },
  ];
}

function openSearch() {
  const doc = active;
  if (!doc || doc.mode === "read") return;
  openSearchPanel(doc.view);
}

const MODES: { mode: DocMode; label: string; icon: "pencil" | "book" | "code-xml"; shortcut: string }[] = [
  { mode: "edit", label: "Editing", icon: "pencil", shortcut: "" },
  { mode: "read", label: "Reading", icon: "book", shortcut: "" },
  { mode: "source", label: "Source", icon: "code-xml", shortcut: "Ctrl+/" },
];

function viewMenu(current: DocMode): MenuEntry[] {
  const next = nextMode(current);
  return [
    { header: "View" },
    ...MODES.map((m) => ({
      label: m.label,
      icon: m.icon,
      shortcut: m.mode === next ? "Ctrl+E" : m.shortcut,
      checked: m.mode === current,
      action: () => active && void setMode(active, m.mode),
    })),
  ];
}

// ── Modes & status bar ──────────────────────────────────────────────────

/** Ctrl+E: editing → reading → source → editing. */
async function cycleMode() {
  const doc = active;
  if (!doc) return;
  await setMode(doc, nextMode(doc.mode));
}

async function toggleSource() {
  const doc = active;
  if (!doc) return;
  await setMode(doc, doc.mode === "source" ? "edit" : "source");
}

function updateModeButtons() {
  const mode = active?.mode ?? "edit";
  const info = MODES.find((m) => m.mode === mode)!;
  const nextInfo = MODES.find((m) => m.mode === nextMode(mode))!;
  const modeBtn = $("btn-mode");
  setIcon(modeBtn, info.icon, 16);
  modeBtn.title = `${info.label} view — choose another`;
  const status = $("status-mode");
  setIcon(status, info.icon, 15);
  status.title = `${info.label} — click for ${nextInfo.label.toLowerCase()} (${shortcutLabel("Ctrl+E")})`;
  document.body.dataset.mode = mode;
}

const numberFmt = new Intl.NumberFormat();
const WORD_RE = /[\p{L}\p{N}](?:[\p{L}\p{N}'’_-]*[\p{L}\p{N}])?/gu;
const CJK_RE = /[぀-ヿ㐀-鿿가-힯]/g;

function countWords(text: string) {
  const cjk = text.match(CJK_RE)?.length ?? 0;
  const words = text.replace(CJK_RE, " ").match(WORD_RE)?.length ?? 0;
  return words + cjk;
}

let statusTimer = 0;
function updateStatus() {
  clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => {
    const doc = active;
    if (!doc) return;
    const state = doc.view.state;
    const sel = state.selection.main;
    const plural = (n: number, one: string, many: string) => `${numberFmt.format(n)} ${n === 1 ? one : many}`;
    if (!sel.empty && doc.mode === "edit") {
      const text = state.sliceDoc(sel.from, sel.to);
      $("status-words").textContent = `${plural(countWords(text), "word", "words")} selected`;
      $("status-chars").textContent = plural(text.replace(/\n/g, "").length, "character", "characters");
    } else {
      // Counted once per version of the text, not on every cursor move.
      let count = wholeCount.get(state.doc);
      if (!count) {
        const full = state.doc.toString();
        const fmEnd = frontmatterEnd(full);
        const text = fmEnd > 0 ? full.slice(fmEnd) : full;
        count = [countWords(text), text.replace(/\n/g, "").length];
        wholeCount.set(state.doc, count);
      }
      $("status-words").textContent = plural(count[0], "word", "words");
      $("status-chars").textContent = plural(count[1], "character", "characters");
    }
  }, 60);
}

/** Word and character counts of whole documents, by text version. */
const wholeCount = new WeakMap<DocText, [number, number]>();

// ── Keyboard shortcuts ──────────────────────────────────────────────────

function onKeyDown(e: KeyboardEvent) {
  if (isMenuOpen() || document.querySelector(".modal-backdrop")) return;
  // macOS: Cmd+Tab switches apps, so tabs go with Ctrl+Tab (as in Safari)
  // and Cmd+Shift+[ / ].
  if (isMac && e.ctrlKey && !e.metaKey && e.key === "Tab") {
    cycleTab(e.shiftKey ? -1 : 1);
    e.preventDefault();
    return;
  }
  if (!hasMod(e) || e.altKey) return;
  const key = e.key.toLowerCase();
  const shift = e.shiftKey;
  let handled = true;

  if (key === "n" && !shift) createDoc();
  else if (key === "o" && !shift) void openWithDialog();
  else if (key === "o" && shift) toggleOutline();
  else if (key === "s" && !shift) void saveDoc();
  else if (key === "s" && shift) void saveDocAs();
  else if (key === "w" && !shift) void closeDoc();
  else if (key === "q") void quit();
  else if (key === "e" && !shift) void cycleMode();
  else if (key === "p" && !shift && active) void exportPdf(active);
  else if (key === "/" && !shift) void toggleSource();
  else if (key === "tab") cycleTab(shift ? -1 : 1);
  else if (isMac && shift && (key === "[" || key === "{")) cycleTab(-1);
  else if (isMac && shift && (key === "]" || key === "}")) cycleTab(1);
  else if (key === "pagedown") cycleTab(1);
  else if (key === "pageup") cycleTab(-1);
  else if (key === "=" || key === "+") setFontSize(settings.fontSize + 1);
  else if (key === "-" && !shift) setFontSize(settings.fontSize - 1);
  else if (key === "v" && shift && active?.mode === "edit") void pastePlain(active.view);
  else if (key === "a" && !shift && active?.mode === "read") selectReading(active);
  else if (key === "," && !shift) openPreferences();
  else handled = false;

  if (handled) {
    e.preventDefault();
    e.stopPropagation();
  }
}

// Ctrl+wheel changes the text size.
function onWheel(e: WheelEvent) {
  if (!e.ctrlKey) return;
  e.preventDefault();
  setFontSize(settings.fontSize + (e.deltaY < 0 ? 1 : -1));
}

// ── Window ──────────────────────────────────────────────────────────────

/**
 * Close the window. With session restore on, everything (unsaved documents
 * included) is kept for next time, so there's nothing to ask. Otherwise, or
 * if keeping it fails, each unsaved document gets the usual prompt.
 */
async function quit() {
  if (settings.restoreSession) {
    try {
      await flushSession();
      await appWindow.destroy();
      return;
    } catch (err) {
      showError(`Couldn't keep unsaved documents for next time: ${err}`);
    }
  }
  if (!(await settleAll())) return;
  await clearSession().catch(() => undefined);
  await appWindow.destroy();
}

// GNOME-style window buttons, placed by the desktop's button layout.
const WIN_ICONS = {
  minimize: '<path d="M4.5 10.5h7"/>',
  maximize: '<rect x="4.25" y="4.25" width="7.5" height="7.5" rx="1.75"/>',
  restore: '<rect x="5.25" y="5.25" width="5.5" height="5.5" rx="1.25"/>',
  close: '<path d="m4.75 4.75 6.5 6.5m0-6.5-6.5 6.5"/>',
};
const WIN_LABELS = { minimize: "Minimize", maximize: "Maximize", close: "Close" };
type WinAction = keyof typeof WIN_LABELS;

function winIcon(name: keyof typeof WIN_ICONS) {
  return `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${WIN_ICONS[name]}</svg>`;
}

/** `layout` is GTK's decoration layout, e.g. "appmenu:minimize,maximize,close". */
function buildWindowControls(layout: string | null) {
  const spec = layout ?? ":minimize,maximize,close";
  const [left, right = ""] = spec.split(":");
  const fill = (host: HTMLElement, list: string) => {
    host.replaceChildren();
    for (const name of list.split(",").map((x) => x.trim())) {
      if (!(name in WIN_LABELS)) continue;
      const action = name as WinAction;
      const b = document.createElement("button");
      b.className = `win-btn win-${action}`;
      b.dataset.action = action;
      b.title = WIN_LABELS[action];
      b.setAttribute("aria-label", WIN_LABELS[action]);
      const circle = document.createElement("span");
      circle.className = "win-btn-circle";
      circle.innerHTML = winIcon(action);
      b.append(circle);
      b.addEventListener("click", () => {
        if (action === "minimize") void appWindow.minimize();
        else if (action === "maximize") void appWindow.toggleMaximize();
        else void quit();
      });
      host.append(b);
    }
    host.hidden = !host.childElementCount;
  };
  fill($("wc-start"), left);
  fill($("wc-end"), right);
  void updateMaximizeIcon();
}

async function updateMaximizeIcon() {
  const max = await appWindow.isMaximized().catch(() => false);
  document.querySelectorAll<HTMLElement>(".win-maximize").forEach((b) => {
    b.querySelector(".win-btn-circle")!.innerHTML = winIcon(max ? "restore" : "maximize");
    b.title = max ? "Restore" : "Maximize";
  });
  document.body.classList.toggle("maximized", max);
}

function initChrome() {
  // macOS draws its own window buttons over the header bar's left end.
  document.documentElement.classList.toggle("macos", isMac);
  setIcon($("btn-menu"), "menu", 16);
  setIcon($("btn-new-tab"), "plus", 16);
  setIcon($("btn-tab-list"), "chevron-down", 16);
  setIcon($("btn-outline"), "panel-right", 16);
  setIcon($("btn-more"), "more", 16);
  if (!isMac) {
    buildWindowControls(null);
    void invoke<string | null>("decoration_layout")
      .then((layout) => layout && buildWindowControls(layout))
      .catch(() => undefined);
  }

  $("btn-menu").addEventListener("click", (e) => {
    if (isMenuOpen()) return closeMenus();
    showMenu(appMenu(), 0, 0, { anchor: e.currentTarget as HTMLElement });
  });
  $("btn-new-tab").addEventListener("click", () => createDoc());
  // The wheel scrolls the tab strip sideways when there are more tabs than fit.
  $("tabs").addEventListener(
    "wheel",
    (e) => {
      const strip = e.currentTarget as HTMLElement;
      if (e.ctrlKey || strip.scrollWidth <= strip.clientWidth) return;
      strip.scrollLeft += e.deltaY || e.deltaX;
      e.preventDefault();
    },
    { passive: false },
  );
  $("btn-tab-list").addEventListener("click", (e) => tabListMenu(e.currentTarget as HTMLElement));
  $("btn-outline").addEventListener("click", () => toggleOutline());
  $("btn-mode").addEventListener("click", (e) =>
    active && showMenu(viewMenu(active.mode), 0, 0, { anchor: e.currentTarget as HTMLElement, align: "right" }),
  );
  $("btn-more").addEventListener("click", (e) =>
    showMenu(moreMenu(), 0, 0, { anchor: e.currentTarget as HTMLElement, align: "right" }),
  );
  $("status-mode").addEventListener("click", () => void cycleMode());
  $("status-settings").addEventListener("click", (e) =>
    showMenu(
      [...appearanceMenu(), "separator", { label: "Preferences…", icon: "settings", shortcut: "Ctrl+,", action: () => openPreferences() }],
      0,
      0,
      { anchor: e.currentTarget as HTMLElement, align: "right", above: true },
    ),
  );

  void appWindow.onResized(() => {
    void updateMaximizeIcon();
    // Full screen hides macOS's window buttons, and the room kept for them.
    if (isMac) void appWindow.isFullscreen().then((full) => document.body.classList.toggle("fullscreen", full));
  });
}

function initDragDrop() {
  let dragDepth = false;
  void getCurrentWebview().onDragDropEvent((event) => {
    const p = event.payload;
    if (p.type === "enter" || p.type === "over") {
      if (!dragDepth) document.body.classList.add("drag-over");
      dragDepth = true;
      return;
    }
    document.body.classList.remove("drag-over");
    dragDepth = false;
    if (p.type !== "drop") return;
    const images = p.paths.filter((x) => IMAGE_EXT.test(x));
    const others = p.paths.filter((x) => !IMAGE_EXT.test(x));
    if (others.length) void openPaths(others);
    const doc = active;
    if (images.length && doc && doc.mode === "edit") {
      const scale = window.devicePixelRatio || 1;
      const pos = doc.view.posAtCoords({ x: p.position.x / scale, y: p.position.y / scale }) ?? undefined;
      void insertImageFiles(doc, images, pos);
    }
  });
  // In-webview drops (e.g. an image dragged from a browser window).
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => {
    const files = Array.from(e.dataTransfer?.files ?? []).filter((f) => f.type.startsWith("image/"));
    if (!files.length || !active) return;
    e.preventDefault();
    const pos = active.view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? undefined;
    void insertImageBlobs(active, files, pos);
  });
}

// ── Window size persistence ─────────────────────────────────────────────

const WINDOW_KEY = "mdw.window.v1";

async function restoreWindow() {
  try {
    const saved = JSON.parse(localStorage.getItem(WINDOW_KEY) ?? "null") as { w: number; h: number; max: boolean } | null;
    if (saved && saved.w >= 520 && saved.h >= 360) await appWindow.setSize(new LogicalSize(saved.w, saved.h));
    if (saved?.max) await appWindow.maximize();
  } catch {
    /* fall back to the default size */
  }
  await appWindow.show();
  let timer = 0;
  window.addEventListener("resize", () => {
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      const max = await appWindow.isMaximized().catch(() => false);
      const prev = JSON.parse(localStorage.getItem(WINDOW_KEY) ?? "{}");
      const size = max ? { w: prev.w, h: prev.h } : { w: window.innerWidth, h: window.innerHeight };
      localStorage.setItem(WINDOW_KEY, JSON.stringify({ ...size, max }));
    }, 400);
  });
}

// ── Boot ────────────────────────────────────────────────────────────────

async function boot() {
  try {
    systemTheme = (await appWindow.theme()) ?? systemTheme;
  } catch {
    /* keep media-query guess */
  }
  void appWindow.onThemeChanged(({ payload }) => {
    systemTheme = payload;
    if (settings.theme === "system") applyAppearance();
  });
  window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", (m) => {
    systemTheme = m.matches ? "light" : "dark";
    if (settings.theme === "system") applyAppearance();
  });
  applyAppearance();
  initChrome();
  await restoreWindow();

  setHooks({
    paste: (doc, e) => handlePaste(doc, e),
    contextMenu: (doc, e, view) => showEditorMenu(doc, e, view),
    readingMenu: (doc, e) => showReadingMenu(doc, e),
  });
  on("active", () => {
    updateModeButtons();
    updateStatus();
  });
  on("mode", () => {
    updateModeButtons();
    updateStatus();
  });
  on("selection", (d) => d === active && updateStatus());
  initOutline();
  initDragDrop();

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("wheel", onWheel, { passive: false });
  document.addEventListener("contextmenu", (e) => {
    // Block the browser menu outside the editor (it offers Reload, etc.).
    if (!(e.target as HTMLElement).closest(".cm-content")) e.preventDefault();
  });

  void appWindow.onCloseRequested(async (event) => {
    event.preventDefault();
    await quit();
  });

  // Listening before taking the startup files: anything handed over in
  // between is emitted to this listener rather than queued.
  await listen<string[]>("open-files", (e) => void openPaths(e.payload));
  // The macOS menu bar's Settings… and Quit.
  void listen("menu-preferences", () => openPreferences());
  void listen("menu-quit", () => void quit());


  let startup: string[] = [];
  try {
    startup = await invoke<string[]>("take_startup_files");
  } catch (err) {
    showError(err);
  }
  let restored = 0;
  if (settings.restoreSession) restored = await restoreSession().catch((err) => (showError(err), 0));
  if (!restored) createDoc();
  if (startup.length) await openPaths(startup);
  initSession();
  initProofing();
  initTags();
  initWatch();
  updateModeButtons();
  updateStatus();

  // Hook for the automated UI checks in tests/ (scripts in this page can
  // already reach the backend, so this exposes nothing new).
  (window as unknown as { __mdw: unknown }).__mdw = {
    docs,
    active: () => active,
    createDoc,
    openPaths,
    activate,
    opensWithDefaultApp,
    setMode,
    settings,
    updateSettings,
    validateSettings,
    exportPdfTo,
    commands,
    tableOps,
    closeDoc,
    saveDoc,
    saveAsDialog,
    quit,
    flushSession,
    openPreferences,
    checkFiles,
  };
}

boot().catch(showError);
