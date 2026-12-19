// Debug-only checks for clicking and right-clicking selected text, in the
// editing, source and reading views. Clicks go through GTK (`dev_click`),
// so WebKit does its own hit-testing as it would for a real mouse; events
// dispatched from JavaScript would skip that. Copy is checked on the real
// system clipboard, so this overwrites it. Prepend
// `window.__MDW_OUT__='/tmp/dir';` as for the other checks.
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (m) => invoke("dev_log", { message: String(m) });
  let failures = 0;
  const expect = (name, actual, expected) => {
    const ok = typeof expected === "function" ? expected(actual) : actual === expected;
    if (!ok) failures++;
    log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n     got:      ${JSON.stringify(actual)}\n     expected: ${typeof expected === "function" ? expected.toString() : JSON.stringify(expected)}`));
  };
  const until = async (fn, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(50);
    }
    return null;
  };
  // Pauses between clicks keep WebKit from counting them as double clicks.
  const click = async (x, y, button = 1) => {
    await invoke("dev_click", { x, y, button });
    await sleep(button === 1 ? 700 : 300);
  };
  const center = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  const menuItem = (label) =>
    Array.from(document.querySelectorAll(".menu-item")).find((el) => el.querySelector(".menu-label")?.textContent === label);
  const menuLabels = () => Array.from(document.querySelectorAll(".menu-item .menu-label")).map((e) => e.textContent);
  const closeMenu = async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await sleep(200);
  };
  const clickItem = async (label) => {
    const el = menuItem(label);
    if (!el) return false;
    const p = center(el.getBoundingClientRect());
    await click(p.x, p.y);
    return true;
  };

  try {
    for (let i = 0; i < 100 && !(window.__mdw && window.__mdw.commands); i++) await sleep(100);
    const mdw = window.__mdw;
    const doc = mdw.active();
    const view = doc.view;
    const range = () => `${view.state.selection.main.from}-${view.state.selection.main.to}`;
    // Middle of the character after `pos`.
    const pointAt = (pos) => {
      const a = view.coordsAtPos(pos, 1);
      const b = view.coordsAtPos(pos + 1, -1);
      return { x: (a.left + b.left) / 2, y: (a.top + a.bottom) / 2 };
    };
    const TEXT = "Alpha beta gamma delta epsilon zeta eta theta.\n\nSecond paragraph with more words in it.";

    for (const mode of ["edit", "source"]) {
      await mdw.setMode(doc, mode);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: TEXT }, selection: { anchor: 6, head: 22 } });
      view.focus();
      await sleep(400);
      const p = pointAt(12);
      expect(`${mode}: selected text is what's under the pointer`, !!document.elementFromPoint(p.x, p.y)?.closest(".cm-content"), true);

      await click(p.x, p.y, 3);
      expect(`${mode}: right-click on the selection opens the menu`, !!(await until(() => menuItem("Copy"))), true);
      expect(`${mode}: and keeps the selection`, range(), "6-22");
      expect(`${mode}: with Copy available`, menuItem("Copy")?.classList.contains("disabled"), false);
      if (mode === "edit") {
        await invoke("dev_set_clipboard_text", { text: "before" });
        await clickItem("Copy");
        expect("edit: Copy copies the selection", await invoke("dev_get_clipboard_text"), "beta gamma delta");
        expect("edit: and leaves it selected", range(), "6-22");
      } else {
        await closeMenu();
      }

      await click(p.x, p.y);
      expect(`${mode}: clicking the selection clears it`, view.state.selection.main.empty, true);
      expect(`${mode}: and puts the cursor there`, view.state.selection.main.head, (h) => h === 12 || h === 13);

      // Outside the selection, right-click moves the cursor first, as in
      // other editors, so the menu acts on where you clicked.
      view.dispatch({ selection: { anchor: 6, head: 22 } });
      await sleep(200);
      const q = pointAt(view.state.doc.length - 5);
      await click(q.x, q.y, 3);
      expect(`${mode}: right-click elsewhere opens the menu`, !!(await until(() => menuItem("Copy"))), true);
      expect(`${mode}: at the clicked spot`, view.state.selection.main.head, (h) => Math.abs(h - (view.state.doc.length - 5)) <= 1);
      await closeMenu();
    }

    // ── Reading view ──
    await mdw.setMode(doc, "edit");
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: "First paragraph with **bold** text and a [link](https://example.com/page).\n\nSecond paragraph, plain.",
      },
    });
    await mdw.setMode(doc, "read");
    await sleep(500);
    const p1 = doc.rendered.querySelector("p");
    const textNode = p1.firstChild;
    const r = document.createRange();
    r.setStart(textNode, 6);
    r.setEnd(textNode, 15);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    expect("read: test selection", sel.toString(), "paragraph");
    const word = document.createRange();
    word.setStart(textNode, 8);
    word.setEnd(textNode, 9);
    const wp = center(word.getBoundingClientRect());

    await click(wp.x, wp.y, 3);
    expect("read: right-click opens a menu", menuLabels().join(","), "Copy,Select all,Edit");
    expect("read: with Copy available", menuItem("Copy")?.classList.contains("disabled"), false);
    expect("read: and keeps the selection", window.getSelection().toString(), "paragraph");
    await invoke("dev_set_clipboard_text", { text: "before" });
    await clickItem("Copy");
    expect("read: Copy copies the selection", await invoke("dev_get_clipboard_text"), "paragraph");

    await click(wp.x, wp.y);
    expect("read: clicking clears the selection", window.getSelection().isCollapsed, true);
    await click(wp.x, wp.y, 3);
    expect("read: Copy is off with nothing selected", menuItem("Copy")?.classList.contains("disabled"), true);
    await clickItem("Select all");
    expect("read: Select all takes only the document", window.getSelection().toString().trim(), (t) => t.startsWith("First paragraph") && t.endsWith("Second paragraph, plain."));

    const link = center(doc.rendered.querySelector("a").getBoundingClientRect());
    await click(link.x, link.y, 3);
    expect("read: links get their own entries", menuLabels().slice(0, 2).join(","), "Open link,Copy link address");
    await clickItem("Copy link address");
    await sleep(200);
    expect("read: Copy link address", await invoke("dev_get_clipboard_text"), "https://example.com/page");

    window.getSelection().removeAllRanges();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true, cancelable: true }));
    expect("read: Ctrl+A takes only the document", window.getSelection().toString().trim(), (t) => t.startsWith("First paragraph") && t.endsWith("Second paragraph, plain."));

    await click(wp.x, wp.y, 3);
    await clickItem("Edit");
    expect("read: Edit goes back to editing", doc.mode, "edit");

    // Copying formulas gives their LaTeX; code blocks lose their label.
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: "The area is $\\pi r^2$ for a circle.\n\n$$\nE = mc^2\n$$\n\n```js\nconst a = 1;\n```\n\nLast line.",
      },
    });
    await mdw.setMode(doc, "read");
    await sleep(600);
    const copySelection = async (range) => {
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(range);
      await invoke("dev_set_clipboard_text", { text: "before" });
      document.execCommand("copy");
      await sleep(150);
      return invoke("dev_get_clipboard_text");
    };
    const all = document.createRange();
    all.selectNodeContents(doc.rendered);
    expect("read: copying math and code", await copySelection(all), "The area is $\\pi r^2$ for a circle.\n\n$$E = mc^2$$\n\nconst a = 1;\n\nLast line.");
    const inside = document.createRange();
    const glyph = doc.rendered.querySelector("[data-tex] .mord");
    inside.setStart(glyph.firstChild, 0);
    const lead = doc.rendered.querySelector("p").lastChild;
    inside.setEnd(lead, 4);
    expect("read: a selection starting inside a formula takes all of it", await copySelection(inside), "$\\pi r^2$ for");
    const part = document.createRange();
    part.setStart(lead, 1);
    part.setEnd(lead, 4);
    expect("read: copying part of a line", await copySelection(part), "for");

    // A code block's Copy button copies just the code.
    const copyButton = doc.rendered.querySelector(".code-wrap .code-copy");
    expect("read: code blocks have a Copy button by their language", copyButton?.previousElementSibling?.textContent, "js");
    window.getSelection().removeAllRanges();
    await invoke("dev_set_clipboard_text", { text: "before" });
    const cb = center(copyButton.getBoundingClientRect());
    await click(cb.x, cb.y);
    expect("read: Copy copies the code", await invoke("dev_get_clipboard_text"), "const a = 1;");
    expect("read: and says so", copyButton.textContent, "Copied");
    expect("read: without selecting anything", window.getSelection().isCollapsed, true);

    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert:
          "One.\n\n> quote\n\n- a\n- b\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```\nx\n```\n\n---\n\n- [x] done\n- [ ] todo\n\n" +
          "```mermaid\ngraph TD\n  A --> B\n```\n\nTwo.",
      },
    });
    await mdw.setMode(doc, "edit");
    await mdw.setMode(doc, "read");
    await until(() => doc.rendered.querySelector(".mermaid-diagram svg"), 5000);
    const blocks = document.createRange();
    blocks.selectNodeContents(doc.rendered);
    expect(
      "read: a blank line between blocks, checkboxes and diagram source",
      await copySelection(blocks),
      "One.\n\nquote\n\na\nb\n\nA\tB\n1\t2\n\nx\n\n[x] done\n[ ] todo\n\n```mermaid\ngraph TD\n  A --> B\n```\n\nTwo.",
    );
    const label = Array.from(doc.rendered.querySelectorAll(".mermaid-diagram svg text, .mermaid-diagram svg foreignObject span")).find((n) => n.textContent.trim() === "A");
    const inDiagram = document.createRange();
    inDiagram.selectNodeContents(label);
    expect("read: selecting inside a diagram copies all of it", await copySelection(inDiagram), "```mermaid\ngraph TD\n  A --> B\n```");
  } catch (e) {
    failures++;
    log("FAIL crashed: " + (e && e.stack ? e.stack : e));
  } finally {
    log(failures ? `${failures} FAILED` : "ALL PASSED");
    await sleep(100);
    await invoke("dev_exit", { code: failures ? 1 : 0 });
  }
})();
