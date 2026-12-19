// Lezer markdown extensions: $inline$ / $$block$$ math and ==highlight==.
import type { MarkdownConfig, InlineContext, BlockContext, Line } from "@lezer/markdown";
import { tags as t, Tag } from "@lezer/highlight";

export const mathTag = Tag.define();
export const highlightTag = Tag.define();

const DOLLAR = 36;
const BACKSLASH = 92;
const EQUALS = 61;

function isSpace(ch: number) {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === -1;
}

function isDigit(ch: number) {
  return ch >= 48 && ch <= 57;
}

export const MathSyntax: MarkdownConfig = {
  defineNodes: [
    { name: "InlineMath", style: mathTag },
    { name: "InlineMathMark", style: t.processingInstruction },
    { name: "BlockMath", block: true, style: mathTag },
    { name: "BlockMathMark", style: t.processingInstruction },
  ],
  parseInline: [
    {
      name: "InlineMath",
      before: "Emphasis",
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== DOLLAR) return -1;
        const double = cx.char(pos + 1) === DOLLAR;
        const open = double ? 2 : 1;
        const contentStart = pos + open;
        // `$ x$` is not math (keeps "$5 and $10" as plain text).
        if (!double && isSpace(cx.char(contentStart))) return -1;
        for (let i = contentStart; i < cx.end; i++) {
          const ch = cx.char(i);
          if (ch === BACKSLASH) {
            i++;
            continue;
          }
          if (ch === 10 && !double) return -1;
          if (ch !== DOLLAR) continue;
          if (double) {
            if (cx.char(i + 1) !== DOLLAR || i === contentStart) continue;
            return cx.addElement(
              cx.elt("InlineMath", pos, i + 2, [
                cx.elt("InlineMathMark", pos, contentStart),
                cx.elt("InlineMathMark", i, i + 2),
              ]),
            );
          }
          if (i === contentStart || isSpace(cx.char(i - 1)) || isDigit(cx.char(i + 1))) continue;
          return cx.addElement(
            cx.elt("InlineMath", pos, i + 1, [
              cx.elt("InlineMathMark", pos, contentStart),
              cx.elt("InlineMathMark", i, i + 1),
            ]),
          );
        }
        return -1;
      },
    },
  ],
  parseBlock: [
    {
      name: "BlockMath",
      before: "FencedCode",
      parse(cx: BlockContext, line: Line) {
        if (line.next !== DOLLAR || line.text.charCodeAt(line.pos + 1) !== DOLLAR) return false;
        const start = cx.lineStart + line.pos;
        const children = [cx.elt("BlockMathMark", start, start + 2)];
        const rest = line.text.slice(line.pos + 2).trimEnd();

        // Single line: $$ x^2 $$
        if (rest.length >= 2 && rest.endsWith("$$")) {
          const end = start + 2 + rest.length;
          children.push(cx.elt("BlockMathMark", end - 2, end));
          cx.nextLine();
          cx.addElement(cx.elt("BlockMath", start, end, children));
          return true;
        }

        // A blank line ends an unclosed block (it's invalid inside TeX
        // display math), so typing "$$" doesn't swallow the whole document.
        let end = cx.lineStart + line.text.length;
        while (cx.nextLine()) {
          if (line.text.slice(line.pos).trim() === "") break;
          const text = line.text.trimEnd();
          end = cx.lineStart + line.text.length;
          if (text.endsWith("$$") && text.length - 2 >= line.pos) {
            end = cx.lineStart + text.length;
            children.push(cx.elt("BlockMathMark", end - 2, end));
            cx.nextLine();
            break;
          }
        }
        cx.addElement(cx.elt("BlockMath", start, end, children));
        return true;
      },
    },
  ],
};

const Punctuation = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~\xA1‐-‧]/;
const HighlightDelim = { resolve: "Highlight", mark: "HighlightMark" };

export const HighlightSyntax: MarkdownConfig = {
  defineNodes: [
    { name: "Highlight", style: highlightTag },
    { name: "HighlightMark", style: t.processingInstruction },
  ],
  parseInline: [
    {
      name: "Highlight",
      after: "Emphasis",
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== EQUALS || cx.char(pos + 1) !== EQUALS || cx.char(pos + 2) === EQUALS) return -1;
        const before = cx.slice(pos - 1, pos);
        const after = cx.slice(pos + 2, pos + 3);
        const sBefore = /\s|^$/.test(before);
        const sAfter = /\s|^$/.test(after);
        const pBefore = Punctuation.test(before);
        const pAfter = Punctuation.test(after);
        return cx.addDelimiter(
          HighlightDelim,
          pos,
          pos + 2,
          !sAfter && (!pAfter || sBefore || pBefore),
          !sBefore && (!pBefore || sAfter || pAfter),
        );
      },
    },
  ],
};

// ── Front matter ─────────────────────────────────────────────────────────

interface RawInput {
  length: number;
  read(from: number, to: number): string;
}

/**
 * Where a YAML front matter block at the start of `text` ends (the offset
 * just after the closing `---`), or -1. Shared with the markdown-it side.
 */
export function frontmatterEnd(text: string): number {
  const first = /^---[ \t]*(?=\r?\n)/.exec(text);
  if (!first) return -1;
  const close = /\r?\n(---|\.\.\.)[ \t]*(?=\r?\n|$)/.exec(text.slice(first[0].length));
  if (!close) return -1;
  const body = text.slice(first[0].length, first[0].length + close.index);
  // Only YAML-looking blocks, so a document starting with a rule isn't eaten.
  const firstLine = body.split(/\r?\n/).find((l) => l.trim() !== "");
  if (firstLine !== undefined && !/^\s*(#|[^\s:#][^:]*:(\s|$)|-\s)/.test(firstLine)) return -1;
  return first[0].length + close.index + close[0].length;
}

export const FrontmatterSyntax: MarkdownConfig = {
  defineNodes: [
    { name: "Frontmatter", block: true },
    { name: "FrontmatterMark", style: t.processingInstruction },
  ],
  parseBlock: [
    {
      name: "Frontmatter",
      before: "HorizontalRule",
      parse(cx: BlockContext, line: Line) {
        if (cx.lineStart !== 0 || !/^---[ \t]*$/.test(line.text)) return false;
        const input = (cx as unknown as { input: RawInput }).input;
        const end = frontmatterEnd(input.read(0, Math.min(input.length, 200_000)));
        if (end < 0) return false;
        const closeLineStart = input.read(0, end).lastIndexOf("\n") + 1;
        while (cx.lineStart < closeLineStart && cx.nextLine()) {
          /* consume the YAML lines */
        }
        cx.nextLine(); // past the closing fence
        cx.addElement(
          cx.elt("Frontmatter", 0, end, [cx.elt("FrontmatterMark", 0, 3), cx.elt("FrontmatterMark", closeLineStart, end)]),
        );
        return true;
      },
    },
  ],
};
