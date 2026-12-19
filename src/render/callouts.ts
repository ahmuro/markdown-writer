// Obsidian-style callouts:
//
//   > [!warning] Optional title
//   > Body text
//
// `[!type]-` starts folded and `[!type]+` starts open. Unknown types render
// like notes. Shared by the markdown-it pipeline and the live preview.
import type { MarkdownIt as Md, StateCore, Token } from "markdown-it";
import {
  createElement,
  Bug,
  Check,
  ChevronRight,
  CircleCheck,
  CircleQuestionMark,
  ClipboardList,
  Flame,
  Info,
  List,
  Pencil,
  Quote,
  TriangleAlert,
  X,
  Zap,
} from "lucide";
import { escapeHtml } from "./math";

type IconNode = Parameters<typeof createElement>[0];

/** Canonical callout types, in the order the Insert menu lists them. */
export const CALLOUT_TYPES = {
  note: { label: "Note", icon: Pencil, aliases: [] },
  info: { label: "Info", icon: Info, aliases: [] },
  tip: { label: "Tip", icon: Flame, aliases: ["hint", "important"] },
  success: { label: "Success", icon: Check, aliases: ["check", "done"] },
  question: { label: "Question", icon: CircleQuestionMark, aliases: ["help", "faq"] },
  warning: { label: "Warning", icon: TriangleAlert, aliases: ["caution", "attention"] },
  failure: { label: "Failure", icon: X, aliases: ["fail", "missing"] },
  danger: { label: "Danger", icon: Zap, aliases: ["error"] },
  bug: { label: "Bug", icon: Bug, aliases: [] },
  example: { label: "Example", icon: List, aliases: [] },
  quote: { label: "Quote", icon: Quote, aliases: ["cite"] },
  abstract: { label: "Abstract", icon: ClipboardList, aliases: ["summary", "tldr"] },
  todo: { label: "Todo", icon: CircleCheck, aliases: [] },
} satisfies Record<string, { label: string; icon: IconNode; aliases: string[] }>;

export type CalloutType = keyof typeof CALLOUT_TYPES;

const ALIASES = new Map<string, CalloutType>();
for (const [type, def] of Object.entries(CALLOUT_TYPES) as [CalloutType, (typeof CALLOUT_TYPES)[CalloutType]][]) {
  ALIASES.set(type, type);
  for (const a of def.aliases) ALIASES.set(a, type);
}

/** Map a written type (any case, any alias) to its canonical type. */
export function calloutType(raw: string): CalloutType {
  return ALIASES.get(raw.toLowerCase()) ?? "note";
}

/** Title shown when none is written: the type as typed, capitalised. */
export function defaultCalloutTitle(raw: string): string {
  return raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
}

export interface CalloutHeader {
  /** The type exactly as written, e.g. "FAQ". */
  raw: string;
  type: CalloutType;
  fold: "" | "+" | "-";
  /** Offsets within the parsed text: the `[!type]±` marker and the title. */
  markerFrom: number;
  markerTo: number;
  titleFrom: number;
  title: string;
}

const HEADER = /^\[!([\w-]+)\]([+-]?)[ \t]*(.*?)[ \t]*$/;

/** Parse a callout header line (the text after the quote marker). */
export function parseCalloutHeader(line: string): CalloutHeader | null {
  const m = HEADER.exec(line);
  if (!m) return null;
  const markerTo = 3 + m[1].length + m[2].length;
  const title = m[3];
  return {
    raw: m[1],
    type: calloutType(m[1]),
    fold: m[2] as CalloutHeader["fold"],
    markerFrom: 0,
    markerTo,
    titleFrom: title ? line.indexOf(title, markerTo) : line.length,
    title,
  };
}

const svgCache = new Map<string, string>();

function svg(node: IconNode, cls: string): string {
  let html = svgCache.get(cls);
  if (!html) {
    const el = createElement(node, { width: 18, height: 18, "stroke-width": 2, class: cls });
    el.setAttribute("aria-hidden", "true");
    html = el.outerHTML;
    svgCache.set(cls, html);
  }
  return html;
}

export function calloutIconSvg(type: CalloutType): string {
  return svg(CALLOUT_TYPES[type].icon, `callout-icon-svg callout-icon-${type}`);
}

export function calloutFoldSvg(): string {
  return svg(ChevronRight, "callout-fold-svg");
}

// ── markdown-it ──────────────────────────────────────────────────────────

interface CalloutMeta {
  type: CalloutType;
  fold: CalloutHeader["fold"];
}

function closingIndex(tokens: Token[], open: number): number {
  let depth = 0;
  for (let j = open; j < tokens.length; j++) {
    if (tokens[j].type === "blockquote_open") depth++;
    else if (tokens[j].type === "blockquote_close" && --depth === 0) return j;
  }
  return -1;
}

function transform(state: StateCore) {
  const tokens = state.tokens;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== "blockquote_open") continue;
    const pOpen = tokens[i + 1];
    const inline = tokens[i + 2];
    if (pOpen?.type !== "paragraph_open" || inline?.type !== "inline") continue;

    const nl = inline.content.indexOf("\n");
    const header = parseCalloutHeader(nl < 0 ? inline.content : inline.content.slice(0, nl));
    if (!header) continue;
    const close = closingIndex(tokens, i);
    if (close < 0) continue;

    const meta: CalloutMeta = { type: header.type, fold: header.fold };
    tokens[i].meta = { callout: meta };
    tokens[close].meta = { callout: meta };

    const mk = (type: string, nesting: 1 | 0 | -1) => {
      const t = new state.Token(type, "div", nesting);
      t.meta = { callout: meta };
      t.block = true;
      return t;
    };
    const title = new state.Token("inline", "", 0);
    title.content = header.title || defaultCalloutTitle(header.raw);
    title.children = [];
    title.map = inline.map;

    // Content close goes in first so the opening indices stay valid.
    tokens.splice(close, 0, mk("callout_content_close", -1));
    const rest = nl < 0 ? "" : inline.content.slice(nl + 1);
    const head = [mk("callout_title_open", 1), title, mk("callout_title_close", -1), mk("callout_content_open", 1)];
    if (rest.trim()) {
      inline.content = rest;
      tokens.splice(i + 1, 0, ...head);
    } else {
      tokens.splice(i + 1, 3, ...head); // drop the now-empty first paragraph
    }
  }
}

function metaOf(token: Token): CalloutMeta | undefined {
  return (token.meta as { callout?: CalloutMeta } | null)?.callout;
}

export function calloutPlugin(md: Md) {
  // Runs before inline parsing, so titles get emphasis, math and links.
  md.core.ruler.after("block", "callout", transform);

  const quoteOpen = md.renderer.rules.blockquote_open;
  const quoteClose = md.renderer.rules.blockquote_close;
  md.renderer.rules.blockquote_open = (tokens, idx, options, env, self) => {
    const meta = metaOf(tokens[idx]);
    if (!meta) return quoteOpen ? quoteOpen(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options);
    const attrs = `class="callout" data-callout="${meta.type}"`;
    if (!meta.fold) return `<div ${attrs}>\n`;
    return `<details ${attrs} data-callout-fold="${meta.fold}"${meta.fold === "+" ? " open" : ""}>\n`;
  };
  md.renderer.rules.blockquote_close = (tokens, idx, options, env, self) => {
    const meta = metaOf(tokens[idx]);
    if (!meta) return quoteClose ? quoteClose(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options);
    return meta.fold ? "</details>\n" : "</div>\n";
  };
  md.renderer.rules.callout_title_open = (tokens, idx) => {
    const meta = metaOf(tokens[idx])!;
    const tag = meta.fold ? "summary" : "div";
    return `<${tag} class="callout-title"><span class="callout-icon">${calloutIconSvg(meta.type)}</span><span class="callout-title-inner">`;
  };
  md.renderer.rules.callout_title_close = (tokens, idx) => {
    const meta = metaOf(tokens[idx])!;
    if (!meta.fold) return "</span></div>\n";
    return `</span><span class="callout-fold">${calloutFoldSvg()}</span></summary>\n`;
  };
  md.renderer.rules.callout_content_open = () => `<div class="callout-content">\n`;
  md.renderer.rules.callout_content_close = () => `</div>\n`;
}

/** HTML for the marker widget the editor shows on a revealed callout's title line. */
export function calloutMarkerHtml(type: CalloutType, fallbackTitle: string | null): string {
  const title = fallbackTitle ? `<span class="callout-title-inner">${escapeHtml(fallbackTitle)}</span>` : "";
  return `<span class="callout-icon">${calloutIconSvg(type)}</span>${title}`;
}
