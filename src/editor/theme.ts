import { HighlightStyle } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { highlightTag, mathTag } from "./syntax";

// Layout and typography live in CSS variables so themes and settings can
// change them without reconfiguring the editor.
export const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--bg)",
    color: "var(--text)",
    fontSize: "var(--font-size)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-text)",
    lineHeight: "var(--line-height)",
    padding: "0 var(--page-pad)",
  },
  ".cm-content": {
    maxWidth: "var(--line-width)",
    width: "100%",
    margin: "0 auto",
    padding: "28px 0 45vh",
    caretColor: "var(--caret)",
  },
  ".cm-line": { padding: "0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--caret)", borderLeftWidth: "2px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
    { backgroundColor: "var(--selection) !important" },
  // CodeMirror draws the selection beneath the text, where code blocks and
  // other shaded lines would hide it; it's translucent, so draw it on top.
  // Clicks must go through to the text, or clicking (and right-clicking)
  // the selected text would reach the highlight instead of the editor.
  ".cm-selectionLayer": { zIndex: "2 !important", pointerEvents: "none" },
  ".cm-placeholder": { color: "var(--text-faint)", fontStyle: "italic" },
  ".cm-searchMatch": { backgroundColor: "var(--search-match)", borderRadius: "2px" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--search-match-active)" },
  ".cm-panels": { backgroundColor: "var(--bg-secondary)", color: "var(--text)", fontFamily: "var(--font-ui)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-tooltip": { backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)", color: "var(--text)" },
});

export const markdownHighlight = HighlightStyle.define([
  { tag: t.heading, fontWeight: "700", fontFamily: "var(--font-heading)", color: "var(--heading)" },
  { tag: t.strong, fontWeight: "700", color: "var(--text-strong)" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.link, color: "var(--link)" },
  { tag: t.url, color: "var(--text-faint)" },
  { tag: t.monospace, fontFamily: "var(--font-mono)", fontSize: "0.88em" },
  // callouts override this, since their body reads as normal text
  { tag: t.quote, color: "var(--quote-color, var(--text-muted))" },
  { tag: t.processingInstruction, color: "var(--text-faint)" },
  { tag: t.contentSeparator, color: "var(--text-faint)" },
  { tag: mathTag, color: "var(--math-source)", fontFamily: "var(--font-mono)", fontSize: "0.88em" },
  { tag: highlightTag, backgroundColor: "var(--highlight-bg)", color: "var(--highlight-text)" },
  // code
  { tag: [t.keyword, t.modifier, t.operatorKeyword, t.controlKeyword, t.definitionKeyword], color: "var(--code-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: "var(--code-string)" },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit], color: "var(--code-number)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--code-comment)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: "var(--code-function)" },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], color: "var(--code-type)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--code-property)" },
  { tag: [t.tagName, t.angleBracket], color: "var(--code-tag)" },
  { tag: [t.variableName, t.self], color: "var(--code-variable)" },
  { tag: [t.meta, t.annotation], color: "var(--code-meta)" },
  { tag: t.invalid, color: "var(--error)" },
]);
