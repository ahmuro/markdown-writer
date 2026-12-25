// Spelling and grammar underlines. The checking happens elsewhere (Hunspell
// dictionaries in Rust, a LanguageTool server); this module finds the prose
// in the markdown, asks the backend about it, and draws the results.
//
// Spelling looks at the visible words only. Grammar works per paragraph:
// results are cached by paragraph text, so after an edit only the changed
// paragraphs are sent, grouped by their detected language.
import { syntaxTree } from "@codemirror/language";
import { StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { LruMap } from "../app/lru";

export type MatchKind = "spelling" | "grammar" | "style";

export interface GrammarMatch {
  /** Offsets relative to the paragraph. */
  rel: number;
  len: number;
  message: string;
  short: string;
  replacements: string[];
  rule: string;
  kind: MatchKind;
}

/** LanguageTool "annotated text": prose to check, markup to skip. */
export type AnnotationPiece = { text: string } | { markup: string; interpretAs?: string };

export interface ProofingBackend {
  spelling: boolean;
  grammar: boolean;
  /** Characters per grammar request. */
  maxChars: number;
  /** The words that are misspelled. */
  checkWords(words: string[]): Promise<string[]>;
  /** A LanguageTool language code per paragraph ("auto" when unsure). */
  detectLanguages(paragraphs: string[][]): Promise<string[]>;
  /** Raw matches; offsets index into the concatenated annotation. */
  checkGrammar(annotation: AnnotationPiece[], language: string): Promise<RawMatch[]>;
  onError(err: unknown): void;
}

export interface RawMatch {
  offset: number;
  length: number;
  message: string;
  shortMessage?: string;
  replacements?: { value: string }[];
  rule?: { id?: string; issueType?: string; category?: { id?: string } };
}

let backend: ProofingBackend | null = null;

export function setProofingBackend(b: ProofingBackend | null) {
  backend = b;
}

// Bounded, so a long session over many documents doesn't keep growing.
const wordCache = new LruMap<string, boolean>(50_000); // normalised word → misspelled
const ignoredWords = new Set<string>();
const ignoredMatches = new Set<string>(); // rule + matched text
const grammarCache = new LruMap<string, GrammarMatch[]>(2_000); // language + paragraph text
const paragraphLanguage = new LruMap<string, string>(5_000); // paragraph text → language

/** Forget cached results (after dictionaries or the server change). */
export function resetProofing(which: { spelling?: boolean; grammar?: boolean }) {
  if (which.spelling) wordCache.clear();
  if (which.grammar) {
    grammarCache.clear();
    paragraphLanguage.clear();
  }
}

/** Redraw (and re-check) after settings or ignore lists change. */
export const proofingRefresh = StateEffect.define<null>();

const norm = (w: string) => w.replace(/’/g, "'").normalize("NFC");

// ── Finding the prose ───────────────────────────────────────────────────

/** Never checked: code, math, links' targets, HTML, front matter… */
const SKIP = new Set([
  "InlineCode",
  "FencedCode",
  "CodeBlock",
  "BlockMath",
  "InlineMath",
  "URL",
  "Autolink",
  "HTMLTag",
  "HTMLBlock",
  "Comment",
  "CommentBlock",
  "LinkLabel",
  "LinkTitle",
  "Frontmatter",
  "Image",
  "Escape",
  "Entity",
  "Table",
]);
/** Markdown syntax inside prose. */
const MARKS = new Set([
  "HeaderMark",
  "EmphasisMark",
  "LinkMark",
  "CodeMark",
  "QuoteMark",
  "ListMark",
  "TaskMarker",
  "StrikethroughMark",
  "HighlightMark",
]);
/** Stand in for skipped inline content, so sentences still read naturally. */
const PLACEHOLDER: Record<string, string> = { InlineCode: "x", InlineMath: "x", URL: "x", Autolink: "x", HTMLCode: "x" };
/** HTML elements whose text isn't prose: key names, code, sample output. */
const CODE_TAGS = new Set(["kbd", "code", "samp", "var", "tt"]);

interface Span {
  from: number;
  to: number;
  name: string;
}

function excluded(state: EditorState, from: number, to: number): Span[] {
  const out: Span[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter(n) {
      if (SKIP.has(n.name)) {
        // a URL inside [text](url) is just markup
        const name = n.name === "URL" && n.node.parent?.name === "Link" ? "LinkTarget" : n.name;
        out.push({ from: n.from, to: n.to, name });
        return false;
      }
      if (n.name === "Link") {
        const open = state.sliceDoc(n.from, n.from + 2);
        if (open === "[!" || open === "[^") {
          out.push({ from: n.from, to: n.to, name: "Ref" }); // callout marker, footnote
          return false;
        }
      }
      if (MARKS.has(n.name)) out.push({ from: n.from, to: n.to, name: n.name });
    },
  });
  // <kbd>Ctrl</kbd>: skip the text between the tags as well. Read backwards,
  // so each opening tag meets the closing tag nearest after it.
  const tags = out.filter((s) => s.name === "HTMLTag");
  const closes = new Map<string, number>(); // tag name → end of its next closing tag
  for (let i = tags.length - 1; i >= 0; i--) {
    const m = /^<(?:\/([a-zA-Z]+)|([a-zA-Z]+)[\s>])/.exec(state.sliceDoc(tags[i].from, tags[i].to));
    const name = (m?.[1] ?? m?.[2])?.toLowerCase();
    if (!m || !name || !CODE_TAGS.has(name)) continue;
    const close = closes.get(name);
    if (m[1]) closes.set(name, tags[i].to);
    else if (close !== undefined) out.push({ from: tags[i].from, to: close, name: "HTMLCode" });
  }
  // Longest first where two start together, so the outer span wins.
  return out.sort((a, b) => a.from - b.from || b.to - a.to);
}

const WORD = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;

export interface Word {
  from: number;
  to: number;
  word: string;
}

function scanWords(state: EditorState, from: number, to: number, out: Word[]) {
  const text = state.sliceDoc(from, to);
  for (const m of text.matchAll(WORD)) {
    const w = m[0];
    const a = from + m.index!;
    const b = a + w.length;
    if (w.length < 2) continue;
    if (/\p{Lu}/u.test(w.slice(1))) continue; // ACRONYMS, camelCase
    const prev = state.sliceDoc(a - 1, a);
    const next = state.sliceDoc(b, b + 1);
    if (/[\p{N}_#@/\\]/u.test(prev) || /[\p{N}_/\\@]/u.test(next)) continue; // tags, paths, x2…
    if (prev === "." && /\p{L}/u.test(state.sliceDoc(a - 2, a - 1))) continue; // file.ext
    out.push({ from: a, to: b, word: w });
  }
}

/** Prose words between `from` and `to`. */
export function wordsIn(state: EditorState, from: number, to: number): Word[] {
  const out: Word[] = [];
  let pos = from;
  for (const s of excluded(state, from, to)) {
    if (s.from > pos) scanWords(state, pos, Math.min(s.from, to), out);
    pos = Math.max(pos, s.to);
  }
  if (pos < to) scanWords(state, pos, to, out);
  return out;
}

// ── Spelling ────────────────────────────────────────────────────────────

const misspelledMark = Decoration.mark({ class: "cm-misspelled" });

const spellPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet = Decoration.none;
    timer = 0;
    gone = false;
    constructor(view: EditorView) {
      this.build(view);
      this.schedule(view, 80);
    }
    update(u: ViewUpdate) {
      const refresh = u.transactions.some((tr) => tr.effects.some((e) => e.is(proofingRefresh)));
      if (u.docChanged || u.viewportChanged || refresh || u.selectionSet || u.focusChanged) this.build(u.view);
      if (u.docChanged || u.viewportChanged || refresh) this.schedule(u.view, u.docChanged ? 350 : 60);
    }
    build(view: EditorView) {
      if (!backend?.spelling) {
        this.decorations = Decoration.none;
        return;
      }
      const head = view.state.selection.main.head;
      const out: Range<Decoration>[] = [];
      for (const { from, to } of view.visibleRanges) {
        for (const w of wordsIn(view.state, from, to)) {
          // leave the word being typed alone
          if (view.hasFocus && w.from <= head && head <= w.to) continue;
          const key = norm(w.word);
          if (wordCache.get(key) && !ignoredWords.has(key)) out.push(misspelledMark.range(w.from, w.to));
        }
      }
      this.decorations = Decoration.set(out, true);
    }
    schedule(view: EditorView, delay: number) {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.check(view), delay);
    }
    async check(view: EditorView) {
      if (!backend?.spelling || this.gone) return;
      const unknown = new Set<string>();
      for (const { from, to } of view.visibleRanges) {
        for (const w of wordsIn(view.state, from, to)) {
          const key = norm(w.word);
          if (!wordCache.has(key)) unknown.add(key);
        }
      }
      if (!unknown.size) return;
      const list = [...unknown];
      try {
        const bad = new Set(await backend.checkWords(list));
        for (const w of list) wordCache.set(w, bad.has(w));
      } catch (err) {
        backend?.onError(err);
        return;
      }
      if (!this.gone) view.dispatch({ effects: proofingRefresh.of(null) });
    }
    destroy() {
      this.gone = true;
      clearTimeout(this.timer);
    }
  },
  { decorations: (v) => v.decorations },
);

// ── Grammar ─────────────────────────────────────────────────────────────

interface Paragraph {
  from: number;
  to: number;
  text: string;
  pieces: AnnotationPiece[];
  words: string[];
}

const TEXT_BLOCK = /^(Paragraph|ATXHeading[1-6]|SetextHeading[12])$/;
const NOT_PROSE = new Set(["FencedCode", "CodeBlock", "BlockMath", "HTMLBlock", "CommentBlock", "Frontmatter", "Table", "LinkReference"]);

function paragraphs(state: EditorState): Paragraph[] {
  const out: Paragraph[] = [];
  syntaxTree(state).iterate({
    enter(n) {
      if (NOT_PROSE.has(n.name)) return false;
      if (!TEXT_BLOCK.test(n.name)) return;
      const pieces: AnnotationPiece[] = [];
      let pos = n.from;
      for (const s of excluded(state, n.from, n.to)) {
        if (s.from > pos) pieces.push({ text: state.sliceDoc(pos, s.from) });
        const from = Math.max(pos, s.from);
        if (s.to > from) pieces.push({ markup: state.sliceDoc(from, s.to), interpretAs: PLACEHOLDER[s.name] ?? "" });
        pos = Math.max(pos, s.to);
      }
      if (pos < n.to) pieces.push({ text: state.sliceDoc(pos, n.to) });
      const text = state.sliceDoc(n.from, n.to);
      const words = wordsIn(state, n.from, n.to).map((w) => norm(w.word));
      if (words.length >= 2) out.push({ from: n.from, to: n.to, text, pieces, words });
      return false;
    },
  });
  return out;
}

function matchKind(m: RawMatch): MatchKind {
  const cat = m.rule?.category?.id ?? "";
  const issue = m.rule?.issueType ?? "";
  if (cat === "TYPOS" || issue === "misspelling") return "spelling";
  if (issue === "style" || issue === "typographical" || /STYLE|TYPOGRAPHY|REDUNDANCY|PLAIN_ENGLISH/.test(cat)) return "style";
  return "grammar";
}

const setGrammar = StateEffect.define<DecorationSet>();
/** Quiet time after the last edit before grammar is checked. */
const PAUSE = 1500;

export interface GrammarHit {
  from: number;
  to: number;
  match: GrammarMatch;
}

const grammarField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) if (e.is(setGrammar)) return e.value;
    if (!tr.docChanged) return deco;
    const touched: [number, number][] = [];
    tr.changes.iterChangedRanges((_fa, _ta, fromB, toB) => touched.push([fromB, toB]));
    // Edited text loses its marks until it has been checked again.
    return deco.map(tr.changes).update({ filter: (f, t) => !touched.some(([a, b]) => f <= b && t >= a) });
  },
  provide: (f) => EditorView.decorations.from(f),
});

function grammarDecorations(state: EditorState): DecorationSet {
  const marks: Range<Decoration>[] = [];
  for (const p of paragraphs(state)) {
    const lang = paragraphLanguage.get(p.text);
    const found = lang ? grammarCache.get(lang + "\u0000" + p.text) : undefined;
    if (!found) continue;
    for (const m of found) {
      const from = p.from + m.rel;
      const to = Math.min(from + m.len, p.to);
      if (to <= from) continue;
      const text = state.sliceDoc(from, to);
      if (ignoredMatches.has(m.rule + "\u0000" + text)) continue;
      // The dictionaries already underline this one.
      if (m.kind === "spelling" && backend?.spelling && wordCache.get(norm(text))) continue;
      if (m.kind === "spelling" && ignoredWords.has(norm(text))) continue;
      marks.push(
        Decoration.mark({
          class: m.kind === "spelling" ? "cm-misspelled" : m.kind === "style" ? "cm-style-issue" : "cm-grammar-issue",
          attributes: { title: m.message },
          match: m,
        }).range(from, to),
      );
    }
  }
  return Decoration.set(marks, true);
}

const grammarPlugin = ViewPlugin.fromClass(
  class {
    timer = 0;
    running = false;
    again = false;
    gone = false;
    lastEdit = 0;
    constructor(view: EditorView) {
      this.schedule(view, 600);
    }
    update(u: ViewUpdate) {
      const refresh = u.transactions.some((tr) => tr.effects.some((e) => e.is(proofingRefresh)));
      if (u.docChanged) this.lastEdit = Date.now();
      // Wait for a pause in typing before sending anything.
      if (u.docChanged || refresh) this.schedule(u.view, Math.max(50, PAUSE - (Date.now() - this.lastEdit)));
    }
    schedule(view: EditorView, delay: number) {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.run(view), delay);
    }
    async run(view: EditorView) {
      if (this.gone) return;
      if (!backend?.grammar) {
        if (view.state.field(grammarField).size) view.dispatch({ effects: setGrammar.of(Decoration.none) });
        return;
      }
      if (this.running) {
        this.again = true;
        return;
      }
      this.running = true;
      try {
        const paras = paragraphs(view.state);
        const unknown = paras.filter((p) => !paragraphLanguage.has(p.text));
        if (unknown.length) {
          const langs = await backend.detectLanguages(unknown.map((p) => p.words.slice(0, 40)));
          unknown.forEach((p, i) => paragraphLanguage.set(p.text, langs[i] ?? "auto"));
        }
        const todo = new Map<string, Paragraph[]>();
        for (const p of paras) {
          const lang = paragraphLanguage.get(p.text)!;
          if (grammarCache.has(lang + "\u0000" + p.text)) continue;
          if (!todo.has(lang)) todo.set(lang, []);
          todo.get(lang)!.push(p);
        }
        for (const [lang, list] of todo) await this.checkGroup(lang, list);
        if (!this.gone) view.dispatch({ effects: setGrammar.of(grammarDecorations(view.state)) });
      } catch (err) {
        backend?.onError(err);
      } finally {
        this.running = false;
        if (this.again) {
          this.again = false;
          this.schedule(view, 200);
        }
      }
    }
    /** Send paragraphs of one language, in requests of at most maxChars. */
    async checkGroup(lang: string, list: Paragraph[]) {
      const limit = backend!.maxChars;
      let batch: Paragraph[] = [];
      let size = 0;
      const flush = async () => {
        if (!batch.length) return;
        const current = batch;
        batch = [];
        size = 0;
        const annotation: AnnotationPiece[] = [];
        const starts: number[] = [];
        let offset = 0;
        for (const p of current) {
          if (annotation.length) {
            annotation.push({ markup: "\n\n", interpretAs: "\n\n" });
            offset += 2;
          }
          starts.push(offset);
          annotation.push(...p.pieces);
          offset += p.text.length;
        }
        const raw = await backend!.checkGrammar(annotation, lang);
        const found: GrammarMatch[][] = current.map(() => []);
        for (const m of raw) {
          let i = starts.length - 1;
          while (i > 0 && starts[i] > m.offset) i--;
          const rel = m.offset - starts[i];
          if (rel < 0 || rel + m.length > current[i].text.length) continue;
          found[i].push({
            rel,
            len: m.length,
            message: m.message,
            short: m.shortMessage || "",
            replacements: (m.replacements ?? []).slice(0, 6).map((r) => r.value),
            rule: m.rule?.id ?? "",
            kind: matchKind(m),
          });
        }
        current.forEach((p, i) => grammarCache.set(lang + "\u0000" + p.text, found[i]));
      };
      for (const p of list) {
        // Longer than the server accepts in one request: it would only come
        // back "too long" (and fail the paragraphs sent with it), so it's
        // left unchecked.
        if (p.text.length > limit) {
          grammarCache.set(lang + "\u0000" + p.text, []);
          continue;
        }
        if (size + p.text.length > limit && batch.length) await flush();
        batch.push(p);
        size += p.text.length + 2;
      }
      await flush();
    }
    destroy() {
      this.gone = true;
      clearTimeout(this.timer);
    }
  },
);

// ── Context menu support ────────────────────────────────────────────────

export type ProofingHit =
  | { kind: "spelling"; from: number; to: number; word: string }
  | { kind: "grammar"; from: number; to: number; match: GrammarMatch };

/** The underlined issue at `pos`, if any. */
export function proofingAt(view: EditorView, pos: number): ProofingHit | null {
  let hit: ProofingHit | null = null;
  view.state.field(grammarField, false)?.between(pos, pos, (from, to, value) => {
    const match = (value.spec as { match?: GrammarMatch }).match;
    if (match && from <= pos && pos <= to) {
      hit = { kind: "grammar", from, to, match };
      return false;
    }
  });
  if (hit) return hit;
  if (!backend?.spelling) return null;
  const line = view.state.doc.lineAt(pos);
  for (const w of wordsIn(view.state, line.from, line.to)) {
    if (w.from <= pos && pos <= w.to && wordCache.get(norm(w.word)) && !ignoredWords.has(norm(w.word))) {
      return { kind: "spelling", from: w.from, to: w.to, word: w.word };
    }
  }
  return null;
}

export function ignoreWord(word: string) {
  ignoredWords.add(norm(word));
}

/** After "Add to dictionary": the word is fine from now on. */
export function acceptWord(word: string) {
  wordCache.set(norm(word), false);
}

export function ignoreMatch(view: EditorView, hit: Extract<ProofingHit, { kind: "grammar" }>) {
  ignoredMatches.add(hit.match.rule + "\u0000" + view.state.sliceDoc(hit.from, hit.to));
}

export function refreshProofing(view: EditorView) {
  view.dispatch({ effects: proofingRefresh.of(null) });
}

export function proofing(): Extension {
  return [grammarField, spellPlugin, grammarPlugin];
}
