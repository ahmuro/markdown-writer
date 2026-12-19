// Tag completion: in the front matter's `tags` field and after `#` in text.
// The app supplies the tags it knows about (from open and recent documents).
import type { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

let provider: () => string[] = () => [];

export function setTagProvider(fn: () => string[]) {
  provider = fn;
}

const TAG_CHARS = /^[\p{L}\p{N}_/-]*$/u;
const TAG_KEYS = /^(tags?|keywords)$/i;
const NO_TAGS_IN = new Set(["InlineCode", "FencedCode", "CodeBlock", "InlineMath", "BlockMath", "URL", "HTMLTag", "Comment", "CodeText"]);

function frontmatterRange(state: EditorState): { from: number; to: number } | null {
  const first = syntaxTree(state).topNode.firstChild;
  return first?.name === "Frontmatter" ? { from: first.from, to: first.to } : null;
}

/** Inside front matter: is the cursor in the value of a tags key? */
function inTagsValue(state: EditorState, lineText: string, lineNo: number): boolean {
  const own = /^\s*([\w-]+)\s*:/.exec(lineText);
  if (own) return TAG_KEYS.test(own[1]);
  if (!/^\s*-\s/.test(lineText)) return false;
  // A list item: find the key it belongs to.
  for (let n = lineNo - 1; n >= 1; n--) {
    const text = state.doc.line(n).text;
    const key = /^([\w-]+)\s*:/.exec(text);
    if (key) return TAG_KEYS.test(key[1]);
    if (!/^\s/.test(text) && !/^\s*-\s/.test(text)) return false;
  }
  return false;
}

export function tagCompletions(ctx: CompletionContext): CompletionResult | null {
  const { state, pos } = ctx;
  const line = state.doc.lineAt(pos);
  const before = state.sliceDoc(line.from, pos);
  const token = /[\p{L}\p{N}_/-]*$/u.exec(before)![0];
  let from = pos - token.length;
  let used = new Set<string>();

  const fm = frontmatterRange(state);
  if (fm && pos > fm.from && pos < fm.to) {
    if (!inTagsValue(state, before, line.number)) return null;
    if (!token && !ctx.explicit && !/^\s*-\s+$/.test(before)) return null;
    used = new Set(state.sliceDoc(fm.from, fm.to).match(/[\p{L}\p{N}_/-]+/gu) ?? []);
  } else {
    // `#tag` (but `# ` at a line start is a heading)
    const hash = before.length - token.length - 1;
    if (hash < 0 || before[hash] !== "#") return null;
    if (hash > 0 && !/[\s(]/.test(before[hash - 1])) return null;
    if (!token && !ctx.explicit) return null;
    const node = syntaxTree(state).resolveInner(pos, -1);
    for (let n: typeof node | null = node; n; n = n.parent) if (NO_TAGS_IN.has(n.name)) return null;
    from = hash + line.from + 1;
  }

  // Not the half-typed tag itself (it shows up in the document's own tags).
  const options = provider()
    .filter((t) => t !== token && !used.has(t))
    .map((label) => ({ label, type: "keyword" }));
  if (!options.length) return null;
  return { from, options, validFor: TAG_CHARS };
}
