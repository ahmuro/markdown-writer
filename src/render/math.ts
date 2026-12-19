import katex from "katex";
// \ce{…} and \pu{…} for chemistry, as in Obsidian.
import "katex/contrib/mhchem";
import { LruMap } from "../app/lru";

// Least recently used formulas go first, so a document with more formulas
// than this doesn't re-render all of them over and over.
const cache = new LruMap<string, string>(2000);

/** Render TeX to HTML. Errors are rendered inline instead of thrown. */
export function renderMath(tex: string, display: boolean): string {
  const key = (display ? "D" : "I") + tex;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let html: string;
  try {
    html = katex.renderToString(tex, {
      displayMode: display,
      throwOnError: true,
      output: "html",
      strict: "ignore",
      trust: false,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message.replace(/^KaTeX parse error: /, "") : String(err);
    html = `<span class="math-error" title="${escapeHtml(msg)}">${escapeHtml(tex || "(empty)")}</span>`;
  }
  cache.set(key, html);
  return html;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
