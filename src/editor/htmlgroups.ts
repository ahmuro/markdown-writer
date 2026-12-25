// HTML elements that open in one HTML block and close in a later one.
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** An opening (+1) or closing (-1) tag. */
interface Tag {
  from: number;
  to: number;
  step: 1 | -1;
}

/** For one tag name, by HTML block: how many are open before it and after it,
 * and the fewest open after it or any later block. */
interface Depths {
  before: number[];
  after: number[];
  least: number[];
}

/** The HTML blocks of one container (the document, a list item, a quote). */
interface Siblings {
  blocks: { from: number; to: number }[];
  index: Map<number, number>;
  tags: Map<string, Tag[]>;
  depths: Map<string, Depths>;
}

function readSiblings(state: EditorState, first: SyntaxNode): Siblings {
  const blocks: Siblings["blocks"] = [];
  for (let n: SyntaxNode | null = first; n; n = n.nextSibling) if (n.name === "HTMLBlock") blocks.push({ from: n.from, to: n.to });
  const start = first.from;
  const tags: Siblings["tags"] = new Map();
  for (const m of state.sliceDoc(start, blocks[blocks.length - 1].to).matchAll(/<([a-zA-Z][\w-]*)(?=[\s/>])|<\/([a-zA-Z][\w-]*)\s*>/g)) {
    const name = (m[1] ?? m[2]).toLowerCase();
    const from = start + m.index;
    if (!tags.has(name)) tags.set(name, []);
    // An opening tag counts once the character after its name is there too.
    tags.get(name)!.push({ from, to: from + m[0].length + (m[1] ? 1 : 0), step: m[1] ? 1 : -1 });
  }
  return { blocks, index: new Map(blocks.map((b, i) => [b.from, i])), tags, depths: new Map() };
}

function depthsOf(s: Siblings, name: string): Depths {
  let d = s.depths.get(name);
  if (d) return d;
  const tags = s.tags.get(name) ?? [];
  d = { before: [], after: [], least: [] };
  let opened = 0, before = 0, closed = 0, after = 0;
  for (const block of s.blocks) {
    while (opened < tags.length && tags[opened].from < block.from) before += tags[opened++].step;
    while (closed < tags.length && tags[closed].to <= block.to) after += tags[closed++].step;
    d.before.push(before);
    d.after.push(after);
  }
  let least = Infinity;
  for (let i = s.blocks.length - 1; i >= 0; i--) d.least[i] = least = Math.min(least, d.after[i]);
  s.depths.set(name, d);
  return d;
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
 * The function this returns says where the element that starts an HTML block
 * closes, so it renders as one block as in the reading view, or the block's
 * own end if it closes there or never does. Ask it about a document's blocks
 * in order: each container's text is read once, however many elements are
 * left open in it.
 */
export function htmlGroups(state: EditorState): (node: SyntaxNode) => number {
  let read: Siblings[] = [];
  return (node) => {
    const src = state.sliceDoc(node.from, node.to);
    const tag = /^\s*<([a-zA-Z][\w-]*)/.exec(src)?.[1]?.toLowerCase();
    if (!tag || VOID_TAGS.has(tag)) return node.to;
    const count = (re: RegExp) => src.match(re)?.length ?? 0;
    if (count(new RegExp(`<${tag}(?=[\\s/>])`, "gi")) <= count(new RegExp(`</${tag}\\s*>`, "gi"))) return node.to;

    let s = read.find((r) => r.index.has(node.from));
    if (!s) read = [...read.filter((r) => r.blocks[r.blocks.length - 1].to > node.from), (s = readSiblings(state, node))];
    const { before, after, least } = depthsOf(s, tag);
    const i = s.index.get(node.from)!;
    if (least[i] > before[i]) return node.to; // never closed
    let end = i + 1;
    while (end < after.length && after[end] > before[i]) end++;
    return end < after.length ? s.blocks[end].to : node.to;
  };
}
