// Inserting images: every image is stored in an `assets/` folder beside the
// document and linked with a relative path.
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { EditorView } from "@codemirror/view";
import { insertAtLine } from "../editor/commands";
import { confirm, showError } from "./modal";
import { basename, dirname, fileUrlToPath, IMAGE_EXT, stripExt } from "./path";
import { saveDocAs, type Doc } from "./workspace";

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/bmp": "bmp",
  "image/avif": "avif",
  "image/x-icon": "ico",
};

/** Images need a folder to live in, so unsaved documents are saved first. */
async function ensureSaved(doc: Doc): Promise<boolean> {
  if (doc.path) return true;
  const ok = await confirm(
    "Save the document first",
    "Images are copied into an assets folder next to the document, so it needs to be saved before adding images.",
    "Save…",
  );
  return ok && (await saveDocAs(doc));
}

function linkFor(rel: string, alt: string): string {
  const safeAlt = alt.replace(/[[\]]/g, "");
  const url = rel.split("/").map((p) => encodeURIComponent(p).replace(/%2E/gi, ".")).join("/");
  return `![${safeAlt}](${url})`;
}

function insertLinks(view: EditorView, links: string[], pos?: number) {
  if (links.length) insertAtLine(view, links.join("\n"), pos);
}

export async function insertImageFiles(doc: Doc, paths: string[], pos?: number) {
  const images = paths.filter((p) => IMAGE_EXT.test(p));
  if (!images.length || !(await ensureSaved(doc))) return;
  const links: string[] = [];
  for (const src of images) {
    try {
      const rel = await invoke<string>("import_image_file", { docPath: doc.path, srcPath: src });
      links.push(linkFor(rel, stripExt(basename(src))));
    } catch (err) {
      showError(err);
    }
  }
  insertLinks(doc.view, links, pos);
}

export async function insertImageBlobs(doc: Doc, files: File[], pos?: number) {
  if (!files.length || !(await ensureSaved(doc))) return;
  const links: string[] = [];
  for (const file of files) {
    const ext = MIME_EXT[file.type] ?? (/\.([a-z0-9]+)$/i.exec(file.name)?.[1] ?? "png");
    const name = file.name && !/^image\.\w+$/i.test(file.name) ? stripExt(file.name) : "";
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const rel = await invoke<string>("save_image_bytes", bytes, {
        headers: {
          "x-doc-path": encodeURIComponent(doc.path!),
          "x-ext": ext,
          ...(name ? { "x-name": encodeURIComponent(name) } : {}),
        },
      });
      links.push(linkFor(rel, name || "image"));
    } catch (err) {
      showError(err);
    }
  }
  insertLinks(doc.view, links, pos);
}

/** Read an image straight from the system clipboard (fallback path). */
export async function pasteClipboardImage(doc: Doc): Promise<boolean> {
  try {
    let rel: string | null;
    try {
      rel = await invoke<string | null>("clipboard_image", { docPath: doc.path ?? "" });
    } catch (err) {
      if (err !== "NEEDS_SAVE" || !(await ensureSaved(doc))) {
        if (err !== "NEEDS_SAVE") throw err;
        return false;
      }
      rel = await invoke<string | null>("clipboard_image", { docPath: doc.path });
    }
    if (!rel) return false;
    insertLinks(doc.view, [linkFor(rel, "image")]);
    return true;
  } catch (err) {
    showError(err);
    return false;
  }
}

export async function pickAndInsertImage(doc: Doc) {
  const picked = await openDialog({
    multiple: true,
    filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"] }],
    defaultPath: doc.path ? dirname(doc.path) : undefined,
  });
  if (!picked) return;
  await insertImageFiles(doc, Array.isArray(picked) ? picked : [picked]);
}

/** Paste handler: images from the clipboard, copied image files, or text. */
export function handlePaste(doc: Doc, e: ClipboardEvent): boolean {
  const dt = e.clipboardData;
  if (!dt) return false;
  if (plainPasteRequested) {
    plainPasteRequested = false;
    return false;
  }
  const text = dt.getData("text/plain");
  const files = Array.from(dt.files).filter((f) => f.type.startsWith("image/"));
  if (files.length && !text.trim()) {
    e.preventDefault();
    void insertImageBlobs(doc, files);
    return true;
  }

  // Image files copied in a file manager arrive as URIs or paths.
  const uriList = dt.getData("text/uri-list") || text;
  const lines = uriList.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (lines.length && lines.every((l) => /^(file:\/\/|\/)/.test(l))) {
    const paths = lines.map(fileUrlToPath).filter((p): p is string => !!p);
    if (paths.length && paths.every((p) => IMAGE_EXT.test(p))) {
      e.preventDefault();
      void insertImageFiles(doc, paths);
      return true;
    }
  }

  // Nothing the webview can read (e.g. a screenshot tool's bitmap).
  if (!text && !dt.types.includes("text/html")) {
    e.preventDefault();
    void pasteClipboardImage(doc);
    return true;
  }
  return false;
}

let plainPasteRequested = false;
/** The next paste event should insert plain text only. */
export function requestPlainPaste() {
  plainPasteRequested = true;
  setTimeout(() => (plainPasteRequested = false), 500);
}
