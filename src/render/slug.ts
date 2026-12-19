// Heading ids and `#fragment` links. Headings get GitHub-style ids
// ("Mi sección" → "mi-sección"). Every id that comes from a document is
// prefixed with ID_PREFIX by the sanitiser, so a document can't take over
// one of the app's own element ids.

export const ID_PREFIX = "user-content-";

/** GitHub-style slug: lower case, punctuation dropped, each space a hyphen. Accented letters stay. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/** Slugs for a document's headings in order; repeats get -1, -2…, as on GitHub. */
export function uniqueSlugs(texts: string[]): string[] {
  const seen = new Map<string, number>();
  return texts.map((text) => {
    const base = slugify(text);
    const n = seen.get(base);
    seen.set(base, (n ?? 0) + 1);
    return n === undefined ? base : `${base}-${n}`;
  });
}

/** `#My%20Heading` → "My Heading"; malformed escapes are kept as written. */
export function fragmentText(fragment: string): string {
  const f = fragment.replace(/^#/, "");
  try {
    return decodeURIComponent(f);
  } catch {
    return f;
  }
}

/**
 * The element a `#fragment` link points to: an exact id (footnotes, HTML
 * ids), or a heading by its slug, so both GitHub-style `#my-heading` and
 * Obsidian-style `#My%20Heading` links work.
 */
export function findAnchor(root: ParentNode, fragment: string): Element | null {
  const f = fragmentText(fragment);
  if (!f) return null;
  const byId = (id: string) => root.querySelector(`[id="${CSS.escape(id)}"]`);
  return byId(f) ?? byId(ID_PREFIX + f) ?? byId(ID_PREFIX + slugify(f));
}
