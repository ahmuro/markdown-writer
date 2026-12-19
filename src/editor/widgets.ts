import { Facet } from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";
import { renderMath } from "../render/math";
import { cachedMermaid, renderMermaid, type MermaidTheme } from "../render/mermaid";
import { fixImages, lineBreaks, renderMarkdown, wrapTables } from "../render/markdown";
import { resolveImageSrc } from "../app/path";
import { hasMod } from "../app/platform";
import { calloutMarkerHtml, type CalloutType } from "../render/callouts";
import { renderProperties, splitFrontmatter } from "../render/frontmatter";

/** Move the cursor to `pos` and focus, used when clicking rendered blocks. */
/**
 * Moves the cursor into a rendered block, which then shows its source. With
 * `clientY` (where the click was), the cursor's line is kept at that height:
 * the source can be much shorter or taller than the rendering, and a click
 * low in a long table would otherwise leave the source off screen.
 */
function activate(view: EditorView, pos: number, clientY?: number) {
  const anchor = Math.max(0, Math.min(pos, view.state.doc.length));
  const top = view.scrollDOM.getBoundingClientRect().top;
  const half = view.defaultLineHeight / 2;
  const effects =
    clientY === undefined ? [] : [EditorView.scrollIntoView(anchor, { y: "start", yMargin: Math.max(0, clientY - top - half) })];
  view.dispatch({ selection: { anchor }, effects, scrollIntoView: false });
  view.focus();
}

/** For blocks whose first line is only a fence (`$$`, ```mermaid), target the first content line. */
function contentStart(view: EditorView, from: number): number {
  const doc = view.state.doc;
  const line = doc.lineAt(from);
  const text = line.text.trim();
  if ((text === "$$" || text.startsWith("```") || text.startsWith("~~~")) && line.number < doc.lines) {
    return doc.line(line.number + 1).to;
  }
  return Math.min(from + 2, line.to);
}

// ── HTML entities ────────────────────────────────────────────────────────

/** The character an entity such as `&mdash;` stands for. */
export class EntityWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: EntityWidget) {
    return other.text === this.text;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-entity";
    el.textContent = this.text;
    return el;
  }
}

// ── Inline math ──────────────────────────────────────────────────────────

export class InlineMathWidget extends WidgetType {
  constructor(readonly tex: string) {
    super();
  }
  eq(other: InlineMathWidget) {
    return other.tex === this.tex;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-math-inline";
    el.innerHTML = renderMath(this.tex, false);
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

// ── Block math ───────────────────────────────────────────────────────────

export class MathBlockWidget extends WidgetType {
  constructor(readonly tex: string, readonly preview: boolean) {
    super();
  }
  eq(other: MathBlockWidget) {
    return other.tex === this.tex && other.preview === this.preview;
  }
  toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = this.preview ? "cm-math-block cm-block-preview" : "cm-math-block";
    el.innerHTML = renderMath(this.tex.trim(), true);
    if (!this.preview) {
      el.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        activate(view, contentStart(view, view.posAtDOM(el)));
      });
    }
    return el;
  }
  updateDOM(dom: HTMLElement) {
    dom.innerHTML = renderMath(this.tex.trim(), true);
    return true;
  }
  get estimatedHeight() {
    return 60;
  }
  ignoreEvent() {
    return true;
  }
}

// ── Mermaid ──────────────────────────────────────────────────────────────

const mermaidTimers = new WeakMap<HTMLElement, number>();

export class MermaidWidget extends WidgetType {
  constructor(readonly src: string, readonly theme: MermaidTheme, readonly preview: boolean) {
    super();
  }
  eq(other: MermaidWidget) {
    return other.src === this.src && other.theme === this.theme && other.preview === this.preview;
  }
  toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = this.preview ? "cm-mermaid cm-block-preview" : "cm-mermaid";
    const svg = document.createElement("div");
    svg.className = "cm-mermaid-svg";
    el.appendChild(svg);
    if (!this.preview) {
      el.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        activate(view, contentStart(view, view.posAtDOM(el)));
      });
    }
    this.paint(el, view);
    return el;
  }
  updateDOM(dom: HTMLElement, view: EditorView) {
    if (!dom.classList.contains("cm-mermaid")) return false;
    this.paint(dom, view);
    return true;
  }
  private paint(el: HTMLElement, view: EditorView) {
    const target = el.querySelector<HTMLElement>(".cm-mermaid-svg")!;
    const cached = cachedMermaid(this.src, this.theme);
    el.dataset.src = this.src;
    if (cached) {
      target.innerHTML = cached;
      el.querySelector(".cm-mermaid-error")?.remove();
      return;
    }
    if (!target.innerHTML) target.innerHTML = `<div class="cm-mermaid-loading">Rendering diagram…</div>`;
    const src = this.src;
    // Debounce re-renders while the diagram source is being edited.
    const pending = mermaidTimers.get(el);
    if (pending) clearTimeout(pending);
    const delay = this.preview && target.querySelector("svg") ? 300 : 0;
    mermaidTimers.set(el, window.setTimeout(() => this.render(el, target, src, view), delay));
  }
  private render(el: HTMLElement, target: HTMLElement, src: string, view: EditorView) {
    mermaidTimers.delete(el);
    if (el.dataset.src !== src) return;
    renderMermaid(src, this.theme).then(
      (out) => {
        if (el.dataset.src !== src) return; // superseded by a newer edit
        target.innerHTML = out;
        el.querySelector(".cm-mermaid-error")?.remove();
        view.requestMeasure();
      },
      (err: Error) => {
        if (el.dataset.src !== src) return;
        let box = el.querySelector<HTMLElement>(".cm-mermaid-error");
        if (!box) {
          box = document.createElement("pre");
          box.className = "cm-mermaid-error";
          el.appendChild(box);
        }
        box.textContent = err.message;
        target.querySelector(".cm-mermaid-loading")?.remove();
        view.requestMeasure();
      },
    );
  }
  get estimatedHeight() {
    return 240;
  }
  ignoreEvent() {
    return true;
  }
}

// ── Rendered markdown blocks: tables and raw HTML ───────────────────────

/** Byte offset inside a pipe-table source for a given row/column. */
function tableCellOffset(src: string, row: number, col: number): number {
  const lines = src.split("\n");
  const lineIdx = row === 0 ? 0 : row + 1; // skip the delimiter row
  let offset = 0;
  for (let i = 0; i < lineIdx && i < lines.length; i++) offset += lines[i].length + 1;
  const line = lines[Math.min(lineIdx, lines.length - 1)] ?? "";
  let i = 0;
  const lead = /^[\s>]*\|?/.exec(line)![0].length;
  i = lead;
  let c = 0;
  while (c < col && i < line.length) {
    if (line[i] === "\\") i++;
    else if (line[i] === "|") c++;
    i++;
  }
  while (line[i] === " ") i++;
  return offset + Math.min(i, line.length);
}

/**
 * Source offset for a click inside a rendered callout: the clicked text is
 * looked up in the source, so the cursor lands near where the user clicked.
 */
function calloutClickOffset(src: string, e: MouseEvent, block: HTMLElement): number {
  const firstLineEnd = src.indexOf("\n") < 0 ? src.length : src.indexOf("\n");
  const target = e.target as HTMLElement;
  if (target.closest(".callout-title") || firstLineEnd === src.length) return firstLineEnd;
  const bodyStart = firstLineEnd + 1;
  const range = document.caretRangeFromPoint?.(e.clientX, e.clientY);
  const node = range?.startContainer;
  if (node && node.nodeType === Node.TEXT_NODE && block.contains(node)) {
    const text = (node as Text).data;
    const off = range!.startOffset;
    for (const len of [24, 12, 6]) {
      const a = Math.max(0, off - len);
      const snippet = text.slice(a, Math.min(text.length, off + len));
      if (snippet.trim().length < 3) continue;
      const idx = src.indexOf(snippet, bodyStart);
      if (idx >= 0) return idx + (off - a);
    }
  }
  return bodyStart + /^[ \t>]*/.exec(src.slice(bodyStart))![0].length;
}

/** Drop the container prefix (list indent, outer `>`) from continuation lines. */
/** Removes a nested block's indentation (or `>` marks) from its lines. */
function stripPrefix(src: string, col: number, firstLine: boolean): string {
  if (!col) return src;
  return src
    .split("\n")
    .map((line, i) => (i === 0 && !firstLine ? line : line.slice(Math.min(col, /^[ \t>]*/.exec(line)![0].length))))
    .join("\n");
}

/** How the editor opens a link (the same as ⌘/Ctrl+click in the text). */
export const openLinkFacet = Facet.define<(href: string) => void, ((href: string) => void) | null>({
  combine: (v) => (v.length ? v[v.length - 1] : null),
});

/**
 * Links inside a rendered block: ⌘/Ctrl+click opens them like any other
 * link, and the web view never follows one itself, which would navigate the
 * app's own window away. Returns true when the mousedown was a link click.
 */
function linkMousedown(view: EditorView, e: MouseEvent): boolean {
  const link = (e.target as HTMLElement).closest("a[href]");
  if (!link || !hasMod(e)) return false;
  e.preventDefault();
  view.state.facet(openLinkFacet)?.(link.getAttribute("href")!);
  return true;
}

function keepLinksInApp(el: HTMLElement) {
  el.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("a[href]")) e.preventDefault();
  });
}

export class RenderedBlockWidget extends WidgetType {
  /**
   * `col` is the block's column, when it is nested inside a list or quote.
   * Callouts start at their first `>`; tables and HTML cover whole lines,
   * so their first line carries the indentation too. `indent` (CSS length)
   * lines a nested block up with the list text around it.
   */
  constructor(
    readonly src: string,
    readonly kind: "table" | "html" | "callout",
    readonly docPath: string | null,
    readonly col = 0,
    readonly indent = "",
    // Rendered with this line-break rule; a change re-renders the block.
    readonly breaks = lineBreaks(),
  ) {
    super();
  }
  eq(other: RenderedBlockWidget) {
    return (
      other.src === this.src &&
      other.breaks === this.breaks &&
      other.kind === this.kind &&
      other.docPath === this.docPath &&
      other.col === this.col &&
      other.indent === this.indent
    );
  }
  toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = `cm-rendered-block cm-rendered-${this.kind} markdown-rendered`;
    if (this.col) el.classList.add("cm-rendered-nested");
    if (this.indent) el.style.marginLeft = this.indent;
    this.fill(el, view);
    // Folding a callout changes the block's height.
    el.addEventListener("toggle", () => view.requestMeasure(), true);
    keepLinksInApp(el);
    el.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement;
      if (linkMousedown(view, e)) return;
      // Dragging a wide table's own scrollbar scrolls it.
      const wrap = target.closest<HTMLElement>(".table-wrap");
      if (wrap && e.clientY > wrap.getBoundingClientRect().top + wrap.clientHeight) return;
      e.preventDefault();
      // A foldable callout's or <details> block's title opens and closes it
      // (the click event does that).
      if (target.closest("summary")) return;
      const from = view.posAtDOM(el);
      let pos = from;
      if (this.kind === "callout") {
        pos = from + calloutClickOffset(this.src, e, el);
      } else if (this.kind === "table") {
        const cell = target.closest("td, th") as HTMLTableCellElement | null;
        const tr = cell?.parentElement as HTMLTableRowElement | null;
        if (cell && tr) {
          const table = tr.closest("table")!;
          const rows = Array.from(table.rows);
          pos = from + tableCellOffset(this.src, rows.indexOf(tr), cell.cellIndex);
        }
      }
      activate(view, pos, e.clientY);
    });
    return el;
  }
  updateDOM(dom: HTMLElement, view: EditorView) {
    if (!dom.classList.contains(`cm-rendered-${this.kind}`)) return false;
    dom.classList.toggle("cm-rendered-nested", this.col > 0);
    dom.style.marginLeft = this.indent;
    this.fill(dom, view);
    return true;
  }
  private fill(el: HTMLElement, view: EditorView) {
    el.innerHTML = renderMarkdown(stripPrefix(this.src, this.col, this.kind !== "callout"));
    wrapTables(el);
    fixImages(el, this.docPath);
    el.querySelectorAll("img").forEach((img) => img.addEventListener("load", () => view.requestMeasure()));
  }
  get estimatedHeight() {
    return this.src.split("\n").length * 28;
  }
  ignoreEvent(e: Event) {
    return e.type === "mousedown";
  }
}

/** Locate the clicked cell of a rendered table, for the context menu. */
export function tableCellAt(target: HTMLElement, view: EditorView): number | null {
  const block = target.closest<HTMLElement>(".cm-rendered-table");
  const cell = target.closest("td, th") as HTMLTableCellElement | null;
  if (!block || !cell) return null;
  const tr = cell.parentElement as HTMLTableRowElement;
  const rows = Array.from(tr.closest("table")!.rows);
  const from = view.posAtDOM(block);
  const line = view.state.doc.lineAt(from);
  const end = findTableEnd(view, line.number);
  const src = view.state.sliceDoc(from, end);
  return from + tableCellOffset(src, rows.indexOf(tr), cell.cellIndex);
}

function findTableEnd(view: EditorView, startLine: number): number {
  const doc = view.state.doc;
  let n = startLine;
  while (n < doc.lines && doc.line(n + 1).text.includes("|")) n++;
  return doc.line(n).to;
}

// ── Front matter ─────────────────────────────────────────────────────────

/** The properties panel standing in for the YAML block; click to edit it. */
export class PropertiesWidget extends WidgetType {
  constructor(readonly src: string) {
    super();
  }
  eq(other: PropertiesWidget) {
    return other.src === this.src;
  }
  toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = "cm-properties";
    const fm = splitFrontmatter(this.src);
    el.innerHTML = fm ? renderProperties(fm) : "";
    keepLinksInApp(el);
    el.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if (linkMousedown(view, e)) return;
      e.preventDefault();
      // Land on the clicked property's line, or the first one.
      const row = (e.target as HTMLElement).closest(".property");
      const rows = Array.from(el.querySelectorAll(".property"));
      const key = row?.querySelector(".property-key span")?.textContent ?? null;
      const doc = view.state.doc;
      const from = view.posAtDOM(el);
      const first = doc.lineAt(from).number + 1;
      let target = doc.line(Math.min(first, doc.lines)).to;
      if (key !== null && rows.includes(row!)) {
        for (let n = first; n < doc.lines; n++) {
          const line = doc.line(n);
          if (line.text.startsWith(key + ":") || line.text.startsWith(`"${key}":`)) {
            target = line.to;
            break;
          }
        }
      }
      activate(view, target);
    });
    return el;
  }
  ignoreEvent(e: Event) {
    return e.type === "mousedown";
  }
}

// ── Callouts ─────────────────────────────────────────────────────────────

/** Icon (and default title) replacing `[!type]` on a revealed callout. */
export class CalloutMarkerWidget extends WidgetType {
  constructor(readonly type: CalloutType, readonly title: string | null) {
    super();
  }
  eq(other: CalloutMarkerWidget) {
    return other.type === this.type && other.title === this.title;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-callout-marker";
    el.innerHTML = calloutMarkerHtml(this.type, this.title);
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

// ── Images ───────────────────────────────────────────────────────────────

export class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly width: number | null,
    readonly docPath: string | null,
  ) {
    super();
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt && other.width === this.width && other.docPath === this.docPath;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = "cm-image";
    const img = document.createElement("img");
    img.alt = this.alt;
    img.draggable = false;
    if (this.width) img.style.width = `${this.width}px`;
    img.addEventListener("load", () => view.requestMeasure());
    img.addEventListener("error", () => {
      wrap.classList.add("cm-image-broken");
      wrap.textContent = `Image not found: ${this.src}`;
      view.requestMeasure();
    });
    img.src = resolveImageSrc(this.src, this.docPath);
    wrap.appendChild(img);
    return wrap;
  }
  get estimatedHeight() {
    return 200;
  }
  ignoreEvent() {
    return false;
  }
}

// ── Lists ────────────────────────────────────────────────────────────────

export class BulletWidget extends WidgetType {
  constructor(readonly depth: number) {
    super();
  }
  eq(other: BulletWidget) {
    return other.depth === this.depth;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = `cm-bullet cm-bullet-${Math.min(this.depth, 3)}`;
    el.setAttribute("aria-hidden", "true");
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

export class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = "cm-task";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.checked;
    box.tabIndex = -1;
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(wrap);
      const line = view.state.doc.lineAt(pos);
      const rel = line.text.indexOf("[", pos - line.from);
      if (rel < 0) return;
      const at = line.from + rel + 1;
      const cur = view.state.sliceDoc(at, at + 1);
      view.dispatch({
        changes: { from: at, to: at + 1, insert: cur === " " ? "x" : " " },
        userEvent: "input.toggle-task",
      });
    });
    wrap.appendChild(box);
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

export class IndentWidget extends WidgetType {
  constructor(readonly levels: number) {
    super();
  }
  eq(other: IndentWidget) {
    return other.levels === this.levels;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-list-indent";
    for (let i = 0; i < this.levels; i++) {
      const g = document.createElement("span");
      g.className = "cm-indent-guide";
      el.appendChild(g);
    }
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

// ── Misc ─────────────────────────────────────────────────────────────────

export class HrWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-hr";
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

export class CodeHeaderWidget extends WidgetType {
  constructor(readonly lang: string) {
    super();
  }
  eq(other: CodeHeaderWidget) {
    return other.lang === this.lang;
  }
  toDOM(view: EditorView) {
    const el = document.createElement("span");
    el.className = "cm-code-header";
    const label = document.createElement("span");
    label.className = "cm-code-lang";
    label.textContent = this.lang;
    const copy = document.createElement("button");
    copy.className = "cm-code-copy";
    copy.textContent = "Copy";
    copy.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = view.posAtDOM(el);
      const doc = view.state.doc;
      const start = doc.lineAt(pos);
      const lines: string[] = [];
      for (let n = start.number + 1; n <= doc.lines; n++) {
        const text = doc.line(n).text;
        if (/^\s*(```|~~~)/.test(text)) break;
        lines.push(text);
      }
      navigator.clipboard.writeText(lines.join("\n")).then(() => {
        copy.textContent = "Copied";
        setTimeout(() => (copy.textContent = "Copy"), 1200);
      });
    });
    el.append(label, copy);
    return el;
  }
  ignoreEvent() {
    return true;
  }
}
