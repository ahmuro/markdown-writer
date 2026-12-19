// Formatting and insertion commands used by shortcuts and the context menu.
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type ChangeSpec, type EditorState, type Line, type SelectionRange } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { frontmatterEnd } from "./syntax";

export type Command = (view: EditorView) => boolean;

const INLINE_NODE: Record<string, string> = {
  "**": "StrongEmphasis",
  "*": "Emphasis",
  "~~": "Strikethrough",
  "==": "Highlight",
  "`": "InlineCode",
  $: "InlineMath",
};

function enclosing(state: EditorState, from: number, to: number, name: string): SyntaxNode | null {
  const tree = syntaxTree(state);
  for (const [pos, side] of [[from, 1], [to, -1], [from, -1]] as const) {
    for (let n: SyntaxNode | null = tree.resolveInner(pos, side); n; n = n.parent) {
      if (n.name === name && n.from <= from && n.to >= to) return n;
    }
  }
  return null;
}

/** Wrap or unwrap the selection with an inline marker (**, *, ~~, ==, `, $). */
export function toggleInline(marker: string): Command {
  return (view) => {
    const { state } = view;
    const nodeName = INLINE_NODE[marker];
    const ml = marker.length;
    const tr = state.changeByRange((range) => {
      // Unwrap an existing element around the selection.
      const node = nodeName ? enclosing(state, range.from, range.to, nodeName) : null;
      if (node && node.firstChild && node.lastChild && node.firstChild !== node.lastChild) {
        const open = node.firstChild;
        const close = node.lastChild;
        const ol = open.to - open.from;
        const changes = [
          { from: open.from, to: open.to },
          { from: close.from, to: close.to },
        ];
        const clamp = (p: number) => Math.max(open.from, Math.min(p - ol, close.from - ol));
        return { changes, range: EditorSelection.range(clamp(range.anchor), clamp(range.head)) };
      }

      let { from, to } = range;
      // Text wrapped right outside the selection: **|sel|**
      if (state.sliceDoc(from - ml, from) === marker && state.sliceDoc(to, to + ml) === marker) {
        return {
          changes: [
            { from: from - ml, to: from },
            { from: to, to: to + ml },
          ],
          range: EditorSelection.range(from - ml, to - ml),
        };
      }

      if (range.empty) {
        const word = state.wordAt(from);
        if (word && word.from < from && word.to > from) {
          ({ from, to } = word);
        } else {
          return {
            changes: { from, insert: marker + marker },
            range: EditorSelection.cursor(from + ml),
          };
        }
      }
      // Markers can't hug whitespace: "**word **" is not bold.
      const text = state.sliceDoc(from, to);
      const lead = text.length - text.trimStart().length;
      const trail = text.length - text.trimEnd().length;
      from += lead;
      to -= trail;
      if (to <= from) return { range };
      return {
        changes: [
          { from, insert: marker },
          { from: to, insert: marker },
        ],
        range: EditorSelection.range(from + ml, to + ml),
      };
    });
    view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: "input.format" }));
    view.focus();
    return true;
  };
}

function selectedLines(state: EditorState): Line[] {
  const seen = new Set<number>();
  const lines: Line[] = [];
  for (const r of state.selection.ranges) {
    const first = state.doc.lineAt(r.from).number;
    const last = state.doc.lineAt(r.to).number;
    for (let n = first; n <= last; n++) {
      if (!seen.has(n)) {
        seen.add(n);
        lines.push(state.doc.line(n));
      }
    }
  }
  return lines.sort((a, b) => a.from - b.from);
}

function dispatchLineChanges(view: EditorView, changes: ChangeSpec[]) {
  const { state } = view;
  const set = state.changes(changes);
  view.dispatch({ changes: set, selection: state.selection.map(set, 1), userEvent: "input.format", scrollIntoView: true });
  view.focus();
}

/** Set heading level (0 = body text). Applying the current level removes it. */
export function setHeading(level: number): Command {
  return (view) => {
    const lines = selectedLines(view.state);
    const changes: ChangeSpec[] = [];
    for (const line of lines) {
      const m = /^(\s{0,3})(#{1,6}[ \t]+|#{1,6}$)?/.exec(line.text)!;
      const current = m[2] ? m[2].trim().length : 0;
      const insert = level === 0 || (current === level && lines.length === 1) ? "" : "#".repeat(level) + " ";
      changes.push({ from: line.from + m[1].length, to: line.from + m[0].length, insert });
    }
    dispatchLineChanges(view, changes);
    return true;
  };
}

const LIST_RE = /^(\s*)((?:[-*+]|\d+[.)])[ \t]+)?(\[[ xX]\][ \t]+)?/;

export type ListKind = "bullet" | "ordered" | "task";

/** Quote markers at the start of a line, nested ones included ("> > "). */
const QUOTE_PREFIX = /^(?:[ \t]*>[ \t]?)*/;

export function toggleList(kind: ListKind): Command {
  return (view) => {
    // Lines inside quotes and callouts are judged by the text after the
    // markers; a callout's [!type] line is left alone.
    const parts = selectedLines(view.state)
      .filter((l, _, all) => all.length === 1 || l.text.trim() !== "")
      .map((line) => {
        const quote = QUOTE_PREFIX.exec(line.text)![0];
        const rest = line.text.slice(quote.length);
        return { line, quote, rest, m: LIST_RE.exec(rest)! };
      })
      .filter((p) => !(p.quote && /^\[![\w-]+\]/.test(p.rest)));
    if (!parts.length) return false;
    const isKind = ({ m }: (typeof parts)[number]) => {
      if (kind === "task") return !!m[3];
      if (kind === "ordered") return !!m[2] && /^\d/.test(m[2]) && !m[3];
      return !!m[2] && /^[-*+]/.test(m[2]) && !m[3];
    };
    const remove = parts.every(isKind);
    const changes: ChangeSpec[] = [];
    let n = 1;
    for (const { line, quote, m } of parts) {
      let insert = "";
      if (!remove) {
        insert = kind === "bullet" ? "- " : kind === "task" ? "- [ ] " : `${n++}. `;
      }
      // Keep the quote markers and the indentation; replace the old marker.
      const start = line.from + quote.length + m[1].length;
      changes.push({ from: start, to: line.from + quote.length + m[0].length, insert });
    }
    dispatchLineChanges(view, changes);
    return true;
  };
}

export const toggleQuote: Command = (view) => {
  const lines = selectedLines(view.state);
  const all = lines.every((l) => /^\s*>/.test(l.text));
  const changes: ChangeSpec[] = lines.map((line) => {
    if (all) {
      const m = /^(\s*)>\s?/.exec(line.text)!;
      return { from: line.from + m[1].length, to: line.from + m[0].length };
    }
    return { from: line.from, insert: "> " };
  });
  dispatchLineChanges(view, changes);
  return true;
};

/**
 * Insert block-level text on its own lines, separated by blank lines from
 * surrounding content. `cursor` is an offset inside `text`.
 */
export function insertBlock(view: EditorView, text: string, cursor: number, selectLength = 0) {
  const { state } = view;
  const range = state.selection.main;
  const startLine = state.doc.lineAt(range.from);
  const endLine = state.doc.lineAt(range.to);
  let from = range.from;
  let to = range.to;
  let prefix = "";
  let suffix = "";
  if (range.empty && startLine.text.trim() === "") {
    from = startLine.from;
    to = startLine.to;
  } else if (range.empty) {
    from = to = startLine.to;
    prefix = "\n\n";
  } else {
    if (range.from > startLine.from) prefix = "\n\n";
    if (range.to < endLine.to) suffix = "\n\n";
  }
  // keep a blank line before the block when the previous line has content
  if (!prefix && from === startLine.from && startLine.number > 1 && state.doc.line(startLine.number - 1).text.trim() !== "") {
    prefix = "\n";
  }
  const after = state.doc.lineAt(to);
  if (!suffix && after.number < state.doc.lines && state.doc.line(after.number + 1).text.trim() !== "") suffix = "\n";
  const anchor = from + prefix.length + cursor;
  view.dispatch({
    changes: { from, to, insert: prefix + text + suffix },
    selection: EditorSelection.range(anchor, anchor + selectLength),
    userEvent: "input.insert",
    scrollIntoView: true,
  });
  view.focus();
}

function selectedText(view: EditorView) {
  const r = view.state.selection.main;
  return view.state.sliceDoc(r.from, r.to);
}

export const insertCodeBlock: Command = (view) => {
  const sel = selectedText(view);
  insertBlock(view, "```\n" + sel + "\n```", 3);
  return true;
};

export const insertMathBlock: Command = (view) => {
  const sel = selectedText(view);
  insertBlock(view, "$$\n" + sel + "\n$$", 3, sel.length);
  return true;
};

export const insertHorizontalRule: Command = (view) => {
  insertBlock(view, "---\n", 4);
  return true;
};

export function insertTable(rows = 2, cols = 3): Command {
  return (view) => {
    const header = "| " + Array.from({ length: cols }, (_, i) => `Column ${i + 1}`).join(" | ") + " |";
    const delim = "| " + Array.from({ length: cols }, () => "--------").join(" | ") + " |";
    const row = "| " + Array.from({ length: cols }, () => "        ").join(" | ") + " |";
    const text = [header, delim, ...Array.from({ length: rows }, () => row)].join("\n");
    insertBlock(view, text, 2, "Column 1".length);
    return true;
  };
}

export const MERMAID_TEMPLATES: Record<string, string> = {
  Flowchart: "flowchart TD\n    A[Start] --> B{Is it working?}\n    B -->|Yes| C[Great]\n    B -->|No| D[Debug]\n    D --> B",
  Sequence: "sequenceDiagram\n    participant A as Alice\n    participant B as Bob\n    A->>B: Hello Bob\n    B-->>A: Hi Alice",
  Class: "classDiagram\n    class Animal {\n        +String name\n        +move()\n    }\n    Animal <|-- Dog\n    Animal <|-- Cat",
  State: "stateDiagram-v2\n    [*] --> Idle\n    Idle --> Running: start\n    Running --> Idle: stop\n    Running --> [*]",
  "Entity relationship": "erDiagram\n    CUSTOMER ||--o{ ORDER : places\n    ORDER ||--|{ LINE_ITEM : contains",
  Gantt: "gantt\n    title Project plan\n    dateFormat YYYY-MM-DD\n    section Design\n    Research :a1, 2026-01-01, 7d\n    Mockups  :after a1, 5d\n    section Build\n    Implementation :2026-01-14, 14d",
  Pie: 'pie title Share\n    "Alpha" : 45\n    "Beta" : 30\n    "Gamma" : 25',
  Mindmap: "mindmap\n  root((Topic))\n    Idea A\n      Detail\n    Idea B",
  Timeline: "timeline\n    title History\n    2024 : Started\n    2025 : Grew\n    2026 : Shipped",
};

/** Add front matter (properties) at the top, or move into the existing one. */
export const insertFrontmatter: Command = (view) => {
  const doc = view.state.doc;
  if (frontmatterEnd(doc.sliceString(0, Math.min(doc.length, 200_000))) >= 0) {
    const line = doc.line(Math.min(2, doc.lines));
    view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
  } else {
    const head = "---\ntags: \n---\n";
    const insert = doc.length ? head + (doc.line(1).text.trim() ? "\n" : "") : head;
    view.dispatch({ changes: { from: 0, insert }, selection: { anchor: 10 }, userEvent: "input.insert", scrollIntoView: true });
  }
  view.focus();
  return true;
};

/** Insert `> [!type]` around the selection, or empty with the cursor inside. */
export function insertCallout(type: string): Command {
  return (view) => {
    const sel = selectedText(view);
    const body = sel ? sel.split("\n").map((l) => (l ? "> " + l : ">")).join("\n") : "> ";
    const text = `> [!${type}]\n${body}`;
    insertBlock(view, text, text.length);
    return true;
  };
}

export function insertMermaid(kind: string): Command {
  return (view) => {
    const body = MERMAID_TEMPLATES[kind] ?? MERMAID_TEMPLATES.Flowchart;
    insertBlock(view, "```mermaid\n" + body + "\n```", 11);
    return true;
  };
}

export const insertLink: Command = (view) => {
  const { state } = view;
  const tr = state.changeByRange((range: SelectionRange) => {
    const text = state.sliceDoc(range.from, range.to);
    if (/^(https?:\/\/|www\.)\S+$/.test(text)) {
      const insert = `[](${text})`;
      return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(range.from + 1) };
    }
    const label = text || "link text";
    const insert = `[${label}](https://)`;
    const urlStart = range.from + label.length + 3;
    return text
      ? { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.range(urlStart, urlStart + 8) }
      : { changes: { from: range.from, insert }, range: EditorSelection.range(range.from + 1, range.from + 1 + label.length) };
  });
  view.dispatch(state.update(tr, { userEvent: "input.insert", scrollIntoView: true }));
  view.focus();
  return true;
};

export const insertFootnote: Command = (view) => {
  const { state } = view;
  const text = state.doc.toString();
  let n = 1;
  const used = new Set(Array.from(text.matchAll(/\[\^(\d+)\]/g), (m) => +m[1]));
  while (used.has(n)) n++;
  const pos = state.selection.main.head;
  const end = state.doc.length;
  const tail = text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  const def = `${tail}[^${n}]: `;
  view.dispatch({
    changes: [
      { from: pos, insert: `[^${n}]` },
      { from: end, insert: def },
    ],
    selection: EditorSelection.cursor(end + `[^${n}]`.length + def.length),
    userEvent: "input.insert",
    scrollIntoView: true,
  });
  view.focus();
  return true;
};

export const clearFormatting: Command = (view) => {
  const { state } = view;
  const tr = state.changeByRange((range) => {
    if (range.empty) return { range };
    const text = state.sliceDoc(range.from, range.to);
    const clean = text
      .replace(/(\*\*|__|~~|==)/g, "")
      .replace(/(^|[^\\*_])[*_](?=\S)|(?<=\S)[*_](?=[^*_]|$)/g, "$1")
      .replace(/`+/g, "")
      .replace(/^(\s*)(#{1,6}\s+|>\s?)/gm, "$1");
    return { changes: { from: range.from, to: range.to, insert: clean }, range: EditorSelection.range(range.from, range.from + clean.length) };
  });
  view.dispatch(state.update(tr, { userEvent: "input.format" }));
  view.focus();
  return true;
};

export function insertText(view: EditorView, text: string) {
  view.dispatch(view.state.replaceSelection(text), { userEvent: "input.insert", scrollIntoView: true });
  view.focus();
}

/** Insert inline content (like an image) as its own paragraph when the line has text. */
export function insertAtLine(view: EditorView, text: string, pos?: number) {
  const { state } = view;
  const at = pos ?? state.selection.main.head;
  const line = state.doc.lineAt(at);
  let insert = text;
  let from = at;
  let to = pos === undefined ? state.selection.main.to : at;
  if (line.text.trim() !== "" && pos !== undefined) {
    from = to = line.to;
    insert = "\n" + text;
  }
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(from + insert.length),
    userEvent: "input.insert",
    scrollIntoView: true,
  });
  view.focus();
}
