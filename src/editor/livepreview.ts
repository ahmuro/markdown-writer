// Obsidian-style live preview: markdown syntax is hidden and rendered in
// place, and revealed again wherever the selection touches it.
//
// Inline decorations live in a ViewPlugin (visible ranges only). Block-level
// replacements (math, mermaid, tables, HTML) must come from a StateField
// because they span line breaks.
import { syntaxTree } from "@codemirror/language";
import { EditorState, Facet, StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode, SyntaxNodeRef } from "@lezer/common";
import { isMac } from "../app/platform";
import type { MermaidTheme } from "../render/mermaid";
import { defaultCalloutTitle, parseCalloutHeader } from "../render/callouts";
import {
  BulletWidget,
  CalloutMarkerWidget,
  CheckboxWidget,
  CodeHeaderWidget,
  EntityWidget,
  HrWidget,
  ImageWidget,
  IndentWidget,
  InlineMathWidget,
  MathBlockWidget,
  MermaidWidget,
  PropertiesWidget,
  RenderedBlockWidget,
} from "./widgets";

export const docPathFacet = Facet.define<string | null, string | null>({
  combine: (v) => (v.length ? v[v.length - 1] : null),
});
export const mermaidThemeFacet = Facet.define<MermaidTheme, MermaidTheme>({
  combine: (v) => (v.length ? v[v.length - 1] : "dark"),
});
/** Dispatch to force decorations to rebuild. */
export const refreshPreview = StateEffect.define<null>();

const hidden = Decoration.replace({});
/** Tooltip line on links. */
const OPEN_HINT = isMac ? "⌘-click to open" : "Ctrl+click to open";
const formatting = Decoration.mark({ class: "cm-formatting" });

function touches(state: EditorState, from: number, to: number): boolean {
  for (const r of state.selection.ranges) if (r.from <= to && r.to >= from) return true;
  return false;
}

function linesTouch(state: EditorState, from: number, to: number): boolean {
  return touches(state, state.doc.lineAt(from).from, state.doc.lineAt(to).to);
}

const LIST_TYPES = new Set(["BulletList", "OrderedList"]);
const INLINE_STYLES: Record<string, string> = {
  Emphasis: "cm-em",
  StrongEmphasis: "cm-strong",
  Strikethrough: "cm-strike",
  Highlight: "cm-highlight",
  InlineCode: "cm-inline-code",
};

/** Inline HTML elements shown with their formatting, by the class used. */
const INLINE_HTML: Record<string, string> = {
  kbd: "cm-html-kbd",
  mark: "cm-highlight",
  sub: "cm-html-sub",
  sup: "cm-html-sup",
  u: "cm-html-u",
  ins: "cm-html-u",
  del: "cm-strike",
  s: "cm-strike",
  strike: "cm-strike",
  small: "cm-html-small",
  b: "cm-strong",
  strong: "cm-strong",
  i: "cm-em",
  em: "cm-em",
  cite: "cm-em",
  var: "cm-em",
  abbr: "cm-html-abbr",
  code: "cm-inline-code",
  samp: "cm-inline-code",
};
/** Inline nodes an HTML tag can sit in, inside the same paragraph. */
const INLINE_PARENTS = new Set(["Emphasis", "StrongEmphasis", "Strikethrough", "Highlight", "Link"]);
const htmlInline = Decoration.mark({ class: "cm-html-inline" });

const entities = new Map<string, string>();
/** `&copy;` → "©"; empty if the browser doesn't know the entity. */
function decodeEntity(raw: string): string {
  let text = entities.get(raw);
  if (text === undefined) {
    const t = document.createElement("textarea");
    t.innerHTML = raw;
    // An entity is one or two characters. Anything longer means only a
    // prefix was decoded (`&notanentity;` → "¬anentity;"); markdown leaves
    // that as typed.
    text = t.value !== raw && [...t.value].length <= 2 ? t.value : "";
    entities.set(raw, text);
  }
  return text;
}

function listDepth(node: SyntaxNode): number {
  let depth = 0;
  for (let p: SyntaxNode | null = node.parent; p; p = p.parent) if (LIST_TYPES.has(p.name)) depth++;
  return depth;
}

function fenceInfo(state: EditorState, node: SyntaxNode): string {
  const info = node.getChild("CodeInfo");
  return info ? state.sliceDoc(info.from, info.to).trim().split(/\s+/)[0].toLowerCase() : "";
}

function codeText(state: EditorState, node: SyntaxNode): string {
  const text = node.getChild("CodeText");
  return text ? state.sliceDoc(text.from, text.to) : "";
}

function parseImage(state: EditorState, node: SyntaxNode) {
  const marks = node.getChildren("LinkMark");
  const url = node.getChild("URL");
  // marks: "![", "]", "(", ")"
  const altFrom = marks[0]?.to ?? node.from + 2;
  const altTo = marks[1]?.from ?? altFrom;
  let alt = state.sliceDoc(altFrom, altTo);
  let width: number | null = null;
  const m = /^(.*?)\|\s*(\d+)(?:\s*x\s*\d+)?\s*$/.exec(alt);
  if (m) {
    alt = m[1];
    width = parseInt(m[2], 10);
  }
  return { alt, width, src: url ? state.sliceDoc(url.from, url.to) : "" };
}

/** The callout header on a Blockquote's first line, in document offsets. */
function calloutAt(state: EditorState, node: SyntaxNode) {
  const mark = node.firstChild;
  if (!mark || mark.name !== "QuoteMark") return null;
  const line = state.doc.lineAt(node.from);
  let start = mark.to;
  while (start < line.to && /[ \t]/.test(state.sliceDoc(start, start + 1))) start++;
  const h = parseCalloutHeader(state.sliceDoc(start, line.to));
  if (!h) return null;
  return {
    ...h,
    markerFrom: start + h.markerFrom,
    markerTo: start + h.markerTo,
    titleFrom: start + h.titleFrom,
    lineTo: line.to,
  };
}

// ── Inline decorations ───────────────────────────────────────────────────

function buildInline(view: EditorView): DecorationSet {
  const { state } = view;
  const docPath = state.facet(docPathFacet);
  const out: Range<Decoration>[] = [];
  const tree = syntaxTree(state);
  const doc = state.doc;

  const hide = (a: number, b: number) => {
    if (b > a) out.push(hidden.range(a, b));
  };
  const lineDeco = (pos: number, cls: string, attrs?: Record<string, string>) =>
    out.push(Decoration.line({ class: cls, attributes: attrs }).range(doc.lineAt(pos).from));
  const eachLine = (from: number, to: number, fn: (lineFrom: number, idx: number, last: boolean) => void) => {
    const first = doc.lineAt(from).number;
    const last = doc.lineAt(to).number;
    for (let n = first; n <= last; n++) fn(doc.line(n).from, n - first, n === last);
  };
  // `[!type]` parses as a shortcut link; the callout owns that range.
  let calloutMarker: { from: number; to: number } | null = null;
  // Quote nesting per line (line start → depth), for one bar per level.
  const quoteDepth = new Map<number, number>();
  // Inline HTML tags, paired up after the walk.
  const htmlTags: { from: number; to: number; block: number }[] = [];

  const enter = (ref: SyntaxNodeRef): boolean | void => {
    const { name, from, to } = ref;
    const node = ref.node;

    // Headings
    if (name.startsWith("ATXHeading")) {
      lineDeco(from, `cm-heading cm-h${name.slice(10)}`);
      return;
    }
    if (name.startsWith("SetextHeading")) {
      const lvl = name.slice(13);
      const markLine = doc.lineAt(to).from;
      eachLine(from, to, (lf) => lineDeco(lf, lf === markLine ? "cm-setext-mark" : `cm-heading cm-h${lvl}`));
      return;
    }

    switch (name) {
      case "HeaderMark": {
        const parent = node.parent!;
        if (parent.name.startsWith("SetextHeading")) {
          out.push(formatting.range(from, to));
          return;
        }
        const line = doc.lineAt(from);
        if (touches(state, line.from, line.to)) {
          out.push(Decoration.mark({ class: "cm-formatting cm-formatting-header" }).range(from, to));
        } else if (!node.prevSibling) {
          hide(from, doc.sliceString(to, to + 1) === " " ? to + 1 : to); // "## "
        } else {
          hide(doc.sliceString(from - 1, from) === " " ? from - 1 : from, to); // closing " ##"
        }
        return;
      }

      case "Emphasis":
      case "StrongEmphasis":
      case "Strikethrough":
      case "Highlight":
      case "InlineCode":
        out.push(Decoration.mark({ class: INLINE_STYLES[name] }).range(from, to));
        return;

      case "EmphasisMark":
      case "StrikethroughMark":
      case "HighlightMark":
      case "CodeMark": {
        const parent = node.parent!;
        if (name === "CodeMark" && parent.name !== "InlineCode") return; // fences handled with FencedCode
        if (touches(state, parent.from, parent.to)) out.push(formatting.range(from, to));
        else hide(from, to);
        return;
      }

      case "Link": {
        if (calloutMarker && from >= calloutMarker.from && to <= calloutMarker.to) return false;
        const marks = node.getChildren("LinkMark");
        const url = node.getChild("URL");
        const href = url ? doc.sliceString(url.from, url.to) : "";
        if (marks.length < 2) return;
        const textFrom = marks[0].to;
        const textTo = marks[1].from;
        // Footnotes: [^1] references and "[^1]:" definitions
        if (!url && doc.sliceString(textFrom, textFrom + 1) === "^") {
          if (from === doc.lineAt(from).from && doc.sliceString(to, to + 1) === ":") {
            out.push(Decoration.mark({ class: "cm-footnote-def" }).range(from, to + 1));
          } else if (touches(state, from, to)) {
            out.push(formatting.range(from, to));
          } else {
            hide(from, textFrom + 1);
            hide(textTo, to);
            out.push(Decoration.mark({ class: "cm-footnote-ref" }).range(textFrom + 1, textTo));
          }
          return false;
        }
        if (touches(state, from, to)) {
          for (const m of marks) out.push(formatting.range(m.from, m.to));
          if (url) out.push(Decoration.mark({ class: "cm-url" }).range(url.from, url.to));
          const title = node.getChild("LinkTitle");
          if (title) out.push(formatting.range(title.from, title.to));
          const label = node.getChild("LinkLabel");
          if (label) out.push(formatting.range(label.from, label.to));
          if (textTo > textFrom) out.push(Decoration.mark({ class: "cm-link" }).range(textFrom, textTo));
        } else {
          hide(from, textFrom);
          hide(textTo, to);
          if (textTo > textFrom) {
            out.push(
              Decoration.mark({
                class: "cm-link",
                attributes: href ? { "data-href": href, title: `${href}\n${OPEN_HINT}` } : {},
              }).range(textFrom, textTo),
            );
          }
        }
        return; // descend for nested emphasis
      }

      case "Autolink": {
        const url = node.getChild("URL");
        if (!url) return false;
        const href = doc.sliceString(url.from, url.to);
        if (!touches(state, from, to)) {
          hide(from, url.from);
          hide(url.to, to);
        } else {
          out.push(formatting.range(from, url.from), formatting.range(url.to, to));
        }
        out.push(
          Decoration.mark({ class: "cm-link", attributes: { "data-href": href, title: `${href}\n${OPEN_HINT}` } }).range(url.from, url.to),
        );
        return false;
      }

      case "URL": {
        const parent = node.parent?.name;
        if (parent === "Link" || parent === "Image" || parent === "Autolink" || parent === "LinkReference") return;
        const href = doc.sliceString(from, to);
        out.push(
          Decoration.mark({
            class: "cm-link",
            attributes: { "data-href": /^www\./i.test(href) ? `https://${href}` : href, title: `${href}\n${OPEN_HINT}` },
          }).range(from, to),
        );
        return;
      }

      case "LinkMark":
      case "LinkTitle":
      case "LinkLabel":
        return;

      case "Image": {
        const { alt, width, src } = parseImage(state, node);
        if (!src) return false;
        const widget = new ImageWidget(src, alt, width, docPath);
        if (touches(state, from, to)) {
          out.push(Decoration.mark({ class: "cm-image-source" }).range(from, to));
          out.push(Decoration.widget({ widget, side: 1 }).range(to));
        } else {
          out.push(Decoration.replace({ widget }).range(from, to));
        }
        return false;
      }

      case "Blockquote": {
        const callout = calloutAt(state, node);
        if (!callout) {
          let depth = 1;
          for (let p = node.parent; p; p = p.parent) if (p.name === "Blockquote" && !calloutAt(state, p)) depth++;
          eachLine(from, to, (lf) => quoteDepth.set(lf, Math.max(quoteDepth.get(lf) ?? 0, depth)));
          return;
        }
        if (!linesTouch(state, from, to)) return false; // rendered by the block field
        eachLine(from, to, (lf, idx, last) => {
          let cls = "cm-callout";
          if (idx === 0) cls += " cm-callout-first";
          if (last) cls += " cm-callout-last";
          lineDeco(lf, cls, { "data-callout": callout.type });
        });
        calloutMarker = { from: callout.markerFrom, to: callout.markerTo };
        const head = doc.lineAt(from);
        if (touches(state, head.from, head.to)) {
          out.push(formatting.range(callout.markerFrom, callout.markerTo));
        } else {
          const widget = new CalloutMarkerWidget(callout.type, callout.title ? null : defaultCalloutTitle(callout.raw));
          out.push(Decoration.replace({ widget }).range(callout.markerFrom, callout.title ? callout.titleFrom : callout.lineTo));
        }
        if (callout.title) out.push(Decoration.mark({ class: "cm-callout-title" }).range(callout.titleFrom, callout.lineTo));
        return; // descend for quote marks and inline content
      }

      case "QuoteMark": {
        const line = doc.lineAt(from);
        if (touches(state, line.from, line.to)) {
          out.push(formatting.range(from, to));
        } else {
          hide(from, doc.sliceString(to, to + 1) === " " ? to + 1 : to);
        }
        return;
      }

      case "ListMark": {
        const item = node.parent!;
        const list = item.parent!;
        const depth = listDepth(item);
        const line = doc.lineAt(from);
        const ordered = list.name === "OrderedList";

        // Indentation guides replace leading whitespace on nested items.
        if (from > line.from && depth > 1 && /^\s+$/.test(doc.sliceString(line.from, from))) {
          out.push(Decoration.replace({ widget: new IndentWidget(depth - 1) }).range(line.from, from));
        }

        const task = item.getChild("Task");
        const taskMarker = task?.getChild("TaskMarker");
        const hasSpace = doc.sliceString(to, to + 1) === " ";
        let markerEm = ordered ? 0.62 * (to - from) + 0.45 : 1.4;

        if (taskMarker && taskMarker.from <= to + 2) {
          markerEm = 2.9;
          const checked = /x/i.test(doc.sliceString(taskMarker.from, taskMarker.to));
          if (checked && task) out.push(Decoration.mark({ class: "cm-task-done" }).range(taskMarker.to, task.to));
          if (!touches(state, from, taskMarker.to)) {
            const end = doc.sliceString(taskMarker.to, taskMarker.to + 1) === " " ? taskMarker.to + 1 : taskMarker.to;
            out.push(Decoration.replace({ widget: new CheckboxWidget(checked) }).range(from, end));
          } else {
            out.push(formatting.range(from, taskMarker.to));
          }
        } else if (ordered) {
          out.push(Decoration.mark({ class: "cm-list-number" }).range(from, to));
        } else if (!touches(state, from, to)) {
          out.push(Decoration.replace({ widget: new BulletWidget(depth) }).range(from, hasSpace ? to + 1 : to));
        } else {
          out.push(formatting.range(from, to));
        }

        const guides = depth > 1 && from > line.from ? (depth - 1) * 1.6 : 0;
        lineDeco(from, "cm-list-line", { style: `--hang: ${(guides + markerEm).toFixed(2)}em` });
        return;
      }

      case "TaskMarker":
        return;

      case "HorizontalRule": {
        const line = doc.lineAt(from);
        if (touches(state, line.from, line.to)) out.push(formatting.range(from, to));
        else out.push(Decoration.replace({ widget: new HrWidget() }).range(from, to));
        return false;
      }

      case "FencedCode": {
        const lang = fenceInfo(state, node);
        const revealed = linesTouch(state, from, to);
        if (lang === "mermaid" && !revealed) return false; // replaced by the block field
        const firstLine = doc.lineAt(from);
        const marks = node.getChildren("CodeMark");
        const close = marks.length >= 2 ? marks[marks.length - 1] : null;
        eachLine(from, to, (lf, idx, last) => {
          let cls = "cm-codeblock";
          if (idx === 0) cls += " cm-codeblock-begin";
          if (last && close) cls += " cm-codeblock-end";
          lineDeco(lf, cls);
        });
        if (revealed) {
          out.push(formatting.range(from, firstLine.to));
          if (close) out.push(formatting.range(close.from, close.to));
        } else {
          out.push(Decoration.replace({ widget: new CodeHeaderWidget(lang) }).range(from, firstLine.to));
          if (close) hide(close.from, close.to);
        }
        return false;
      }

      case "CodeBlock":
        eachLine(from, to, (lf) => lineDeco(lf, "cm-codeblock cm-codeblock-indented"));
        return false;

      case "InlineMath": {
        const marks = node.getChildren("InlineMathMark");
        if (marks.length < 2) return false;
        if (touches(state, from, to)) {
          out.push(Decoration.mark({ class: "cm-math-source" }).range(from, to));
        } else {
          const tex = doc.sliceString(marks[0].to, marks[1].from);
          out.push(Decoration.replace({ widget: new InlineMathWidget(tex) }).range(from, to));
        }
        return false;
      }

      case "Escape":
        if (!touches(state, from, to)) hide(from, from + 1);
        return false;

      case "HTMLTag": {
        let block = node.parent;
        while (block && INLINE_PARENTS.has(block.name)) block = block.parent;
        htmlTags.push({ from, to, block: block?.from ?? -1 });
        return false;
      }
      case "Entity": {
        const text = touches(state, from, to) ? "" : decodeEntity(doc.sliceString(from, to));
        if (text) out.push(Decoration.replace({ widget: new EntityWidget(text) }).range(from, to));
        return false;
      }
      case "Comment":
        out.push(Decoration.mark({ class: "cm-comment" }).range(from, to));
        return false;
      case "CommentBlock":
        eachLine(from, to, (lf) => lineDeco(lf, "cm-comment-block"));
        return false;
      case "LinkReference":
        eachLine(from, to, (lf) => lineDeco(lf, "cm-link-reference"));
        return false;

      case "Frontmatter": {
        if (!linesTouch(state, from, to)) return false; // the properties panel
        eachLine(from, to, (lf, idx, last) => {
          let cls = "cm-frontmatter";
          if (idx === 0) cls += " cm-frontmatter-first";
          if (last) cls += " cm-frontmatter-last";
          lineDeco(lf, cls);
          const line = doc.lineAt(lf);
          if (idx === 0 || last) {
            out.push(formatting.range(line.from, line.to));
            return;
          }
          const key = /^(\s*)([^\s:#][^:]*?)(\s*:)(?=\s|$)/.exec(line.text);
          if (key) out.push(Decoration.mark({ class: "cm-fm-key" }).range(line.from + key[1].length, line.from + key[0].length));
        });
        return false;
      }

      // Rendered by the block field.
      case "BlockMath":
      case "Table":
      case "HTMLBlock":
        return false;
    }
  };

  // One pass over the union of visible ranges, so blocks that straddle two
  // ranges aren't decorated twice.
  const ranges = view.visibleRanges;
  if (ranges.length) tree.iterate({ from: ranges[0].from, to: ranges[ranges.length - 1].to, enter });

  for (const [lf, depth] of quoteDepth) lineDeco(lf, "cm-blockquote", depth > 1 ? { style: `--quote-depth: ${depth}` } : undefined);

  // <kbd>…</kbd> and the like: the tags are hidden unless the cursor is on
  // them, and the text between is formatted. Unknown or unpaired tags stay
  // visible.
  const open: { name: string; from: number; to: number; block: number }[] = [];
  for (const tag of htmlTags) {
    const m = /^<(\/?)([a-zA-Z][\w-]*)[^>]*>$/.exec(doc.sliceString(tag.from, tag.to));
    const name = m?.[2].toLowerCase() ?? "";
    if (!m || !(name in INLINE_HTML)) {
      out.push(htmlInline.range(tag.from, tag.to));
    } else if (!m[1]) {
      open.push({ name, ...tag });
    } else {
      const i = open.findLastIndex((o) => o.name === name && o.block === tag.block);
      if (i < 0) {
        out.push(htmlInline.range(tag.from, tag.to));
        continue;
      }
      const [start] = open.splice(i, 1);
      if (tag.from > start.to) out.push(Decoration.mark({ class: INLINE_HTML[name] }).range(start.to, tag.from));
      if (touches(state, start.from, tag.to)) {
        out.push(htmlInline.range(start.from, start.to), htmlInline.range(tag.from, tag.to));
      } else {
        hide(start.from, start.to);
        hide(tag.from, tag.to);
      }
    }
  }
  for (const o of open) out.push(htmlInline.range(o.from, o.to));
  return Decoration.set(out, true);
}

const inlinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildInline(view);
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.selectionSet ||
        syntaxTree(u.startState) !== syntaxTree(u.state) ||
        u.startState.facet(docPathFacet) !== u.state.facet(docPathFacet) ||
        u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshPreview)))
      ) {
        this.decorations = buildInline(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

// ── Block decorations ────────────────────────────────────────────────────

const CONTAINERS = new Set(["Document", "BulletList", "OrderedList", "ListItem", "Blockquote"]);

/** Quote bars are this far apart (matches .cm-blockquote and the reading view). */
const QUOTE_STEP_PX = 21;

/**
 * Where content nested in lists and quotes starts, as a CSS length, so a
 * rendered table lines up with the list text around it. Mirrors the hanging
 * indent the ListMark decorations give list lines.
 */
function nestedIndent(state: EditorState, node: SyntaxNode): string {
  const items: SyntaxNode[] = [];
  let quotes = 0;
  for (let p = node.parent; p; p = p.parent) {
    if (p.name === "ListItem") items.push(p);
    else if (p.name === "Blockquote" && !calloutAt(state, p)) quotes++;
  }
  let em = 0;
  if (items.length) {
    const item = items[0];
    const mark = item.getChild("ListMark");
    const ordered = item.parent?.name === "OrderedList";
    const task = item.getChild("Task");
    em = (items.length - 1) * 1.6 + (task ? 2.9 : ordered && mark ? 0.62 * (mark.to - mark.from) + 0.45 : 1.4);
  }
  if (!em && !quotes) return "";
  return quotes ? `calc(${em.toFixed(2)}em + ${quotes * QUOTE_STEP_PX}px)` : `${em.toFixed(2)}em`;
}

/**
 * An HTML element opened in one HTML block can close in a later one, with
 * markdown in between (a blank line ends an HTML block):
 *
 *     <details>
 *     <summary>More</summary>
 *
 *     Some **markdown**.
 *
 *     </details>
 *
 * Returns where the element closes, so it renders as one block as in the
 * reading view, or `to` if it closes in the same block.
 */
function htmlGroupEnd(state: EditorState, node: SyntaxNode): number {
  const src = state.sliceDoc(node.from, node.to);
  const tag = /^\s*<([a-zA-Z][\w-]*)/.exec(src)?.[1]?.toLowerCase();
  if (!tag || VOID_TAGS.has(tag)) return node.to;
  const open = new RegExp(`<${tag}(?=[\\s/>])`, "gi");
  const close = new RegExp(`</${tag}\\s*>`, "gi");
  const balance = (text: string) => (text.match(open)?.length ?? 0) - (text.match(close)?.length ?? 0);
  if (balance(src) <= 0) return node.to;
  for (let sib = node.nextSibling; sib; sib = sib.nextSibling) {
    if (sib.name === "HTMLBlock" && balance(state.sliceDoc(node.from, sib.to)) <= 0) return sib.to;
  }
  return node.to;
}

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/**
 * Block widgets, and which blocks the selection reveals as source. `key`
 * has a 1 or 0 for each block in `regions` (line ranges), in the order they
 * were checked; the decorations depend on the selection only through them.
 */
interface Blocks {
  deco: DecorationSet;
  regions: number[];
  key: string;
}

function revealKey(state: EditorState, regions: number[]): string {
  let key = "";
  for (let i = 0; i < regions.length; i += 2) key += touches(state, regions[i], regions[i + 1]) ? "1" : "0";
  return key;
}

function buildBlocks(state: EditorState): Blocks {
  const out: Range<Decoration>[] = [];
  const doc = state.doc;
  const regions: number[] = [];
  let key = "";
  /** Is the selection on these lines (so they show as source)? */
  const reveal = (from: number, to: number) => {
    const a = doc.lineAt(from).from;
    const b = doc.lineAt(to).to;
    const on = touches(state, a, b);
    regions.push(a, b);
    key += on ? "1" : "0";
    return on;
  };
  const docPath = state.facet(docPathFacet);
  const theme = state.facet(mermaidThemeFacet);

  const replaceBlock = (from: number, to: number, widget: MathBlockWidget | MermaidWidget | RenderedBlockWidget | PropertiesWidget) => {
    const a = doc.lineAt(from);
    const b = doc.lineAt(to);
    const whole = from === a.from && to === b.to;
    out.push(Decoration.replace({ widget, block: whole }).range(from, to));
  };
  const preview = (to: number, widget: MathBlockWidget | MermaidWidget) => {
    const line = doc.lineAt(to);
    out.push(Decoration.widget({ widget, block: true, side: 1 }).range(line.to));
  };
  const lines = (from: number, to: number, cls: string) => {
    const first = doc.lineAt(from).number;
    const last = doc.lineAt(to).number;
    for (let n = first; n <= last; n++) out.push(Decoration.line({ class: cls }).range(doc.line(n).from));
  };

  // End of an HTML element spanning several blocks, already rendered.
  let groupedTo = -1;
  // Later HTML blocks of such an element, shown as source with it.
  const shownAsSource = new Set<number>();

  syntaxTree(state).iterate({
    enter(ref) {
      const { name, from, to } = ref;
      if (from < groupedTo) return false;
      if (name === "Blockquote") {
        const callout = calloutAt(state, ref.node);
        if (!callout || reveal(from, to)) return true;
        const col = from - doc.lineAt(from).from;
        replaceBlock(from, to, new RenderedBlockWidget(state.sliceDoc(from, to), "callout", docPath, col));
        return false;
      }
      if (CONTAINERS.has(name)) return true;
      const node = ref.node;
      let shown: boolean | undefined;
      const revealed = () => (shown ??= reveal(from, to));
      if (name === "Frontmatter") {
        if (!revealed()) replaceBlock(from, to, new PropertiesWidget(state.sliceDoc(from, to)));
        return false;
      }

      if (name === "BlockMath") {
        const marks = node.getChildren("BlockMathMark");
        const texFrom = marks[0]?.to ?? from;
        const texTo = marks.length > 1 ? marks[marks.length - 1].from : to;
        const tex = state.sliceDoc(texFrom, Math.max(texFrom, texTo));
        if (revealed()) {
          lines(from, to, "cm-math-block-source");
          if (tex.trim()) preview(to, new MathBlockWidget(tex, true));
        } else {
          replaceBlock(from, to, new MathBlockWidget(tex, false));
        }
      } else if (name === "FencedCode" && fenceInfo(state, node) === "mermaid") {
        const src = codeText(state, node);
        if (revealed()) {
          if (src.trim()) preview(to, new MermaidWidget(src, theme, true));
        } else {
          replaceBlock(from, to, new MermaidWidget(src, theme, false));
        }
      } else if (name === "Table" || name === "HTMLBlock") {
        // Nested in a list or quote: render whole lines, so the widget is a
        // proper block, with the indentation taken off every line.
        const lineFrom = doc.lineAt(from).from;
        const col = /^[ \t>]*$/.test(doc.sliceString(lineFrom, from)) ? from - lineFrom : 0;
        const start = col ? lineFrom : from;
        const indent = col ? nestedIndent(state, node) : "";
        if (name === "Table") {
          if (revealed()) lines(from, to, "cm-table-source");
          else replaceBlock(start, to, new RenderedBlockWidget(state.sliceDoc(start, to), "table", docPath, col, indent));
        } else if (/^\s*<!--/.test(state.sliceDoc(from, to))) {
          lines(from, to, "cm-comment-block");
        } else if (!shownAsSource.has(from)) {
          const end = htmlGroupEnd(state, node);
          groupedTo = end;
          if (end === to) {
            if (revealed()) lines(from, to, "cm-html-source");
            else replaceBlock(start, to, new RenderedBlockWidget(state.sliceDoc(start, to), "html", docPath, col, indent));
          } else if (!reveal(from, end)) {
            replaceBlock(start, end, new RenderedBlockWidget(state.sliceDoc(start, end), "html", docPath, col, indent));
          } else {
            // Revealed: the HTML lines as source, the markdown between them
            // as usual.
            lines(from, to, "cm-html-source");
            for (let sib = node.nextSibling; sib && sib.from < end; sib = sib.nextSibling) {
              if (sib.name !== "HTMLBlock") continue;
              lines(sib.from, sib.to, "cm-html-source");
              shownAsSource.add(sib.from);
            }
            groupedTo = -1;
          }
        }
      }
      return false;
    },
  });
  return { deco: Decoration.set(out, true), regions, key };
}

const blockField = StateField.define<Blocks>({
  create: buildBlocks,
  update(value, tr) {
    if (
      tr.docChanged ||
      syntaxTree(tr.startState) !== syntaxTree(tr.state) ||
      tr.startState.facet(docPathFacet) !== tr.state.facet(docPathFacet) ||
      tr.startState.facet(mermaidThemeFacet) !== tr.state.facet(mermaidThemeFacet) ||
      tr.effects.some((e) => e.is(refreshPreview))
    ) {
      return buildBlocks(tr.state);
    }
    // Moving the cursor rebuilds only when it enters or leaves a block.
    if (tr.selection && revealKey(tr.state, value.regions) !== value.key) return buildBlocks(tr.state);
    return value;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

export function livePreview(): Extension {
  return [blockField, inlinePlugin, EditorView.editorAttributes.of({ class: "cm-live-preview" })];
}
