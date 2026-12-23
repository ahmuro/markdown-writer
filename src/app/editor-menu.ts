// Right-click menus. The editor's has formatting, paragraph styles, inserts,
// table editing and clipboard actions; the reading view's has copying and
// links.
import { syntaxTree } from "@codemirror/language";
import { EditorSelection } from "@codemirror/state";
import { invoke } from "@tauri-apps/api/core";
import type { EditorView } from "@codemirror/view";
import {
  clearFormatting,
  insertCallout,
  insertCodeBlock,
  insertFrontmatter,
  insertFootnote,
  insertHorizontalRule,
  insertLink,
  insertMathBlock,
  insertMermaid,
  insertTable,
  MERMAID_TEMPLATES,
  setHeading,
  toggleInline,
  toggleList,
  toggleQuote,
} from "../editor/commands";
import { acceptWord, ignoreMatch, ignoreWord, proofingAt, type ProofingHit } from "../editor/proofing";
import { inTable, tableOps } from "../editor/tables";
import { CALLOUT_TYPES } from "../render/callouts";
import { tableCellAt } from "../editor/widgets";
import { clipboardFiles, pasteFromSystem, pickAndInsertImage, requestPlainPaste } from "./images";
import { showMenu, type MenuEntry } from "./menu";
import { showError } from "./modal";
import { isMac, shortcutLabel } from "./platform";
import { refreshAllProofing } from "./proofing";
import { followReadingLink, openLink, selectReading, setMode, type Doc } from "./workspace";

const run = (view: EditorView, cmd: (v: EditorView) => boolean) => () => {
  cmd(view);
};

function linkAt(view: EditorView, pos: number): string | null {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(view.state).resolveInner(pos, 1); n; n = n.parent) {
    if (n.name === "Link" || n.name === "Autolink" || n.name === "Image") {
      const url = n.getChild("URL");
      return url ? view.state.sliceDoc(url.from, url.to) : null;
    }
    if (n.name === "URL") return view.state.sliceDoc(n.from, n.to);
  }
  return null;
}

/** The clipboard's text. Copied files have no text the page can see, so
 * they paste as their paths. */
async function clipboardText(): Promise<string> {
  return (await navigator.clipboard.readText()) || (await clipboardFiles()).join("\n");
}

/** The menu's Paste and Paste as plain text. macOS's WebKit shows its own
 * "Paste" button before the page may read the clipboard, and doesn't pass
 * images on, so on a Mac the app reads the clipboard itself. */
async function paste(doc: Doc, plain: boolean) {
  const view = doc.view;
  view.focus();
  if (isMac) return pasteFromSystem(doc, plain, true);
  if (plain) {
    try {
      const text = await clipboardText();
      view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });
      return;
    } catch {
      requestPlainPaste();
    }
  }
  if (!document.execCommand("paste")) {
    try {
      const text = await clipboardText();
      view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });
    } catch (err) {
      showError(`Paste isn't available here. Use ${shortcutLabel("Ctrl+V")} instead.`);
      void err;
    }
  }
}

export function pastePlain(doc: Doc) {
  return paste(doc, true);
}

export function formatSubmenu(view: EditorView): MenuEntry[] {
  return [
    { label: "Bold", icon: "bold", shortcut: "Ctrl+B", action: run(view, toggleInline("**")) },
    { label: "Italic", icon: "italic", shortcut: "Ctrl+I", action: run(view, toggleInline("*")) },
    { label: "Strikethrough", icon: "strikethrough", shortcut: "Ctrl+Shift+X", action: run(view, toggleInline("~~")) },
    { label: "Highlight", icon: "highlighter", shortcut: "Ctrl+Shift+H", action: run(view, toggleInline("==")) },
    { label: "Code", icon: "code", shortcut: "Ctrl+`", action: run(view, toggleInline("`")) },
    { label: "Math", icon: "sigma", shortcut: "Ctrl+M", action: run(view, toggleInline("$")) },
    "separator",
    { label: "Clear formatting", icon: "eraser", action: run(view, clearFormatting) },
  ];
}

export function paragraphSubmenu(view: EditorView): MenuEntry[] {
  return [
    { label: "Bullet list", icon: "list", shortcut: "Ctrl+Shift+8", action: run(view, toggleList("bullet")) },
    { label: "Numbered list", icon: "list-ordered", shortcut: "Ctrl+Shift+7", action: run(view, toggleList("ordered")) },
    { label: "Task list", icon: "list-todo", shortcut: "Ctrl+L", action: run(view, toggleList("task")) },
    "separator",
    ...([1, 2, 3, 4, 5, 6] as const).map((n) => ({
      label: `Heading ${n}`,
      icon: `h${n}` as const,
      shortcut: `Ctrl+${n}`,
      action: run(view, setHeading(n)),
    })),
    { label: "Body", icon: "pilcrow", shortcut: "Ctrl+0", action: run(view, setHeading(0)) },
    "separator",
    { label: "Quote", icon: "quote", action: run(view, toggleQuote) },
  ];
}

export function insertSubmenu(view: EditorView, doc: Doc): MenuEntry[] {
  return [
    { label: "Link", icon: "link", shortcut: "Ctrl+K", action: run(view, insertLink) },
    { label: "Image from file…", icon: "image", action: () => void pickAndInsertImage(doc) },
    { label: "Table", icon: "table", action: run(view, insertTable()) },
    {
      label: "Callout",
      icon: "callout",
      submenu: Object.entries(CALLOUT_TYPES).map(([type, def]) => ({
        label: def.label,
        action: run(view, insertCallout(type)),
      })),
    },
    "separator",
    { label: "Code block", icon: "square-code", shortcut: "Ctrl+Shift+C", action: run(view, insertCodeBlock) },
    { label: "Math block", icon: "square-function", shortcut: "Ctrl+Shift+M", action: run(view, insertMathBlock) },
    {
      label: "Mermaid diagram",
      icon: "workflow",
      submenu: Object.keys(MERMAID_TEMPLATES).map((k) => ({ label: k, action: run(view, insertMermaid(k)) })),
    },
    "separator",
    { label: "Footnote", icon: "superscript", action: run(view, insertFootnote) },
    { label: "Properties (front matter)", icon: "tag", action: run(view, insertFrontmatter) },
    { label: "Horizontal rule", icon: "hr", action: run(view, insertHorizontalRule) },
  ];
}

function tableSubmenu(view: EditorView): MenuEntry[] {
  return [
    { label: "Add row above", icon: "add-row-above", action: run(view, tableOps.addRowAbove) },
    { label: "Add row below", icon: "add-row-below", action: run(view, tableOps.addRowBelow) },
    { label: "Add column left", icon: "add-col-left", action: run(view, tableOps.addColumnLeft) },
    { label: "Add column right", icon: "add-col-right", action: run(view, tableOps.addColumnRight) },
    "separator",
    { label: "Align left", icon: "align-left", action: run(view, tableOps.alignLeft) },
    { label: "Align center", icon: "align-center", action: run(view, tableOps.alignCenter) },
    { label: "Align right", icon: "align-right", action: run(view, tableOps.alignRight) },
    { label: "Tidy columns", icon: "table", action: run(view, tableOps.format) },
    "separator",
    { label: "Delete row", icon: "trash", danger: true, action: run(view, tableOps.deleteRow) },
    { label: "Delete column", icon: "trash", danger: true, action: run(view, tableOps.deleteColumn) },
  ];
}

function replaceRange(view: EditorView, from: number, to: number, text: string) {
  view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: "input.complete" });
  view.focus();
}

/** Suggestions and actions for an underlined word or grammar issue. */
async function proofingEntries(view: EditorView, hit: ProofingHit): Promise<MenuEntry[]> {
  const { from, to } = hit;
  if (hit.kind === "spelling") {
    const word = hit.word;
    const suggestions = await Promise.race([
      invoke<string[]>("spell_suggest", { word }).catch(() => []),
      new Promise<string[]>((r) => setTimeout(() => r([]), 1500)),
    ]);
    return [
      ...(suggestions.length
        ? suggestions.slice(0, 6).map((s) => ({ label: s, action: () => replaceRange(view, from, to, s) }))
        : [{ label: "No suggestions", disabled: true }]),
      "separator",
      {
        label: `Add “${word}” to dictionary`,
        icon: "book-plus",
        action: () =>
          void invoke("spell_add_word", { word })
            .then(() => {
              acceptWord(word);
              refreshAllProofing();
            })
            .catch(showError),
      },
      {
        label: "Ignore",
        icon: "eye-off",
        action: () => {
          ignoreWord(word);
          refreshAllProofing();
        },
      },
      "separator",
    ];
  }
  const m = hit.match;
  return [
    { note: m.message },
    ...m.replacements.slice(0, 5).map((r) => ({ label: r === "" ? "(remove)" : r, action: () => replaceRange(view, from, to, r) })),
    {
      label: "Ignore",
      icon: "eye-off",
      action: () => {
        ignoreMatch(view, hit);
        refreshAllProofing();
      },
    },
    "separator",
  ];
}

export function showEditorMenu(doc: Doc, e: MouseEvent, view: EditorView): boolean {
  // Shift+right-click shows the native menu.
  if (e.shiftKey) return false;
  e.preventDefault();
  const target = e.target as HTMLElement;

  // Put the cursor where the user clicked unless it's inside the selection.
  const cell = tableCellAt(target, view);
  const pos = cell ?? view.posAtCoords({ x: e.clientX, y: e.clientY });
  if (pos !== null) {
    const inSelection = view.state.selection.ranges.some((r) => !r.empty && r.from <= pos && r.to >= pos);
    if (!inSelection) view.dispatch({ selection: EditorSelection.cursor(pos) });
  }
  view.focus();

  const sel = view.state.selection.main;
  const hasSelection = !sel.empty;
  const href = target.closest<HTMLElement>("[data-href]")?.dataset.href ?? linkAt(view, sel.head);

  const entries: MenuEntry[] = [];
  if (href) {
    entries.push(
      { label: "Open link", icon: "external-link", shortcut: "Ctrl+Click", action: () => void openLink(href, doc) },
      { label: "Copy link address", icon: "link", action: () => void navigator.clipboard.writeText(href) },
      "separator",
    );
  }
  if (inTable(view.state)) entries.push({ label: "Table", icon: "table", submenu: tableSubmenu(view) }, "separator");

  entries.push(
    { label: "Format", icon: "type", submenu: formatSubmenu(view) },
    { label: "Paragraph", icon: "pilcrow", submenu: paragraphSubmenu(view) },
    { label: "Insert", icon: "plus", submenu: insertSubmenu(view, doc) },
    "separator",
    { label: "Cut", icon: "scissors", shortcut: "Ctrl+X", disabled: !hasSelection, action: () => void document.execCommand("cut") },
    { label: "Copy", icon: "copy", shortcut: "Ctrl+C", disabled: !hasSelection, action: () => void document.execCommand("copy") },
    { label: "Paste", icon: "paste", shortcut: "Ctrl+V", action: () => void paste(doc, false) },
    { label: "Paste as plain text", icon: "paste-plain", shortcut: "Ctrl+Shift+V", action: () => void paste(doc, true) },
    "separator",
    {
      label: "Select all",
      icon: "select-all",
      shortcut: "Ctrl+A",
      action: () => {
        view.dispatch({ selection: EditorSelection.single(0, view.state.doc.length) });
        view.focus();
      },
    },
  );
  const hit = pos !== null ? proofingAt(view, pos) : null;
  if (!hit) {
    showMenu(entries, e.clientX, e.clientY);
    return true;
  }
  void proofingEntries(view, hit).then((extra) => showMenu([...extra, ...entries], e.clientX, e.clientY));
  return true;
}

export function showReadingMenu(doc: Doc, e: MouseEvent) {
  e.preventDefault();
  const sel = window.getSelection();
  const hasSelection = !!sel && !sel.isCollapsed && doc.rendered.contains(sel.anchorNode);
  const href = (e.target as HTMLElement).closest("a[href]")?.getAttribute("href");

  const entries: MenuEntry[] = [];
  if (href) {
    entries.push(
      { label: "Open link", icon: "external-link", action: () => followReadingLink(doc, href) },
      { label: "Copy link address", icon: "link", action: () => void navigator.clipboard.writeText(href) },
      "separator",
    );
  }
  entries.push(
    { label: "Copy", icon: "copy", shortcut: "Ctrl+C", disabled: !hasSelection, action: () => void document.execCommand("copy") },
    { label: "Select all", icon: "select-all", shortcut: "Ctrl+A", action: () => selectReading(doc) },
    "separator",
    { label: "Edit", icon: "pencil", action: () => void setMode(doc, "edit") },
  );
  showMenu(entries, e.clientX, e.clientY);
}
