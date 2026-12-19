// Copying from the reading view, and its code blocks' Copy buttons.
//
// Formulas copy as their LaTeX source: the
// rendered glyphs come out as a jumble ("πr" and a lone "2" for
// $\pi r^2$). Diagrams copy as their Mermaid source rather than a column of
// label words, and checkboxes as [ ] and [x]. Code blocks' language labels
// are left out, and the plain text has a blank line between paragraphs,
// lists, code blocks and tables.

/** Parts of the page that aren't document text. */
const CHROME = ".code-header, .code-lang";

/**
 * Gives each code block a header with its language and a Copy button, as in
 * the editor. The header sits in a wrapper around the block rather than in
 * it, so it stays put when a long line scrolls the code sideways.
 */
export function addCodeCopyButtons(root: HTMLElement) {
  root.querySelectorAll<HTMLPreElement>("pre").forEach((pre) => {
    const code = pre.querySelector(":scope > code");
    if (!code || pre.parentElement?.classList.contains("code-wrap")) return;
    const wrap = document.createElement("div");
    wrap.className = "code-wrap";
    const header = document.createElement("span");
    header.className = "code-header";
    const lang = pre.querySelector(":scope > .code-lang");
    if (lang) header.append(lang);
    const copy = document.createElement("button");
    copy.className = "code-copy";
    copy.textContent = "Copy";
    // Keep the page's selection and focus as they are.
    copy.addEventListener("mousedown", (e) => e.preventDefault());
    copy.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      // The last line break isn't shown, so it isn't copied either.
      const text = (code.textContent ?? "").replace(/\n$/, "");
      void navigator.clipboard.writeText(text).then(() => {
        copy.textContent = "Copied";
        setTimeout(() => (copy.textContent = "Copy"), 1200);
      });
    });
    header.append(copy);
    pre.replaceWith(wrap);
    wrap.append(header, pre);
  });
}
/** Rendered things that copy as their source. */
const HAS_SOURCE = "[data-tex], [data-mermaid-source]";

/** The formula or diagram that `node` is part of, if any. */
function sourceOf(node: Node): HTMLElement | null {
  const el = node instanceof Element ? node : node.parentElement;
  return el?.closest<HTMLElement>(HAS_SOURCE) ?? null;
}

export function copyFromReading(e: ClipboardEvent, root: HTMLElement) {
  const sel = window.getSelection();
  if (!e.clipboardData || !sel || sel.isCollapsed || !sel.rangeCount) return;
  const range = sel.getRangeAt(0).cloneRange();
  if (!root.contains(range.commonAncestorContainer)) return;
  // A formula or diagram copies whole, even when the selection starts or
  // ends inside it.
  const first = sourceOf(range.startContainer);
  if (first) range.setStartBefore(first);
  const last = sourceOf(range.endContainer);
  if (last) range.setEndAfter(last);

  const frag = range.cloneContents();
  frag.querySelectorAll(CHROME).forEach((n) => n.remove());
  // A code block's text ends with a line break that isn't shown.
  frag.querySelectorAll("pre").forEach((pre) => {
    const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    while (walker.nextNode()) last = walker.currentNode as Text;
    if (last?.data.endsWith("\n")) last.data = last.data.slice(0, -1);
  });
  frag.querySelectorAll<HTMLElement>("[data-tex]").forEach((m) => {
    const tex = m.dataset.tex ?? "";
    if (m.tagName === "P") {
      const p = document.createElement("p");
      p.textContent = `$$${tex}$$`;
      m.replaceWith(p);
    } else {
      m.replaceWith(`$${tex}$`);
    }
  });
  frag.querySelectorAll<HTMLElement>("[data-mermaid-source]").forEach((d) => {
    const pre = document.createElement("pre");
    pre.textContent = "```mermaid\n" + (d.dataset.mermaidSource ?? "").trim() + "\n```";
    d.replaceWith(pre);
  });
  frag.querySelectorAll<HTMLInputElement>("input[type=checkbox]").forEach((c) => {
    c.replaceWith(c.checked ? "[x]" : "[ ]");
  });

  // innerText gives the line breaks a reader sees, but only for laid-out
  // elements, so measure off-screen inside the reading view.
  const box = document.createElement("div");
  box.className = "markdown-rendered";
  box.style.cssText = `position: fixed; left: -100000px; top: 0; width: ${root.clientWidth}px`;
  box.append(frag);
  root.after(box);
  const html = box.innerHTML;
  const text = blocksOf(box)
    .map((b) => b.innerText.replace(/^\n+|\n+$/g, ""))
    .filter((t) => t.trim())
    .join("\n\n");
  box.remove();

  e.clipboardData.setData("text/plain", text);
  e.clipboardData.setData("text/html", html);
  e.preventDefault();
}

/** The top-level blocks of `box`, with runs of inline content (from a
 * selection within one paragraph) gathered into blocks of their own.
 * Joining them ourselves keeps one blank line between blocks: WebKit's
 * innerText adds extra ones after quotes and callouts. */
function blocksOf(box: HTMLElement): HTMLElement[] {
  const blocks: HTMLElement[] = [];
  let run: HTMLElement | null = null;
  for (const node of Array.from(box.childNodes)) {
    const block = node instanceof HTMLElement && !getComputedStyle(node).display.startsWith("inline");
    if (block) {
      blocks.push(node);
      run = null;
    } else if (run || node.textContent?.trim()) {
      if (!run) {
        run = document.createElement("div");
        box.insertBefore(run, node);
        blocks.push(run);
      }
      run.append(node);
    }
  }
  return blocks;
}
