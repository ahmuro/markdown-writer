// The document's headings, for the outline and for `#heading` links.
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { fragmentText, slugify, uniqueSlugs } from "../render/slug";

export interface Heading {
  level: number;
  /** As shown: without the markers and inline formatting. */
  text: string;
  from: number;
}

export function collectHeadings(state: EditorState): Heading[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);
  const out: Heading[] = [];
  tree.iterate({
    enter(node) {
      const m = /^(ATX|Setext)Heading(\d)$/.exec(node.name);
      if (m) {
        let text = state.sliceDoc(node.from, node.to);
        text = m[1] === "ATX" ? text.replace(/^#+\s*/, "").replace(/\s+#+\s*$/, "") : text.split("\n")[0];
        text = text.replace(/[*_~=`$]/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim();
        out.push({ level: +m[2], text, from: node.from });
        return false;
      }
      return ["Document", "Blockquote", "BulletList", "OrderedList", "ListItem"].includes(node.name);
    },
  });
  return out;
}

/** The heading a `#fragment` link points to, by the same ids the reading view gives headings. */
export function headingFor(state: EditorState, fragment: string): Heading | null {
  const headings = collectHeadings(state);
  const slugs = uniqueSlugs(headings.map((h) => h.text));
  const f = fragmentText(fragment);
  const i = slugs.indexOf(f) >= 0 ? slugs.indexOf(f) : slugs.indexOf(slugify(f));
  return i >= 0 ? headings[i] : null;
}
