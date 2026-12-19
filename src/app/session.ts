// Session restore. The open tabs are written to the app data folder as you
// work, and any unsaved text goes to a draft file beside them. Closing the
// window keeps everything; the next launch reopens it, untitled documents
// included.
import { invoke } from "@tauri-apps/api/core";
import { EditorView } from "@codemirror/view";
import { toast } from "./modal";
import { settings } from "./settings";
import { activate, active, createDoc, docs, on, setMode, usesCrlf, type Doc, type DocMode } from "./workspace";

interface SessionDoc {
  path: string | null;
  /** Draft file with unsaved text; absent when the file on disk is current. */
  draft: string | null;
  untitled: number;
  mode: DocMode;
  anchor: number;
  head: number;
  /** First visible line, so the scroll position comes back too. */
  topLine: number;
}

interface Session {
  version: 1;
  active: number;
  docs: SessionDoc[];
}

const DRAFT_DELAY = 1000;
const SESSION_DELAY = 800;

let enabled = false;
const draftTimers = new Map<Doc, number>();
/** Each document's latest draft write or delete; they run one at a time. */
const inFlight = new Map<Doc, Promise<void>>();
/** Draft ids whose file is known to be on disk. */
const onDisk = new Set<string>();
let sessionTimer = 0;
let writing: Promise<void> = Promise.resolve();

function newDraftId(): string {
  return crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Worth reopening: saved files, and untitled documents with text in them. */
function kept(doc: Doc): boolean {
  return doc.path !== null || doc.dirty;
}

// ── Drafts ──────────────────────────────────────────────────────────────

async function syncDraft(doc: Doc) {
  if (doc.dirty) {
    doc.draftId ??= newDraftId();
    await invoke("draft_write", { id: doc.draftId, contents: doc.text });
    onDisk.add(doc.draftId);
  } else if (doc.draftId) {
    const id = doc.draftId;
    doc.draftId = null;
    onDisk.delete(id);
    await invoke("draft_delete", { id });
  }
}

/** Runs `task` after the document's earlier draft work has finished. */
function queue(doc: Doc, task: () => Promise<void>): Promise<void> {
  clearTimeout(draftTimers.get(doc));
  draftTimers.delete(doc);
  const next = (inFlight.get(doc) ?? Promise.resolve()).catch(() => undefined).then(task);
  inFlight.set(doc, next);
  const done = () => {
    if (inFlight.get(doc) === next) inFlight.delete(doc);
  };
  next.then(done, done);
  return next;
}

function scheduleDraft(doc: Doc) {
  if (!enabled) return;
  clearTimeout(draftTimers.get(doc));
  draftTimers.set(
    doc,
    window.setTimeout(() => void queue(doc, () => syncDraft(doc)).catch(reportOnce), DRAFT_DELAY),
  );
}

/** Writes pending drafts and waits for any already being written, so the
 *  session never refers to a draft that isn't on disk yet (or misses one). */
async function flushDrafts() {
  for (const doc of [...draftTimers.keys()]) void queue(doc, () => syncDraft(doc)).catch(() => undefined);
  await Promise.all([...inFlight.values()]);
}

function dropDraft(doc: Doc) {
  void queue(doc, async () => {
    if (!doc.draftId) return;
    const id = doc.draftId;
    doc.draftId = null;
    onDisk.delete(id);
    await invoke("draft_delete", { id });
  }).catch(() => undefined);
}

// ── Session file ────────────────────────────────────────────────────────

function snapshot(): Session {
  const list = docs.filter(kept);
  return {
    version: 1,
    active: Math.max(0, active ? list.indexOf(active) : 0),
    docs: list.map((d) => {
      const view = d.view;
      const sel = view.state.selection.main;
      const top = view.lineBlockAtHeight(Math.max(0, view.scrollDOM.scrollTop));
      return {
        path: d.path,
        draft: d.dirty && d.draftId && onDisk.has(d.draftId) ? d.draftId : null,
        untitled: d.untitled,
        mode: d.mode,
        anchor: sel.anchor,
        head: sel.head,
        topLine: view.state.doc.lineAt(top.from).number,
      };
    }),
  };
}

/** Write drafts first, then the session that refers to them. */
function save(): Promise<void> {
  clearTimeout(sessionTimer);
  writing = writing
    .catch(() => undefined)
    .then(async () => {
      await flushDrafts();
      await invoke("session_write", { json: JSON.stringify(snapshot()) });
    });
  return writing;
}

function scheduleSave() {
  if (!enabled) return;
  clearTimeout(sessionTimer);
  sessionTimer = window.setTimeout(() => void save().catch(reportOnce), SESSION_DELAY);
}

let reported = false;
function reportOnce(err: unknown) {
  if (reported) return;
  reported = true;
  toast(`Couldn't keep a backup of unsaved work: ${err}`, { kind: "error", timeout: 8000 });
}

/** Save everything now (before the window closes). Throws on failure. */
export async function flushSession() {
  if (!enabled) return;
  await save();
}

/** Forget the session and every draft (when restoring is switched off). */
export async function clearSession() {
  clearTimeout(sessionTimer);
  for (const t of draftTimers.values()) clearTimeout(t);
  draftTimers.clear();
  // A write still under way would put its draft back after the prune.
  await Promise.all([...inFlight.values()].map((p) => p.catch(() => undefined)));
  onDisk.clear();
  for (const d of docs) d.draftId = null;
  await invoke("session_write", { json: JSON.stringify({ version: 1, active: 0, docs: [] }) });
  await invoke("drafts_prune", { keep: [] });
}

export async function setSessionEnabled(on: boolean) {
  if (on === enabled) return;
  enabled = on;
  if (on) {
    docs.forEach(scheduleDraft);
    await save();
  } else {
    await clearSession();
  }
}

/** Start following edits. Call once, after any restore. */
export function initSession() {
  on("change", (d) => {
    if (!d) return;
    scheduleDraft(d);
    scheduleSave();
  });
  on("saved", (d) => {
    if (d) scheduleDraft(d);
    scheduleSave();
  });
  on("closed", (d) => {
    if (d) dropDraft(d);
    scheduleSave();
  });
  on("active", scheduleSave);
  on("tabs", scheduleSave);
  on("mode", scheduleSave);
  on("selection", scheduleSave);
  window.addEventListener("blur", () => enabled && void save().catch(reportOnce));
  enabled = settings.restoreSession;
  if (enabled) scheduleSave();
}

// ── Restore ─────────────────────────────────────────────────────────────

/** Reopen the last session's documents. Returns how many came back. */
export async function restoreSession(): Promise<number> {
  let session: Session | null = null;
  try {
    const raw = await invoke<string | null>("session_read");
    session = raw ? (JSON.parse(raw) as Session) : null;
  } catch (err) {
    toast(String(err), { kind: "error" });
  }
  if (!session || session.version !== 1 || !Array.isArray(session.docs)) return 0;

  const restored: (Doc | null)[] = [];
  let missing = 0;
  for (const sd of session.docs) {
    let baseline: string | null = null;
    let draft: string | null = null;
    if (sd.path) {
      baseline = await invoke<string>("read_text_file", { path: sd.path }).catch(() => null);
    }
    if (sd.draft) draft = await invoke<string>("draft_read", { id: sd.draft }).catch(() => null);
    if (baseline === null && draft === null) {
      if (sd.path) missing++;
      restored.push(null);
      continue;
    }
    // A saved file whose draft holds newer text comes back with unsaved changes.
    const doc = createDoc(draft ?? baseline ?? "", sd.path, false, {
      baseline: baseline ?? "",
      untitled: sd.untitled,
      draftId: draft !== null ? sd.draft : null,
      crlf: baseline !== null && usesCrlf(baseline),
    });
    if (doc.draftId) onDisk.add(doc.draftId);
    const len = doc.view.state.doc.length;
    const clamp = (n: number) => Math.max(0, Math.min(Number(n) || 0, len));
    const line = doc.view.state.doc.line(Math.max(1, Math.min(sd.topLine || 1, doc.view.state.doc.lines)));
    doc.view.dispatch({
      selection: { anchor: clamp(sd.anchor), head: clamp(sd.head) },
      effects: EditorView.scrollIntoView(line.from, { y: "start" }),
    });
    if (sd.mode === "read" || sd.mode === "source") await setMode(doc, sd.mode);
    restored.push(doc);
  }

  const open = restored.filter((d): d is Doc => d !== null);
  const target = restored[session.active] ?? open[open.length - 1];
  if (target) activate(target);
  void invoke("drafts_prune", { keep: open.map((d) => d.draftId).filter(Boolean) }).catch(() => undefined);
  if (missing) toast(`${missing} document${missing > 1 ? "s" : ""} from last time could not be found.`, { timeout: 6000 });
  return open.length;
}
