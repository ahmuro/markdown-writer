// Pipe-table editing: add/remove rows and columns, alignment, and tidy
// column padding.
import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

type Align = "left" | "center" | "right" | null;

interface Table {
  from: number;
  to: number;
  /** What comes before the table on its first line, inside a quote, callout
   *  or list ("> ", "  "), and on the lines after it. */
  prefix: string;
  cont: string;
  header: string[];
  aligns: Align[];
  body: string[][];
  /** -1 = header row, otherwise body row index; -2 = delimiter row */
  row: number;
  col: number;
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && i + 1 < s.length) {
      cur += ch + s[++i];
      continue;
    }
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function columnAt(line: string, offset: number): number {
  let col = 0;
  let inCode = false;
  const lead = line.length - line.trimStart().length;
  const start = line[lead] === "|" ? lead + 1 : lead;
  for (let i = start; i < offset && i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) col++;
  }
  return col;
}

function tableRange(state: EditorState, pos: number): { from: number; to: number } | null {
  const tree = syntaxTree(state);
  for (const side of [1, -1] as const) {
    for (let n: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(pos, side); n; n = n.parent) {
      if (n.name === "Table") return { from: n.from, to: n.to };
    }
  }
  return null;
}

export function inTable(state: EditorState, pos = state.selection.main.head): boolean {
  return tableRange(state, pos) !== null;
}

function readTable(state: EditorState, pos: number): Table | null {
  const range = tableRange(state, pos);
  if (!range) return null;
  const first = state.doc.lineAt(range.from);
  const last = state.doc.lineAt(range.to);
  const prefix = state.doc.sliceString(first.from, range.from);
  // Later lines carry the quote markers but not a list marker.
  const cont = prefix.replace(/(\d+[.)]|[-+*])(?=\s|$)/g, (m) => " ".repeat(m.length));
  const depth = (prefix.match(/>/g) ?? []).length;
  const quote = depth ? new RegExp(`^(?:[ \\t]*>){${depth}}`) : null;
  /** The line without its quote markers, and how many characters they took. */
  const strip = (text: string): [string, number] => {
    const m = quote?.exec(text);
    return m ? [text.slice(m[0].length), m[0].length] : [text, 0];
  };
  const lines: string[] = [];
  for (let n = first.number; n <= last.number; n++) {
    const text = state.doc.line(n).text;
    lines.push(n === first.number ? text.slice(prefix.length) : strip(text)[0]);
  }
  if (lines.length < 2) return null;
  const header = splitRow(lines[0]);
  const aligns: Align[] = splitRow(lines[1]).map((c) => {
    const l = c.startsWith(":");
    const r = c.endsWith(":");
    return l && r ? "center" : r ? "right" : l ? "left" : null;
  });
  const body = lines.slice(2).map(splitRow);
  const width = Math.max(header.length, aligns.length, ...body.map((r) => r.length));
  const pad = (r: string[]) => {
    while (r.length < width) r.push("");
    return r;
  };
  pad(header);
  while (aligns.length < width) aligns.push(null);
  body.forEach(pad);

  const cursorLine = state.doc.lineAt(pos);
  const idx = cursorLine.number - first.number;
  const row = idx === 0 ? -1 : idx === 1 ? -2 : idx - 2;
  const skip = idx === 0 ? prefix.length : strip(cursorLine.text)[1];
  const col = Math.min(columnAt(lines[idx], Math.max(0, pos - cursorLine.from - skip)), width - 1);
  return { from: first.from, to: last.to, prefix, cont, header, aligns, body, row, col };
}

const strWidth = (s: string) => [...s].length;

function format(t: Table): { text: string; cellOffset: (row: number, col: number) => number } {
  const widths = t.header.map((_, c) =>
    Math.max(3, strWidth(t.header[c]), ...t.body.map((r) => strWidth(r[c] ?? ""))),
  );
  const padCell = (s: string, c: number) => {
    const w = widths[c];
    const gap = w - strWidth(s);
    if (t.aligns[c] === "right") return " ".repeat(gap) + s;
    if (t.aligns[c] === "center") return " ".repeat(Math.floor(gap / 2)) + s + " ".repeat(Math.ceil(gap / 2));
    return s + " ".repeat(gap);
  };
  const line = (cells: string[]) => "| " + cells.map(padCell).join(" | ") + " |";
  const delim =
    "| " +
    widths
      .map((w, c) => {
        const a = t.aligns[c];
        const dashes = "-".repeat(Math.max(1, w - (a === "center" ? 2 : a ? 1 : 0)));
        return a === "center" ? `:${dashes}:` : a === "right" ? `${dashes}:` : a === "left" ? `:${dashes}` : dashes;
      })
      .join(" | ") +
    " |";
  const rows = [line(t.header), delim, ...t.body.map(line)].map((r, i) => (i ? t.cont : t.prefix) + r);
  const text = rows.join("\n");
  const cellOffset = (row: number, col: number) => {
    const lineIdx = row === -1 ? 0 : row + 2;
    let off = 0;
    for (let i = 0; i < lineIdx; i++) off += rows[i].length + 1;
    off += (lineIdx ? t.cont : t.prefix).length + 2;
    for (let c = 0; c < col; c++) off += widths[c] + 3;
    return off;
  };
  return { text, cellOffset };
}

function apply(view: EditorView, t: Table, row: number, col: number) {
  const { text, cellOffset } = format(t);
  const anchor = t.from + cellOffset(row, Math.max(0, Math.min(col, t.header.length - 1)));
  view.dispatch({
    changes: { from: t.from, to: t.to, insert: text },
    selection: EditorSelection.cursor(anchor),
    userEvent: "input.table",
    scrollIntoView: true,
  });
  view.focus();
}

type TableOp = (t: Table) => { row: number; col: number } | null;

function tableCommand(op: TableOp) {
  return (view: EditorView): boolean => {
    const t = readTable(view.state, view.state.selection.main.head);
    if (!t) return false;
    const res = op(t);
    if (!res) return false;
    apply(view, t, res.row, res.col);
    return true;
  };
}

const empty = (t: Table) => t.header.map(() => "");
const bodyRow = (t: Table) => (t.row < 0 ? -1 : t.row);

export const tableOps = {
  addRowAbove: tableCommand((t) => {
    const r = bodyRow(t);
    if (r < 0) return null; // can't insert above the header
    t.body.splice(r, 0, empty(t));
    return { row: r, col: t.col };
  }),
  addRowBelow: tableCommand((t) => {
    const r = bodyRow(t) + 1;
    t.body.splice(r, 0, empty(t));
    return { row: r, col: t.col };
  }),
  deleteRow: tableCommand((t) => {
    const r = bodyRow(t);
    if (r < 0) return null;
    t.body.splice(r, 1);
    return { row: Math.min(r, t.body.length - 1), col: t.col };
  }),
  addColumnLeft: tableCommand((t) => {
    t.header.splice(t.col, 0, "");
    t.aligns.splice(t.col, 0, null);
    t.body.forEach((r) => r.splice(t.col, 0, ""));
    return { row: t.row === -2 ? -1 : t.row, col: t.col };
  }),
  addColumnRight: tableCommand((t) => {
    const c = t.col + 1;
    t.header.splice(c, 0, "");
    t.aligns.splice(c, 0, null);
    t.body.forEach((r) => r.splice(c, 0, ""));
    return { row: t.row === -2 ? -1 : t.row, col: c };
  }),
  deleteColumn: tableCommand((t) => {
    if (t.header.length <= 1) return null;
    t.header.splice(t.col, 1);
    t.aligns.splice(t.col, 1);
    t.body.forEach((r) => r.splice(t.col, 1));
    return { row: t.row === -2 ? -1 : t.row, col: Math.min(t.col, t.header.length - 1) };
  }),
  alignLeft: tableCommand((t) => ((t.aligns[t.col] = "left"), { row: t.row === -2 ? -1 : t.row, col: t.col })),
  alignCenter: tableCommand((t) => ((t.aligns[t.col] = "center"), { row: t.row === -2 ? -1 : t.row, col: t.col })),
  alignRight: tableCommand((t) => ((t.aligns[t.col] = "right"), { row: t.row === -2 ? -1 : t.row, col: t.col })),
  format: tableCommand((t) => ({ row: t.row === -2 ? -1 : t.row, col: t.col })),
};
