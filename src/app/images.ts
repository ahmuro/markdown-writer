// Inserting images: every image is stored in an `assets/` folder beside the
// document and linked with a relative path.
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { insertAtLine } from "../editor/commands";
import { confirm, showError } from "./modal";
import { basename, dirname, fileUrlToPath, IMAGE_EXT, stripExt } from "./path";
import { saveDoc, saveDocAs, type Doc } from "./workspace";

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

/** Images need a folder to live in, so an unsaved document is saved first.
 * False if it wasn't saved, "new" if it was saved just now. */
async function ensureSaved(doc: Doc): Promise<boolean | "new"> {
  if (doc.path) return true;
  const ok = await confirm(
    "Save the document first",
    "Images are copied into an assets folder next to the document, so it needs to be saved before adding images.",
    "Save…",
  );
  return ok && (await saveDocAs(doc)) && "new";
}

function linkFor(rel: string, alt: string): string {
  const safeAlt = alt.replace(/[[\]]/g, "");
  const url = rel.split("/").map((p) => encodeURIComponent(p).replace(/%2E/gi, ".")).join("/");
  return `![${safeAlt}](${url})`;
}

/** A document saved just for its images is saved again with their links,
 * so the file matches what's on screen. */
async function insertLinks(doc: Doc, links: string[], saved: boolean | "new", pos?: number) {
  if (!links.length) return;
  insertAtLine(doc.view, links.join("\n"), pos);
  if (saved === "new") await saveDoc(doc);
}

export async function insertImageFiles(doc: Doc, paths: string[], pos?: number) {
  const images = paths.filter((p) => IMAGE_EXT.test(p));
  if (!images.length) return;
  const saved = await ensureSaved(doc);
  if (!saved) return;
  const links: string[] = [];
  for (const src of images) {
    try {
      const rel = await invoke<string>("import_image_file", { docPath: doc.path, srcPath: src });
      links.push(linkFor(rel, stripExt(basename(src))));
    } catch (err) {
      showError(err);
    }
  }
  await insertLinks(doc, links, saved, pos);
}

export async function insertImageBlobs(doc: Doc, files: File[], pos?: number) {
  if (!files.length) return;
  const saved = await ensureSaved(doc);
  if (!saved) return;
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
  await insertLinks(doc, links, saved, pos);
}

/** Read an image straight from the system clipboard (fallback path). */
export async function pasteClipboardImage(doc: Doc): Promise<boolean> {
  try {
    let rel: string | null;
    let saved: boolean | "new" = true;
    try {
      rel = await invoke<string | null>("clipboard_image", { docPath: doc.path ?? "" });
    } catch (err) {
      if (err !== "NEEDS_SAVE") throw err;
      saved = await ensureSaved(doc);
      if (!saved) return false;
      rel = await invoke<string | null>("clipboard_image", { docPath: doc.path });
    }
    if (!rel) return false;
    await insertLinks(doc, [linkFor(rel, "image")], saved);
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
  const plain = plainPasteRequested;
  plainPasteRequested = false;
  const text = dt.getData("text/plain");
  // Nothing the webview can read: files and folders copied in a file manager
  // (WebKit keeps their paths from the page) or a screenshot tool's bitmap.
  const unreadable = !text && !dt.types.includes("text/html");
  if (plain) {
    if (!unreadable) return false;
    e.preventDefault();
    void pasteFromSystem(doc, true);
    return true;
  }
  const files = Array.from(dt.files).filter((f) => f.type.startsWith("image/"));
  if (files.length && !text.trim()) {
    e.preventDefault();
    void insertImageBlobs(doc, files);
    return true;
  }

  // Paths of image files, as text or as URIs where WebKit shows them.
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

  if (unreadable) {
    e.preventDefault();
    void pasteFromSystem(doc, false);
    return true;
  }
  return false;
}

/** Files and folders on the system clipboard, as paths. */
export function clipboardFiles(): Promise<string[]> {
  return invoke<string[]>("clipboard_files").catch((): string[] => []);
}

/** Paste what the app reads from the clipboard itself: copied image files
 * are imported, other files and folders paste as their paths, then (with
 * `withText`) comes the clipboard's text, and a bitmap is saved as a PNG.
 * As plain text, files always paste as paths and bitmaps are left out. */
export async function pasteFromSystem(doc: Doc, plain: boolean, withText = false) {
  const insert = (text: string) =>
    doc.view.dispatch(doc.view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });
  const paths = await clipboardFiles();
  if (!plain && paths.length && paths.every((p) => IMAGE_EXT.test(p))) return insertImageFiles(doc, paths);
  if (paths.length) return insert(paths.join("\n"));
  if (withText) {
    const text = await invoke<string>("clipboard_text").catch(() => "");
    if (text) return insert(text);
  }
  if (!plain) await pasteClipboardImage(doc);
}

let plainPasteRequested = false;
/** The next paste event should insert plain text only. */
export function requestPlainPaste() {
  plainPasteRequested = true;
  setTimeout(() => (plainPasteRequested = false), 500);
}
