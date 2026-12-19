import { invoke } from "@tauri-apps/api/core";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { openPath } from "@tauri-apps/plugin-opener";
import { renderDocument, waitForImages } from "../render/markdown";
import { confirmReplace, pdfOptionsDialog, showError, toast } from "./modal";
import { basename, dirname, joinPath, stripExt } from "./path";
import { isMac } from "./platform";
import { MARGINS_MM, settings, updateSettings, type PdfSettings } from "./settings";
import type { Doc } from "./workspace";

let busy = false;

/** Paper sizes in millimetres (portrait). */
const PAPER_MM: Record<PdfSettings["paper"], [number, number]> = {
  iso_a4: [210, 297],
  na_letter: [215.9, 279.4],
  na_legal: [215.9, 355.6],
  iso_a5: [148, 210],
  iso_a3: [297, 420],
};

/**
 * Height ÷ width of a page's printable area. WebKit scales the print layout
 * to the page width, so "a page tall" is this ratio times the content width.
 */
function pageRatio(opts: PdfSettings): number {
  const [pw, ph] = PAPER_MM[opts.paper];
  const [w, h] = opts.landscape ? [ph, pw] : [pw, ph];
  const [top, right, bottom, left] = MARGINS_MM[opts.margin];
  return (h - top - bottom) / (w - left - right);
}

/**
 * Wide tables shrink to fit the page. Cells wrap between words, and a table
 * still too wide is scaled down (or, past a point, its words break too).
 * Anything wider than the page would otherwise make WebKit shrink every
 * page of the document. Measured offscreen at WebKit's print layout width:
 * the printable width in points, taken as CSS pixels, times its shrink
 * factor of 1.25.
 */
function fitTables(root: HTMLElement, opts: PdfSettings) {
  const tables = Array.from(root.querySelectorAll<HTMLTableElement>(".table-fit > table"));
  if (!tables.length) return;
  const [pw, ph] = PAPER_MM[opts.paper];
  const [, right, , left] = MARGINS_MM[opts.margin];
  const width = (((opts.landscape ? ph : pw) - left - right) / 25.4) * 72 * 1.25;
  const measuring: Record<string, string> = {
    display: "block",
    position: "fixed",
    left: "-100000px",
    top: "0",
    width: `${width}px`,
    visibility: "hidden",
  };
  for (const [k, v] of Object.entries(measuring)) root.style.setProperty(k, v);
  try {
    for (const table of tables) {
      const room = table.closest(".table-wrap")!.clientWidth;
      let w = table.getBoundingClientRect().width;
      if (w <= room + 0.5) continue;
      if (room / w < 0.6) {
        table.classList.add("print-squeeze");
        w = table.getBoundingClientRect().width;
      }
      if (w > room + 0.5) table.style.zoom = String(Math.max(0.4, Math.floor((room / w) * 1000) / 1000));
    }
  } finally {
    for (const k of Object.keys(measuring)) root.style.removeProperty(k);
  }
}

export async function exportPdf(doc: Doc) {
  if (busy) return;
  const opts = await pdfOptionsDialog(settings.pdf);
  if (!opts) return;
  updateSettings({ pdf: opts });
  if (isMac) return void printOnMac(doc, opts).catch(showError);

  const base = doc.path ? stripExt(basename(doc.path)) : doc.name;
  const dir = doc.path ? dirname(doc.path) : settings.recent[0] ? dirname(settings.recent[0]) : undefined;
  let path = await saveDialog({
    defaultPath: dir ? joinPath(dir, base + ".pdf") : base + ".pdf",
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  if (!path) return;
  if (!/\.pdf$/i.test(path)) {
    path += ".pdf";
    if ((await invoke<boolean>("file_exists", { path })) && !(await confirmReplace(basename(path)))) return;
  }

  try {
    await exportPdfTo(doc, path, opts);
    toast(`Exported ${basename(path)}`, { action: { label: "Open", run: () => void openPath(path!).catch(showError) } });
  } catch (err) {
    showError(err);
  }
}

/** Lays the document out in the (print-only) print container. */
async function preparePrint(root: HTMLElement, doc: Doc, opts: PdfSettings) {
  root.className = "markdown-rendered print-doc";
  // Tall diagrams and images scale to fit a page instead of being cut off.
  root.style.setProperty("--page-ratio", pageRatio(opts).toFixed(4));
  await renderDocument(root, doc.text, { docPath: doc.path, mermaidTheme: "default", frontmatter: "hide" });
  // Paper can't be clicked: print folded callouts open.
  root.querySelectorAll("details").forEach((d) => (d.open = true));
  await document.fonts.ready;
  await waitForImages(root);
  fitTables(root, opts);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}

const printOptions = (path: string, opts: PdfSettings) => ({
  path,
  paper: opts.paper,
  landscape: opts.landscape,
  margins: MARGINS_MM[opts.margin],
  pageNumbers: opts.pageNumbers,
});

/** Render the document into the print container and write it to `path`. */
export async function exportPdfTo(doc: Doc, path: string, opts: PdfSettings) {
  if (busy) throw new Error("An export is already running");
  busy = true;
  const root = document.getElementById("print-root")!;
  try {
    await preparePrint(root, doc, opts);
    await invoke("export_pdf", { options: printOptions(path, opts) });
  } finally {
    root.replaceChildren();
    root.className = "";
    busy = false;
  }
}

/**
 * macOS has no dialog-free export yet (see pdf.rs), so this opens the print
 * panel, set up with the chosen paper, orientation and margins; its PDF
 * button saves the file. The panel returns at once and prints later, so the
 * page stays in the print container (hidden on screen) until the next export.
 */
async function printOnMac(doc: Doc, opts: PdfSettings) {
  busy = true;
  try {
    await preparePrint(document.getElementById("print-root")!, doc, opts);
    const title = doc.path ? stripExt(basename(doc.path)) : doc.name;
    await invoke("export_pdf", { options: { ...printOptions("", opts), title } });
  } finally {
    busy = false;
  }
}
