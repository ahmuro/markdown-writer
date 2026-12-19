import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { indentUnit, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, Prec, type Extension } from "@codemirror/state";
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightSpecialChars,
  highlightTrailingWhitespace,
  highlightWhitespace,
  keymap,
  lineNumbers,
  placeholder,
  type ViewUpdate,
} from "@codemirror/view";
import type { MermaidTheme } from "../render/mermaid";
import {
  insertCodeBlock,
  insertLink,
  insertMathBlock,
  setHeading,
  toggleInline,
  toggleList,
} from "./commands";
import { hasMod } from "../app/platform";
import { docPathFacet, livePreview, mermaidThemeFacet, refreshPreview } from "./livepreview";
import { proofing } from "./proofing";
import { openLinkFacet } from "./widgets";
import { FrontmatterSyntax, HighlightSyntax, MathSyntax } from "./syntax";
import { tagCompletions } from "./tags";
import { editorTheme, markdownHighlight } from "./theme";

export interface EditorHooks {
  onUpdate(update: ViewUpdate): void;
  onPaste(event: ClipboardEvent, view: EditorView): boolean;
  onContextMenu(event: MouseEvent, view: EditorView): boolean;
  onOpenLink(href: string): void;
}

export interface EditorOptions {
  content: string;
  docPath: string | null;
  mermaidTheme: MermaidTheme;
  /** Raw source view: no live preview, monospace, visible whitespace. */
  source?: boolean;
  hooks: EditorHooks;
}

const formatKeymap = keymap.of([
  { key: "Mod-b", run: toggleInline("**") },
  { key: "Mod-i", run: toggleInline("*") },
  { key: "Mod-Shift-x", run: toggleInline("~~") },
  { key: "Mod-Shift-h", run: toggleInline("==") },
  { key: "Mod-`", run: toggleInline("`") },
  { key: "Mod-m", run: toggleInline("$") },
  { key: "Mod-Shift-m", run: insertMathBlock },
  { key: "Mod-Shift-c", run: insertCodeBlock },
  { key: "Mod-k", run: insertLink },
  { key: "Mod-l", run: toggleList("task") },
  { key: "Mod-Shift-8", run: toggleList("bullet") },
  { key: "Mod-Shift-7", run: toggleList("ordered") },
  { key: "Mod-0", run: setHeading(0) },
  ...[1, 2, 3, 4, 5, 6].map((n) => ({ key: `Mod-${n}`, run: setHeading(n) })),
]);

export class Editor {
  readonly view: EditorView;
  private docPathC = new Compartment();
  private themeC = new Compartment();
  private previewC = new Compartment();
  private sourceC = new Compartment();

  constructor(parent: HTMLElement, opts: EditorOptions) {
    const { hooks } = opts;
    const extensions: Extension[] = [
      this.previewC.of(opts.source ? [] : livePreview()),
      this.sourceC.of(opts.source ? sourceView() : []),
      this.docPathC.of(docPathFacet.of(opts.docPath)),
      openLinkFacet.of((href) => hooks.onOpenLink(href)),
      this.themeC.of(mermaidThemeFacet.of(opts.mermaidTheme)),
      // Spelling comes from proofing (our own dictionaries), not WebKit's.
      EditorView.contentAttributes.of({ spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
      proofing(),
      autocompletion({ override: [tagCompletions], icons: false, activateOnTyping: true }),
      history(),
      drawSelection(),
      dropCursor(),
      highlightSpecialChars(),
      EditorState.allowMultipleSelections.of(true),
      EditorState.tabSize.of(4),
      indentUnit.of("\t"),
      closeBrackets(),
      markdownLanguage.data.of({ closeBrackets: { brackets: ["(", "[", "{"] } }),
      search({ top: true }),
      markdown({
        base: markdownLanguage,
        codeLanguages: languages,
        extensions: [FrontmatterSyntax, MathSyntax, HighlightSyntax],
      }),
      syntaxHighlighting(markdownHighlight),
      editorTheme,
      EditorView.lineWrapping,
      placeholder("Start writing…"),
      Prec.high(formatKeymap),
      keymap.of([...closeBracketsKeymap, ...completionKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
      EditorView.updateListener.of((u) => hooks.onUpdate(u)),
      EditorView.domEventHandlers({
        paste: (e, view) => hooks.onPaste(e, view),
        contextmenu: (e, view) => hooks.onContextMenu(e, view),
        mousedown: (e) => {
          if (!hasMod(e) || e.button !== 0) return false;
          const link = (e.target as HTMLElement).closest<HTMLElement>("[data-href]");
          if (!link) return false;
          e.preventDefault();
          hooks.onOpenLink(link.dataset.href!);
          return true;
        },
      }),
    ];

    this.view = new EditorView({
      parent,
      state: EditorState.create({ doc: opts.content, extensions }),
    });
  }

  setDocPath(path: string | null) {
    this.view.dispatch({ effects: this.docPathC.reconfigure(docPathFacet.of(path)) });
  }

  setMermaidTheme(theme: MermaidTheme) {
    this.view.dispatch({ effects: this.themeC.reconfigure(mermaidThemeFacet.of(theme)) });
  }

  /** Switch between live preview and the raw source view. */
  setSourceView(on: boolean) {
    this.view.dispatch({
      effects: [this.previewC.reconfigure(on ? [] : livePreview()), this.sourceC.reconfigure(on ? sourceView() : [])],
    });
  }

  refresh() {
    this.view.dispatch({ effects: refreshPreview.of(null) });
  }

  destroy() {
    this.view.destroy();
  }
}

/** Everything exactly as written: line numbers, spaces as dots, tabs as arrows, trailing spaces marked. */
function sourceView(): Extension {
  return [
    lineNumbers(),
    highlightWhitespace(),
    highlightTrailingWhitespace(),
    EditorView.editorAttributes.of({ class: "cm-source-view" }),
  ];
}
