// Open documents, tabs, and file operations.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { openPath, openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { Text } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { Editor } from "../editor/setup";
import { headingFor } from "../editor/headings";
import { lineBreaks, renderDocument, setLineBreaks } from "../render/markdown";
import type { MermaidTheme } from "../render/mermaid";
import { findAnchor } from "../render/slug";
import { icon } from "./icons";
import { showMenu } from "./menu";
import { confirmReplace, confirmSave, showError, toast } from "./modal";
import { basename, dirname, isExternal, joinPath, MARKDOWN_EXT } from "./path";
import { addCodeCopyButtons, copyFromReading } from "./reading-copy";
import { addRecent, settings } from "./settings";

/** Editing (live preview), reading view, or the raw source. */
export type DocMode = "edit" | "read" | "source";

/** Ctrl+E goes round: editing → reading → source → editing. */
export function nextMode(mode: DocMode): DocMode {
  return mode === "edit" ? "read" : mode === "read" ? "source" : "edit";
}

let nextId = 0;

export interface DocOptions {
  /** Last saved text, when it differs from `content` (restored drafts). */
  baseline?: string;
  /** Preferred "Untitled N" number, kept across restarts. */
  untitled?: number;
  draftId?: string | null;
  /** The file has Windows line endings (CRLF). */
  crlf?: boolean;
}

/** Does this file's text use Windows line endings? Judged by the first line. */
export function usesCrlf(text: string): boolean {
  const i = text.indexOf("\n");
  return i > 0 && text[i - 1] === "\r";
}

export class Doc {
  readonly id = ++nextId;
  path: string | null;
  untitled: number;
  saved: Text;
  dirty = false;
  /** Name of the draft file holding unsaved text, once one was written. */
  draftId: string | null = null;
  /** Saved with Windows line endings (CRLF), as the file had them. The
   *  editor itself always works with \n. */
  crlf = false;
  /** Bar at the top of the document (e.g. "changed on disk"). */
  banner: HTMLElement | null = null;
  mode: DocMode = "edit";
  readonly host: HTMLElement;
  readonly reading: HTMLElement;
  readonly rendered: HTMLElement;
  readonly editor: Editor;
  readonly tab: HTMLElement;

  constructor(content: string, path: string | null, opts: DocOptions = {}) {
    this.path = path;
    this.untitled = path ? 0 : nextUntitledIndex(opts.untitled);
    this.draftId = opts.draftId ?? null;
    this.crlf = opts.crlf ?? false;
    this.host = document.createElement("div");
    this.host.className = "doc-host";
    this.reading = document.createElement("div");
    this.reading.className = "reading-view";
    this.rendered = document.createElement("div");
    this.rendered.className = "markdown-rendered";
    this.reading.appendChild(this.rendered);
    this.reading.addEventListener("click", (e) => onReadingClick(this, e));
    this.reading.addEventListener("contextmenu", (e) => hooks.readingMenu(this, e));
    this.reading.addEventListener("copy", (e) => copyFromReading(e, this.rendered));
    this.editor = new Editor(this.host, {
      content,
      docPath: path,
      mermaidTheme: mermaidTheme(),
      hooks: {
        onUpdate: (u) => onEditorUpdate(this, u),
        onPaste: (e, v) => hooks.paste(this, e, v),
        onContextMenu: (e, v) => hooks.contextMenu(this, e, v),
        onOpenLink: (href) => openLink(href, this),
      },
    });
    this.host.appendChild(this.reading);
    this.saved = opts.baseline === undefined ? this.view.state.doc : Text.of(opts.baseline.split(/\r\n?|\n/));
    this.dirty = !this.view.state.doc.eq(this.saved);
    this.tab = document.createElement("div");
    this.tab.className = "tab";
  }

  get view(): EditorView {
    return this.editor.view;
  }
  get name(): string {
    if (this.path) return basename(this.path);
    return this.untitled > 1 ? `Untitled ${this.untitled}` : "Untitled";
  }
  get text(): string {
    return this.view.state.doc.toString();
  }
  /** An untouched, never-saved, empty document that can be replaced on open. */
  get pristine(): boolean {
    return !this.path && !this.dirty && this.view.state.doc.length === 0;
  }
}

// ── State & events ──────────────────────────────────────────────────────

export const docs: Doc[] = [];
export let active: Doc | null = null;

type Events = {
  active: (doc: Doc) => void;
  change: (doc: Doc) => void;
  selection: (doc: Doc) => void;
  mode: (doc: Doc) => void;
  saved: (doc: Doc) => void;
  /** Tabs were opened, closed or reordered. */
  tabs: (doc: Doc | null) => void;
  closed: (doc: Doc) => void;
};
const listeners: { [K in keyof Events]: Events[K][] } = {
  active: [],
  change: [],
  selection: [],
  mode: [],
  saved: [],
  tabs: [],
  closed: [],
};
export function on<K extends keyof Events>(event: K, fn: Events[K]) {
  listeners[event].push(fn);
}
function emit<K extends keyof Events>(event: K, doc: Doc | null) {
  for (const fn of listeners[event]) (fn as (d: Doc | null) => void)(doc);
}

interface Hooks {
  paste: (doc: Doc, e: ClipboardEvent, view: EditorView) => boolean;
  contextMenu: (doc: Doc, e: MouseEvent, view: EditorView) => boolean;
  readingMenu: (doc: Doc, e: MouseEvent) => void;
}
let hooks: Hooks = { paste: () => false, contextMenu: () => false, readingMenu: () => {} };
export function setHooks(h: Hooks) {
  hooks = h;
}

let currentMermaidTheme: MermaidTheme = "dark";
export function mermaidTheme() {
  return currentMermaidTheme;
}
/**
 * The diagram theme and line-break rule. Open documents are re-rendered only
 * when one of them changes, not on every settings change.
 */
export function setRenderOptions(theme: MermaidTheme, breaks: boolean) {
  const themeChanged = theme !== currentMermaidTheme;
  const breaksChanged = breaks !== lineBreaks();
  if (!themeChanged && !breaksChanged) return;
  currentMermaidTheme = theme;
  setLineBreaks(breaks);
  for (const d of docs) {
    if (themeChanged) d.editor.setMermaidTheme(theme);
    else d.editor.refresh();
    if (d.mode === "read") void rerenderReading(d);
  }
}

/** Renders the reading view again, keeping its scroll position. */
async function rerenderReading(doc: Doc) {
  const top = doc.reading.scrollTop;
  await renderReading(doc);
  doc.reading.scrollTop = top;
}

function nextUntitledIndex(preferred?: number): number {
  const used = new Set(docs.filter((d) => !d.path).map((d) => d.untitled));
  if (preferred && preferred > 0 && !used.has(preferred)) return preferred;
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

function onEditorUpdate(doc: Doc, u: ViewUpdate) {
  if (u.docChanged) {
    const dirty = !u.state.doc.eq(doc.saved);
    if (dirty !== doc.dirty) {
      doc.dirty = dirty;
      updateTab(doc);
      if (doc === active) updateWindowTitle();
    }
    emit("change", doc);
  }
  if (u.docChanged || u.selectionSet) emit("selection", doc);
}

// ── Tabs ────────────────────────────────────────────────────────────────

const tabsEl = () => document.getElementById("tabs")!;

function updateTab(doc: Doc) {
  const t = doc.tab;
  t.classList.toggle("active", doc === active);
  t.classList.toggle("dirty", doc.dirty);
  t.title = doc.path ?? doc.name;
  let title = t.querySelector<HTMLElement>(".tab-title");
  if (!title) {
    title = document.createElement("span");
    title.className = "tab-title";
    const close = document.createElement("button");
    close.className = "tab-close";
    close.title = "Close (Ctrl+W)";
    close.appendChild(icon("x"));
    close.addEventListener("mousedown", (e) => e.stopPropagation());
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      void closeDoc(doc);
    });
    // Balances the close button so the title sits centred, as in GNOME.
    const pad = document.createElement("span");
    pad.className = "tab-pad";
    t.append(pad, title, close);
    t.addEventListener("mousedown", (e) => onTabMouseDown(doc, e));
    t.addEventListener("auxclick", (e) => {
      if (e.button === 1) void closeDoc(doc);
    });
    t.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      showTabMenu(doc, e.clientX, e.clientY);
    });
  }
  title.textContent = doc.name;
}

function renderTabs() {
  const el = tabsEl();
  el.replaceChildren(...docs.map((d) => d.tab));
  docs.forEach(updateTab);
  emit("tabs", active);
}

/** Click to activate; drag horizontally to reorder. */
function onTabMouseDown(doc: Doc, e: MouseEvent) {
  if (e.button !== 0) return;
  activate(doc);
  const startX = e.clientX;
  let dragging = false;
  const move = (ev: MouseEvent) => {
    const dx = ev.clientX - startX;
    if (!dragging && Math.abs(dx) < 6) return;
    dragging = true;
    doc.tab.classList.add("dragging");
    doc.tab.style.transform = `translateX(${dx}px)`;
    const idx = docs.indexOf(doc);
    const mid = doc.tab.getBoundingClientRect();
    const center = (mid.left + mid.right) / 2;
    const neighbor = dx > 0 ? docs[idx + 1] : docs[idx - 1];
    if (neighbor) {
      const r = neighbor.tab.getBoundingClientRect();
      const nCenter = (r.left + r.right) / 2;
      if ((dx > 0 && center > nCenter) || (dx < 0 && center < nCenter)) {
        docs.splice(idx, 1);
        docs.splice(dx > 0 ? idx + 1 : idx - 1, 0, doc);
        const before = doc.tab.getBoundingClientRect().left;
        renderTabs();
        doc.tab.style.transform = "";
        const after = doc.tab.getBoundingClientRect().left;
        startXShift += after - before;
        doc.tab.style.transform = `translateX(${dx - startXShift}px)`;
      }
    }
  };
  let startXShift = 0;
  const up = () => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    doc.tab.classList.remove("dragging");
    doc.tab.style.transform = "";
  };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", up);
}

function showTabMenu(doc: Doc, x: number, y: number) {
  showMenu(
    [
      { label: "Close", icon: "x", shortcut: "Ctrl+W", action: () => void closeDoc(doc) },
      { label: "Close others", disabled: docs.length < 2, action: () => void closeOthers(doc) },
      "separator",
      { label: "Copy file path", icon: "copy", disabled: !doc.path, action: () => void navigator.clipboard.writeText(doc.path!) },
      {
        label: "Show in file manager",
        icon: "folder-open",
        disabled: !doc.path,
        action: () => void revealItemInDir(doc.path!).catch(showError),
      },
    ],
    x,
    y,
  );
}

export function tabListMenu(anchor: HTMLElement) {
  showMenu(
    docs.map((d) => ({
      label: (d.dirty ? "● " : "") + d.name,
      icon: "file" as const,
      checked: d === active,
      action: () => activate(d),
    })),
    0,
    0,
    { anchor, align: "right" },
  );
}

// ── Documents ───────────────────────────────────────────────────────────

export function updateWindowTitle() {
  const name = active ? (active.dirty ? "● " : "") + active.name : "";
  const title = name ? `${name} — Markdown Writer` : "Markdown Writer";
  document.title = title;
  void getCurrentWindow().setTitle(title).catch(() => undefined);
  const vt = document.getElementById("view-title");
  if (vt) vt.textContent = active ? active.name : "";
}

export function createDoc(content = "", path: string | null = null, focus = true, opts: DocOptions = {}): Doc {
  const doc = new Doc(content, path, opts);
  document.getElementById("editors")!.appendChild(doc.host);
  const idx = active ? docs.indexOf(active) + 1 : docs.length;
  docs.splice(idx, 0, doc);
  renderTabs();
  activate(doc, focus);
  return doc;
}

export function activate(doc: Doc, focus = true) {
  if (active === doc) {
    if (focus && doc.mode === "edit") doc.view.focus();
    return;
  }
  const prev = active;
  active = doc;
  prev?.host.classList.remove("active");
  doc.host.classList.add("active");
  docs.forEach(updateTab);
  doc.tab.scrollIntoView({ block: "nearest", inline: "nearest" });
  updateWindowTitle();
  if (focus && doc.mode === "edit") requestAnimationFrame(() => doc.view.focus());
  doc.view.requestMeasure();
  emit("active", doc);
}

export function cycleTab(dir: 1 | -1) {
  if (!active || docs.length < 2) return;
  const i = docs.indexOf(active);
  activate(docs[(i + dir + docs.length) % docs.length]);
}

export async function openPaths(paths: string[]) {
  for (const path of paths) {
    const existing = docs.find((d) => d.path === path);
    if (existing) {
      activate(existing);
      continue;
    }
    try {
      const { text, encoding } = await invoke<{ text: string; encoding: string | null }>("read_document", { path });
      const reuse = active?.pristine ? active : null;
      createDoc(text, path, true, { crlf: usesCrlf(text) });
      if (reuse) destroyDoc(reuse);
      addRecent(path);
      if (encoding) {
        toast(`“${basename(path)}” isn't UTF-8, so it was read as ${encoding}. Saving it stores it as UTF-8.`, { timeout: 8000 });
      }
    } catch (err) {
      showError(err);
    }
  }
}

const MD_FILTERS = [
  { name: "Markdown", extensions: ["md", "markdown", "mdown", "mkd", "txt"] },
  { name: "All files", extensions: ["*"] },
];

function lastDir(): string | undefined {
  if (active?.path) return dirname(active.path);
  const recent = settings.recent[0];
  return recent ? dirname(recent) : undefined;
}

export async function openWithDialog() {
  const picked = await openDialog({ multiple: true, directory: false, filters: MD_FILTERS, defaultPath: lastDir() });
  if (!picked) return;
  await openPaths(Array.isArray(picked) ? picked : [picked]);
}

export async function saveDoc(doc: Doc | null = active): Promise<boolean> {
  if (!doc) return false;
  if (!doc.path) return saveDocAs(doc);
  return writeDoc(doc, doc.path);
}

/**
 * Replace the text with what's on disk now. Only the changed stretch is
 * replaced, so the cursor and scroll position stay where they were, and the
 * reload can be undone.
 */
export function reloadFromDisk(doc: Doc, text: string) {
  const cur = doc.view.state.doc.toString();
  const next = text.replace(/\r\n?/g, "\n");
  let a = 0;
  const max = Math.min(cur.length, next.length);
  while (a < max && cur.charCodeAt(a) === next.charCodeAt(a)) a++;
  let b = 0;
  while (b < max - a && cur.charCodeAt(cur.length - 1 - b) === next.charCodeAt(next.length - 1 - b)) b++;
  if (a < cur.length - b || a < next.length - b) {
    doc.view.dispatch({ changes: { from: a, to: cur.length - b, insert: next.slice(a, next.length - b) }, userEvent: "reload" });
  }
  doc.saved = doc.view.state.doc;
  doc.dirty = false;
  doc.crlf = usesCrlf(text);
  updateTab(doc);
  if (doc === active) updateWindowTitle();
  if (doc.mode === "read") void rerenderReading(doc);
  emit("saved", doc);
}

async function writeDoc(doc: Doc, path: string): Promise<boolean> {
  const snapshot = doc.view.state.doc;
  try {
    const text = snapshot.toString();
    await invoke("write_text_file", { path, contents: doc.crlf ? text.replace(/\n/g, "\r\n") : text });
  } catch (err) {
    showError(err);
    return false;
  }
  doc.saved = snapshot;
  doc.dirty = !doc.view.state.doc.eq(snapshot);
  updateTab(doc);
  if (doc === active) updateWindowTitle();
  emit("saved", doc);
  return true;
}

/** The Save As dialog; the automated checks replace it to answer it. */
export const saveAsDialog = { show: saveDialog };

export async function saveDocAs(doc: Doc | null = active): Promise<boolean> {
  if (!doc) return false;
  const dir = doc.path ? dirname(doc.path) : lastDir();
  const name = doc.path ? basename(doc.path) : suggestFileName(doc);
  let path = await saveAsDialog.show({ defaultPath: dir ? joinPath(dir, name) : name, filters: MD_FILTERS });
  if (!path) return false;
  if (!/\.[^/.]+$/.test(basename(path))) {
    path += ".md";
    if ((await invoke<boolean>("file_exists", { path })) && !(await confirmReplace(basename(path)))) return false;
  }
  const oldPath = doc.path;
  if (!(await writeDoc(doc, path))) return false;
  doc.path = path;
  doc.untitled = 0;
  doc.editor.setDocPath(path);
  updateTab(doc);
  updateWindowTitle();
  addRecent(path);
  if (oldPath && dirname(oldPath) !== dirname(path) && /\]\((?!https?:)[^)]*assets\//.test(doc.text)) {
    toast("Images in the old assets/ folder were not moved with this copy.", { timeout: 6000 });
  }
  return true;
}

/** First heading (or first words) as a file name for new documents. */
function suggestFileName(doc: Doc): string {
  const text = doc.text;
  const heading = /^#{1,6}\s+(.+)$/m.exec(text)?.[1];
  const first = heading ?? text.split("\n").find((l) => l.trim())?.trim() ?? "";
  const clean = first
    .replace(/[\\/:*?"<>|#^[\]`$]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return (clean || "Untitled") + ".md";
}

function destroyDoc(doc: Doc) {
  const idx = docs.indexOf(doc);
  if (idx < 0) return;
  emit("closed", doc);
  docs.splice(idx, 1);
  doc.editor.destroy();
  doc.host.remove();
  doc.tab.remove();
  if (active === doc) {
    active = null;
    const next = docs[Math.min(idx, docs.length - 1)];
    if (next) activate(next);
  }
  if (!docs.length) createDoc();
  renderTabs();
}

/** Ask to save a dirty document. Returns false if the user cancelled. */
async function settle(doc: Doc): Promise<boolean> {
  if (!doc.dirty) return true;
  activate(doc);
  const choice = await confirmSave(doc.name);
  if (choice === "cancel") return false;
  if (choice === "save") return saveDoc(doc);
  return true;
}

export async function closeDoc(doc: Doc | null = active): Promise<boolean> {
  if (!doc) return false;
  if (docs.length === 1 && doc.pristine) return true;
  if (!(await settle(doc))) return false;
  destroyDoc(doc);
  return true;
}

async function closeOthers(keep: Doc) {
  for (const d of docs.slice()) {
    if (d !== keep && !(await closeDoc(d))) return;
  }
}

/** Before quitting: give every dirty document a chance to be saved. */
export async function settleAll(): Promise<boolean> {
  for (const d of docs.slice()) {
    if (!(await settle(d))) return false;
  }
  return true;
}

// ── Reading view ────────────────────────────────────────────────────────

async function renderReading(doc: Doc) {
  await renderDocument(doc.rendered, doc.text, { docPath: doc.path, mermaidTheme: currentMermaidTheme, frontmatter: "properties" });
  addCodeCopyButtons(doc.rendered);
}

export async function setMode(doc: Doc, mode: DocMode) {
  if (doc.mode === mode) return;
  const view = doc.view;
  const prev = doc.mode;
  if (mode === "read") {
    const top = view.lineBlockAtHeight(view.scrollDOM.scrollTop);
    const frac = view.state.doc.lineAt(top.from).number / Math.max(1, view.state.doc.lines);
    doc.mode = "read";
    doc.host.classList.add("reading");
    await renderReading(doc);
    doc.reading.scrollTop = frac * (doc.reading.scrollHeight - doc.reading.clientHeight);
    doc.reading.focus();
  } else {
    // Keep the first visible line in view across the switch.
    let pos: number;
    if (prev === "read") {
      const frac = doc.reading.scrollTop / Math.max(1, doc.reading.scrollHeight - doc.reading.clientHeight);
      const line = Math.max(1, Math.round(frac * view.state.doc.lines));
      pos = view.state.doc.line(Math.min(line, view.state.doc.lines)).from;
      doc.host.classList.remove("reading");
    } else {
      pos = view.lineBlockAtHeight(view.scrollDOM.scrollTop).from;
    }
    doc.mode = mode;
    doc.host.classList.toggle("source", mode === "source");
    doc.editor.setSourceView(mode === "source");
    view.requestMeasure();
    requestAnimationFrame(() => {
      view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "start" }) });
      view.focus();
    });
  }
  emit("mode", doc);
}

function onReadingClick(doc: Doc, e: MouseEvent) {
  const a = (e.target as HTMLElement).closest("a[href]");
  if (!a) return;
  e.preventDefault();
  followReadingLink(doc, a.getAttribute("href")!);
}

/** Opens a link from the reading view; `#heading` links scroll to it. */
export function followReadingLink(doc: Doc, href: string) {
  void openLink(href, doc);
}

/**
 * Shows what a `#fragment` link points to: in the reading view the heading
 * or footnote, in the editor the heading's line. Both GitHub-style
 * (`#my-heading`) and Obsidian-style (`#My%20Heading`) links work.
 */
export function goToAnchor(doc: Doc, fragment: string): boolean {
  if (doc.mode === "read") {
    const target = findAnchor(doc.rendered, fragment);
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
    return !!target;
  }
  const heading = headingFor(doc.view.state, fragment);
  if (!heading) return false;
  const view = doc.view;
  view.dispatch({
    selection: { anchor: view.state.doc.lineAt(heading.from).to },
    effects: EditorView.scrollIntoView(heading.from, { y: "start", yMargin: 24 }),
  });
  view.focus();
  return true;
}

/** Selects the rendered document only, not the window around it. */
export function selectReading(doc: Doc) {
  const range = document.createRange();
  range.selectNodeContents(doc.rendered);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/** Local files a link opens in their default app; anything else is revealed. */
const OPENABLE =
  /\.(pdf|txt|csv|tsv|rtf|html?|odt|ods|odp|odg|docx?|xlsx?|pptx?|epub|png|jpe?g|gif|webp|avif|bmp|tiff?|svg|heic|ico|mp3|m4a|aac|ogg|oga|opus|flac|wav|mp4|m4v|mkv|webm|mov|avi)$/i;

export function opensWithDefaultApp(path: string): boolean {
  return OPENABLE.test(path);
}

export async function openLink(href: string, doc: Doc | null = active) {
  try {
    if (/^(https?:|mailto:)/i.test(href)) return await openUrl(href);
    if (/^www\./i.test(href)) return await openUrl("https://" + href);
    if (isExternal(href)) return;
    const hash = href.indexOf("#");
    const fragment = hash >= 0 ? href.slice(hash + 1) : "";
    // A link within the document.
    if (hash === 0) {
      if (doc) goToAnchor(doc, fragment);
      return;
    }
    // file:///path and file://localhost/path; a file URL on another host
    // can't be opened.
    let path = (hash >= 0 ? href.slice(0, hash) : href).replace(/^file:\/\/(?:localhost)?(?=\/)/i, "");
    if (/^file:/i.test(path)) return;
    try {
      path = decodeURI(path);
    } catch {
      /* keep */
    }
    if (!path.startsWith("/")) {
      if (!doc?.path) return;
      path = joinPath(dirname(doc.path), path);
    }
    const openDoc = async (p: string) => {
      await openPaths([p]);
      if (fragment && active?.path === p) goToAnchor(active, fragment);
    };
    if (MARKDOWN_EXT.test(path)) return await openDoc(path);
    if (!/\.[^/]+$/.test(path) && (await invoke<boolean>("file_exists", { path: path + ".md" }))) {
      return await openDoc(path + ".md");
    }
    if (opensWithDefaultApp(path)) return await openPath(path);
    // Anything else could be a program (a script, a launcher, an app bundle)
    // from whoever wrote the document, so it's only shown, never run.
    await revealItemInDir(path);
    toast(`“${basename(path) || path}” is shown in its folder: links only open documents, images, audio and video.`, { timeout: 6000 });
  } catch (err) {
    showError(err);
  }
}

