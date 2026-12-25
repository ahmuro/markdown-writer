// Markdown → HTML for the reading view, PDF export, and rendered table/HTML
// blocks inside the editor.
import MarkdownIt from "markdown-it";
import type { StateCore } from "markdown-it";
import katex from "katex";
import katexPlugin from "@vscode/markdown-it-katex";
import markPlugin from "markdown-it-mark";
import taskLists from "markdown-it-task-lists";
import footnote from "markdown-it-footnote";
import hljs from "highlight.js/lib/common";
import DOMPurify from "dompurify";
import { escapeHtml } from "./math";
import { renderMermaid, type MermaidTheme } from "./mermaid";
import { calloutPlugin } from "./callouts";
import { renderProperties, splitFrontmatter } from "./frontmatter";
import { resolveImageSrc } from "../app/path";
import { findAnchor, ID_PREFIX, uniqueSlugs } from "./slug";

// Some markdown-it plugins are CommonJS; normalise their default export.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Plugin = (md: InstanceType<typeof MarkdownIt>, ...params: any[]) => void;
function cjs(mod: unknown): Plugin {
  return typeof mod === "function" ? (mod as Plugin) : (mod as { default: Plugin }).default;
}

function highlight(code: string, lang: string): string {
  const language = lang && hljs.getLanguage(lang) ? lang : null;
  const body = language
    ? hljs.highlight(code, { language, ignoreIllegals: true }).value
    : escapeHtml(code);
  const label = lang ? `<span class="code-lang">${escapeHtml(lang)}</span>` : "";
  return `<pre class="code-block">${label}<code class="hljs${language ? " language-" + language : ""}">${body}</code></pre>`;
}

/** Puts a formula's source on its outer element, so copying from the
 * reading view can give the LaTeX rather than the rendered glyphs. */
function withTex(html: string, tex: string): string {
  return html.replace(/^<(\w+)/, `<$1 data-tex="${escapeHtml(tex.trim())}"`);
}

/** GitHub-style ids on headings, so `#heading` links have a target. */
function headingIds(state: StateCore) {
  const headings = state.tokens.flatMap((t, i) => (t.type === "heading_open" ? [i] : []));
  const texts = headings.map((i) =>
    (state.tokens[i + 1]?.children ?? [])
      .filter((c) => c.type === "text" || c.type === "code_inline" || c.type.startsWith("math"))
      .map((c) => c.content)
      .join(""),
  );
  uniqueSlugs(texts).forEach((slug, n) => {
    if (slug) state.tokens[headings[n]].attrSet("id", slug);
  });
}

function createRenderer(breaks: boolean) {
  const md = new MarkdownIt({ html: true, linkify: true, breaks, highlight });
  md.use(cjs(katexPlugin), {
    katex,
    throwOnError: false,
    enableFencedBlocks: true,
    output: "html",
    strict: "ignore",
  });
  for (const rule of ["math_inline", "math_inline_block", "math_inline_bare_block", "math_block"]) {
    const render = md.renderer.rules[rule];
    if (render) md.renderer.rules[rule] = (tokens, idx, ...rest) => withTex(render(tokens, idx, ...rest), tokens[idx].content);
  }
  md.use(cjs(markPlugin));
  md.use(cjs(taskLists), { enabled: false, label: true });
  md.use(cjs(footnote));
  md.use(calloutPlugin);
  md.core.ruler.push("heading_ids", headingIds);

  const defaultFence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const lang = token.info.trim().split(/\s+/)[0]?.toLowerCase();
    if (lang === "mermaid") {
      // Sources stay out of the HTML: the sanitizer strips attributes
      // containing "-->", which every flowchart has.
      const list = (env as { mermaid?: string[] } | undefined)?.mermaid;
      if (!list) return defaultFence(tokens, idx, options, env, self);
      list.push(token.content);
      return `<div class="mermaid-diagram" data-mermaid-index="${list.length - 1}"></div>\n`;
    }
    if (lang === "math") return withTex(defaultFence(tokens, idx, options, env, self), token.content);
    return defaultFence(tokens, idx, options, env, self);
  };

  // Obsidian-style sizing: ![alt|300](src) or ![alt|300x200](src)
  const defaultImage = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const alt = token.content;
    const m = /^(.*?)\|\s*(\d+)(?:\s*x\s*(\d+))?\s*$/.exec(alt);
    if (m) {
      token.content = m[1];
      token.children = [];
      token.attrSet("width", m[2]);
      if (m[3]) token.attrSet("height", m[3]);
      token.attrSet("alt", m[1]);
    }
    return defaultImage(tokens, idx, options, env, self);
  };
  return md;
}

let breaksSetting = true;
let md = createRenderer(breaksSetting);

export function lineBreaks() {
  return breaksSetting;
}

/** Single newlines render as line breaks unless strict line breaks are on. */
export function setLineBreaks(breaks: boolean) {
  if (breaks !== breaksSetting) {
    breaksSetting = breaks;
    md = createRenderer(breaks);
  }
}

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A" && node.getAttribute("href")) {
    node.setAttribute("rel", "noopener noreferrer");
  }
  // Ids from documents get ID_PREFIX, so an SVG's references to its own
  // gradients, clip paths and <use> targets are updated to match.
  if (node.namespaceURI === "http://www.w3.org/2000/svg") {
    for (const attr of Array.from(node.attributes)) {
      let v = attr.value.replace(/url\(\s*(['"]?)#(?!user-content-)/g, `url($1#${ID_PREFIX}`);
      if (attr.localName === "href" && v.startsWith("#") && !v.startsWith("#" + ID_PREFIX)) v = "#" + ID_PREFIX + v.slice(1);
      if (v !== attr.value) attr.value = v;
    }
  }
});

export function sanitize(html: string): string {
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true, svg: true, mathMl: true },
    FORBID_TAGS: ["style", "script", "iframe", "object", "embed", "form"],
    ADD_ATTR: ["target"],
    // A popover or modal dialog, which a button can open without scripts,
    // covers the whole window. Other styling can't leave the document's own
    // pane (`contain: paint` on .reading-view and .cm-scroller), so `style`
    // is allowed; formulas and table alignment need it.
    FORBID_ATTR: ["popover", "popovertarget", "popovertargetaction", "command", "commandfor"],
    // id="outline" in a document must not stand in for the app's #outline.
    SANITIZE_NAMED_PROPS: true,
  });
}

export function renderMarkdown(src: string): string {
  return sanitize(md.render(src));
}

export interface RenderContext {
  docPath: string | null;
  mermaidTheme: MermaidTheme;
  /** Front matter: a small properties header (reading view) or nothing (PDF). */
  frontmatter?: "properties" | "hide";
}

/** Wraps each table in a scroll box. Wide tables then extend into the
 * margins and, past the window edge, scroll on their own (see
 * rendered.css). Raw HTML tables are included, which is why this works on
 * the DOM rather than in markdown-it. */
export function wrapTables(root: ParentNode) {
  root.querySelectorAll("table").forEach((table) => {
    if (table.parentElement?.classList.contains("table-fit") || table.parentElement?.closest("table")) return;
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    const fit = document.createElement("div");
    fit.className = "table-fit";
    table.replaceWith(wrap);
    wrap.append(fit);
    fit.append(table);
  });
}

/** Point local image references at the asset protocol. */
export function fixImages(root: ParentNode, docPath: string | null) {
  root.querySelectorAll<HTMLImageElement>("img[src]").forEach((img) => {
    const raw = img.getAttribute("src")!;
    img.dataset.src = raw;
    img.src = resolveImageSrc(raw, docPath);
    img.loading = "eager";
    img.decoding = "async";
  });
}

export async function renderMermaidIn(root: ParentNode, sources: string[], theme: MermaidTheme): Promise<void> {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>(".mermaid-diagram[data-mermaid-index]"));
  await Promise.all(
    blocks.map(async (el) => {
      const src = sources[Number(el.dataset.mermaidIndex)] ?? "";
      // Set here rather than in the HTML, which the sanitizer would mangle;
      // copying from the reading view uses it.
      el.dataset.mermaidSource = src;
      try {
        el.innerHTML = await renderMermaid(src, theme);
      } catch (err) {
        el.classList.add("mermaid-error");
        el.textContent = (err as Error).message;
      }
    }),
  );
}

export function waitForImages(root: ParentNode): Promise<void> {
  const imgs = Array.from(root.querySelectorAll("img"));
  return Promise.all(
    imgs.map((img) =>
      img.complete ? Promise.resolve() : img.decode().catch(() => undefined),
    ),
  ).then(() => undefined);
}

/** Render a full document into an element (reading view / print). */
export async function renderDocument(el: HTMLElement, src: string, ctx: RenderContext): Promise<void> {
  const env = { mermaid: [] as string[] };
  const fm = splitFrontmatter(src);
  const body = fm ? src.slice(fm.end) : src;
  const header = fm && ctx.frontmatter === "properties" ? renderProperties(fm, { compact: true }) : "";
  el.innerHTML = sanitize(header + md.render(body, env));
  // `#fragment` links point straight at the id they resolve to (so they
  // also work as links inside an exported PDF).
  for (const a of el.querySelectorAll('a[href^="#"]')) {
    const target = findAnchor(el, a.getAttribute("href")!);
    if (target) a.setAttribute("href", "#" + target.id);
  }
  wrapTables(el);
  fixImages(el, ctx.docPath);
  await renderMermaidIn(el, env.mermaid, ctx.mermaidTheme);
}
