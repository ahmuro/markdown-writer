// Notice when an open file changes on disk (another editor, git, a sync
// client) and offer to reload it. Files are checked when the window gets
// focus and every few seconds while it has it.
import { invoke } from "@tauri-apps/api/core";
import { icon } from "./icons";
import { basename } from "./path";
import { docs, on, reloadFromDisk, saveDoc, type Doc } from "./workspace";

interface Stamp {
  mtime: number;
  size: number;
}

const known = new WeakMap<Doc, Stamp | null>();
const POLL_MS = 2500;

const stampOf = (path: string) => invoke<Stamp | null>("file_stamp", { path }).catch(() => null);
const same = (a: Stamp | null | undefined, b: Stamp | null) => (!a && !b) || (!!a && !!b && a.mtime === b.mtime && a.size === b.size);
const normalize = (t: string) => t.replace(/\r\n?/g, "\n");

async function remember(doc: Doc) {
  if (doc.path) known.set(doc, await stampOf(doc.path));
}

type Kind = "changed" | "conflict" | "deleted";

function closeBanner(doc: Doc) {
  doc.banner?.remove();
  doc.banner = null;
}

function showBanner(doc: Doc, kind: Kind) {
  closeBanner(doc);
  const name = doc.path ? basename(doc.path) : doc.name;
  const bar = document.createElement("div");
  bar.className = `doc-banner doc-banner-${kind}`;
  bar.setAttribute("role", "alert");
  const ic = document.createElement("span");
  ic.className = "doc-banner-icon";
  ic.append(icon(kind === "deleted" ? "trash" : "history"));
  const text = document.createElement("span");
  text.className = "doc-banner-text";
  text.textContent =
    kind === "deleted"
      ? `“${name}” was deleted or moved by another program.`
      : kind === "conflict"
        ? `“${name}” was changed by another program, and you have unsaved changes here.`
        : `“${name}” was changed by another program.`;
  const actions = document.createElement("span");
  actions.className = "doc-banner-actions";
  const button = (label: string, cls: string, run: () => void) => {
    const b = document.createElement("button");
    b.className = `btn ${cls}`;
    b.textContent = label;
    b.addEventListener("click", run);
    actions.append(b);
  };
  if (kind === "deleted") {
    button("Dismiss", "", () => closeBanner(doc));
    button("Save again", "btn-primary", () => {
      closeBanner(doc);
      void saveDoc(doc).then(() => remember(doc));
    });
  } else {
    button(kind === "conflict" ? "Keep my version" : "Ignore", "", () => closeBanner(doc));
    button(kind === "conflict" ? "Discard mine and reload" : "Reload", kind === "conflict" ? "btn-danger-fill" : "btn-primary", () => {
      closeBanner(doc);
      void reload(doc);
    });
  }
  bar.append(ic, text, actions);
  doc.host.prepend(bar);
  doc.banner = bar;
  doc.view.requestMeasure();
}

async function reload(doc: Doc) {
  if (!doc.path) return;
  const text = await invoke<string>("read_text_file", { path: doc.path }).catch(() => null);
  if (text === null) return showBanner(doc, "deleted");
  reloadFromDisk(doc, text);
  await remember(doc);
}

async function check(doc: Doc) {
  if (!doc.path || doc.banner) return;
  const path = doc.path;
  const now = await stampOf(path);
  if (!known.has(doc)) {
    known.set(doc, now);
    return;
  }
  if (same(known.get(doc), now) || doc.path !== path) return;
  known.set(doc, now);
  if (!now) return showBanner(doc, "deleted");
  const raw = await invoke<string>("read_text_file", { path }).catch(() => null);
  if (raw === null) return;
  const text = normalize(raw);
  if (text === doc.saved.toString()) return; // only touched, or our own save
  if (text === doc.text) {
    reloadFromDisk(doc, raw); // someone saved exactly what we have
    return;
  }
  showBanner(doc, doc.dirty ? "conflict" : "changed");
}

let checking = false;
/** Check every open file now. */
export async function checkAll() {
  if (checking) return;
  checking = true;
  try {
    for (const d of docs.slice()) await check(d);
  } finally {
    checking = false;
  }
}

export function initWatch() {
  on("saved", (d) => {
    if (d) void remember(d);
  });
  on("closed", (d) => {
    if (d) known.delete(d);
  });
  on("tabs", () => {
    for (const d of docs) if (d.path && !known.has(d)) void remember(d);
  });
  window.addEventListener("focus", () => void checkAll());
  window.setInterval(() => {
    if (document.hasFocus()) void checkAll();
  }, POLL_MS);
  void checkAll(); // records the starting point for documents already open
}
