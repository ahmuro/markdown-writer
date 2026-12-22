// Debug-only behaviour checks. Run with MDW_EVAL (see ui-check.js).
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const out = window.__MDW_OUT__;
  const sample = window.__MDW_SAMPLE__;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (m) => invoke("dev_log", { message: String(m) });
  let pass = 0, fail = 0;
  const expect = (name, actual, expected) => {
    const ok = typeof expected === "function" ? expected(actual) : actual === expected;
    ok ? pass++ : fail++;
    log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n     got:      ${JSON.stringify(actual)}\n     expected: ${typeof expected === "function" ? expected.toString() : JSON.stringify(expected)}`));
  };
  window.addEventListener("error", (e) => log("error: " + e.message + " @ " + e.filename + ":" + e.lineno));
  window.addEventListener("unhandledrejection", (e) => log("rejection: " + (e.reason?.stack || e.reason)));
  try {
    for (let i = 0; i < 100 && !(window.__mdw && window.__mdw.commands); i++) await sleep(100);
    const mdw = window.__mdw;
    const doc = mdw.createDoc("");
    const view = doc.view;
    const text = () => view.state.doc.toString();
    const set = (t, anchor = 0, head = anchor) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: t }, selection: { anchor, head } });
    const key = (k, o = {}) =>
      view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: k, ctrlKey: !!o.ctrl, shiftKey: !!o.shift, bubbles: true, cancelable: true }));
    view.focus();

    // Inline formatting
    set("hello world", 0, 5); key("b", { ctrl: true });
    expect("bold selection", text(), "**hello** world");
    key("b", { ctrl: true });
    expect("unbold", text(), "hello world");
    set("hello world", 2); key("i", { ctrl: true });
    expect("italic wraps word at cursor", text(), "*hello* world");
    set("**bold** text", 4); key("b", { ctrl: true });
    expect("unbold from inside", text(), "bold text");
    set("x ", 2); key("b", { ctrl: true });
    expect("bold empty inserts markers", text(), "x ****");
    expect("cursor between markers", view.state.selection.main.head, 4);
    // (Shift+letter shortcuts need a real keyCode, so call the command directly)
    set("a  sel  b", 1, 8); mdw.commands.toggleInline("==")(view);
    expect("highlight trims whitespace", text(), "a  ==sel==  b");
    set("E=mc^2", 0, 6); key("m", { ctrl: true });
    expect("inline math", text(), "$E=mc^2$");

    // Headings
    set("Title", 0); key("2", { ctrl: true });
    expect("heading 2", text(), "## Title");
    key("3", { ctrl: true });
    expect("heading 2 -> 3", text(), "### Title");
    key("3", { ctrl: true });
    expect("heading toggles off", text(), "Title");

    // Lists
    set("a\nb\nc", 0, 5); key("8", { ctrl: true, shift: true });
    expect("bullet list", text(), "- a\n- b\n- c");
    key("7", { ctrl: true, shift: true });
    expect("bullet -> numbered", text(), "1. a\n2. b\n3. c");
    key("l", { ctrl: true });
    expect("numbered -> task", text(), "- [ ] a\n- [ ] b\n- [ ] c");
    key("l", { ctrl: true });
    expect("task toggles off", text(), "a\nb\nc");
    set("- item", 6); key("Enter");
    expect("Enter continues list", text(), "- item\n- ");
    set("1. one", 6); key("Enter");
    expect("Enter continues numbered list", text(), "1. one\n2. ");
    mdw.commands.toggleQuote(view);
    expect("quote", text().split("\n")[1], "> 2. ");

    // Block inserts
    set("", 0); mdw.commands.insertMathBlock(view);
    expect("math block", text(), "$$\n\n$$");
    expect("math block cursor on middle line", view.state.selection.main.head, 3);
    set("para", 4); mdw.commands.insertMermaid("Pie")(view);
    expect("mermaid inserted as own block", text(), (t) => t.startsWith("para\n\n```mermaid\npie title") && t.endsWith("\n```"));
    set("", 0); mdw.commands.insertTable(2, 2)(view);
    expect("table template", text(), "| Column 1 | Column 2 |\n| -------- | -------- |\n|          |          |\n|          |          |");

    // Table operations (cursor in header cell 1)
    view.dispatch({ selection: { anchor: 3 } });
    await sleep(50);
    mdw.tableOps.addColumnRight(view);
    expect("table add column", text().split("\n")[0], "| Column 1 |     | Column 2 |");
    mdw.tableOps.alignCenter(view);
    expect("table align center", text().split("\n")[1], "| -------- | :-: | -------- |");
    view.dispatch({ selection: { anchor: text().indexOf("\n", text().indexOf("\n") + 1) + 3 } });
    mdw.tableOps.addRowBelow(view);
    expect("table add row", text().split("\n").length, 5);
    mdw.tableOps.deleteColumn(view);
    expect("table delete column", text().split("\n")[0], (l) => l.split("|").length === 4);

    // Tables inside a quote, a callout and a list keep their prefixes.
    set("> | a | b |\n> | --- | --- |\n> | 1 | 2 |", 4);
    await sleep(50);
    mdw.tableOps.addRowBelow(view);
    expect("quoted table add row", text(), "> | a   | b   |\n> | --- | --- |\n> |     |     |\n> | 1   | 2   |");
    expect("quoted table cursor in new row", view.state.doc.lineAt(view.state.selection.main.head).number, 3);
    view.dispatch({ selection: { anchor: text().indexOf("2") } });
    mdw.tableOps.addColumnRight(view);
    expect("quoted table add column (second column)", text().split("\n")[0], "> | a   | b   |     |");
    set("> [!note]\n> | a | b |\n> | - | - |\n> | 1 | 2 |", 14);
    await sleep(50);
    mdw.tableOps.deleteColumn(view);
    expect("callout table delete column", text(), "> [!note]\n> | b   |\n> | --- |\n> | 2   |");
    set("- item\n\n  | a | b |\n  | - | - |\n  | 1 | 2 |", 16);
    await sleep(50);
    mdw.tableOps.alignRight(view);
    expect("list table align", text(), "- item\n\n  | a   |   b |\n  | --- | --: |\n  | 1   |   2 |");

    // Lists inside quotes and callouts
    set("> item", 3); mdw.commands.toggleList("bullet")(view);
    expect("quote: bullet added", text(), "> - item");
    mdw.commands.toggleList("bullet")(view);
    expect("quote: bullet removed", text(), "> item");
    set("> 1. one\n> 2. two", 0, 15); mdw.commands.toggleList("bullet")(view);
    expect("quote: numbers become bullets", text(), "> - one\n> - two");
    set("> > - deep", 5); mdw.commands.toggleList("task")(view);
    expect("nested quote: bullet becomes task", text(), "> > - [ ] deep");
    set("> [!tip]\n> text", 0, 15); mdw.commands.toggleList("bullet")(view);
    expect("callout: [!type] line left alone", text(), "> [!tip]\n> - text");

    // Footnote
    set("Text", 4); mdw.commands.insertFootnote(view);
    expect("footnote", text(), "Text[^1]\n\n[^1]: ");

    // Callouts
    set("", 0); mdw.commands.insertCallout("warning")(view);
    expect("insert callout", text(), "> [!warning]\n> ");
    expect("callout cursor on body line", view.state.selection.main.head, text().length);
    set("a\n\nb", 0, 4); mdw.commands.insertCallout("note")(view);
    expect("callout wraps selection", text(), "> [!note]\n> a\n>\n> b");

    const callout = "> [!FAQ]- Why *this*?\n> Because of $x^2$.\n\nEnd";
    set(callout, callout.length);
    await sleep(150);
    const details = view.dom.querySelector(".cm-rendered-callout details.callout");
    expect("folded callout renders as <details>", details?.dataset.callout, "question");
    expect("folded callout starts closed", details?.open, false);
    expect("callout title keeps inline markdown", details?.querySelector(".callout-title-inner")?.innerHTML, "Why <em>this</em>?");
    expect("callout body renders math", !!details?.querySelector(".callout-content .katex"), true);
    const summary = details?.querySelector("summary");
    if (summary) {
      const r = summary.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + r.height / 2 };
      summary.dispatchEvent(new MouseEvent("mousedown", at));
      summary.dispatchEvent(new MouseEvent("mouseup", at));
      summary.dispatchEvent(new MouseEvent("click", at));
      await sleep(100);
      expect("clicking the title unfolds", details.open, true);
      expect("unfolding leaves the cursor alone", view.state.selection.main.head, callout.length);
      const p = details.querySelector(".callout-content p");
      const pr = p.getBoundingClientRect();
      p.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: pr.left + 30, clientY: pr.top + pr.height / 2 }));
      await sleep(150);
      const head = view.state.selection.main.head;
      expect("clicking the body moves into the source", head >= callout.indexOf("Because") && head <= callout.indexOf("$x"), true);
      expect("callout source lines are styled", view.dom.querySelectorAll(".cm-line.cm-callout[data-callout=question]").length, 2);
      expect("title line shows an icon", !!view.dom.querySelector(".cm-callout-first .cm-callout-marker svg"), true);
    }
    { const t = "> [!tip]\n> body\n\nEnd"; set(t, t.length); }
    await sleep(100);
    expect("callout default title", view.dom.querySelector(".cm-rendered-callout .callout-title")?.textContent, "Tip");
    { const t = "- item\n  > [!info] In a list\n  > body text\n\nEnd"; set(t, t.length); }
    await sleep(100);
    expect("callout inside a list item", view.dom.querySelector(".cm-rendered-callout .callout-content")?.textContent.trim(), "body text");
    { const t = "> plain quote\n\nEnd"; set(t, t.length); }
    await sleep(100);
    expect("plain quote is not a callout", !!view.dom.querySelector(".cm-rendered-callout"), false);

    // Context menu on a rendered table offers table actions
    set("Intro\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\nEnd", 0);
    await sleep(200);
    const cell = view.dom.querySelector(".cm-rendered-table td");
    expect("table renders as widget", !!cell, true);
    if (cell) {
      const r = cell.getBoundingClientRect();
      cell.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.top + 4 }));
      await sleep(100);
      const labels = Array.from(document.querySelectorAll(".menu-item .menu-label")).map((e) => e.textContent);
      expect("context menu has Table submenu", labels.includes("Table"), true);
      expect("right-click puts cursor in clicked cell", text().slice(view.state.selection.main.head, view.state.selection.main.head + 1), "1");
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    }

    // Files: save round trip, image import, raw image bytes, paste
    const dir = out + "/doc-test";
    const path = dir + "/note.md";
    await invoke("write_text_file", { path: dir + "/.keep", contents: "" }).catch(() => {});
    set("# Saved\n", 8);
    doc.path = path;
    doc.editor.setDocPath(path);
    const saved = await mdw.saveDoc(doc);
    expect("save returns true", saved, true);
    expect("saved content", await invoke("read_text_file", { path }), "# Saved\n");
    expect("doc clean after save", doc.dirty, false);
    const rel = await invoke("import_image_file", { docPath: path, srcPath: sample.replace("showcase.md", "assets/sunset.png") });
    expect("image copied to assets/", rel, "assets/sunset.png");
    const again = await invoke("import_image_file", { docPath: path, srcPath: sample.replace("showcase.md", "assets/sunset.png") });
    expect("same image reused", again, "assets/sunset.png");
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
    const rel2 = await invoke("save_image_bytes", bytes, { headers: { "x-doc-path": encodeURIComponent(path), "x-ext": "png", "x-name": encodeURIComponent("My Shot (1)") } });
    expect("raw bytes saved with safe name", rel2, (r) => /^assets\/My-Shot-1(-\d+)?\.png$/.test(r));

    // Simulated paste of an image file
    const file = new File([bytes], "image.png", { type: "image/png" });
    const dt = new DataTransfer();
    dt.items.add(file);
    set("", 0);
    view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    await sleep(400);
    expect("paste inserts image link", text(), (t) => /^!\[image\]\(assets\/pasted-image-\d{8}-\d{6}(-\d+)?\.png\)$/.test(t));

    // System clipboard fallback (what screenshot tools put on the clipboard)
    try {
      await invoke("dev_set_clipboard_image", { path: sample.replace("showcase.md", "assets/sunset.png") });
      set("", 0);
      view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true }));
      await sleep(1500);
      expect("clipboard bitmap paste saves a PNG", text(), (t) => /^!\[image\]\(assets\/pasted-image-[\d-]+\.png\)$/.test(t));
    } catch (e) {
      log("SKIP clipboard fallback: " + e);
    }

    // Context menu "Paste" and "Paste as plain text" read the real clipboard
    try {
      await invoke("dev_set_clipboard_text", { text: "from clipboard" });
      await sleep(150);
      set("", 0);
      const r = view.contentDOM.getBoundingClientRect();
      view.contentDOM.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
      await sleep(100);
      Array.from(document.querySelectorAll(".menu-item")).find((el) => el.querySelector(".menu-label")?.textContent === "Paste")?.click();
      await sleep(600);
      expect("context menu Paste", text(), "from clipboard");
      set("", 0);
      view.contentDOM.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
      await sleep(100);
      Array.from(document.querySelectorAll(".menu-item")).find((el) => el.querySelector(".menu-label")?.textContent === "Paste as plain text")?.click();
      await sleep(600);
      expect("context menu Paste as plain text", text(), "from clipboard");
    } catch (e) {
      log("SKIP paste: " + e);
    }

    // Files and folders copied in a file manager: WebKit hides their paths
    // from the page, so the app reads them itself.
    try {
      const menuPaste = async (label) => {
        const r = view.contentDOM.getBoundingClientRect();
        view.contentDOM.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10 }));
        await sleep(100);
        Array.from(document.querySelectorAll(".menu-item")).find((el) => el.querySelector(".menu-label")?.textContent === label)?.click();
        await sleep(800);
      };
      // (the clipboard only takes files that exist; check.sh makes the folder)
      const copied = [dir + "/My Notes", path];
      await invoke("dev_set_clipboard_files", { paths: copied });
      await sleep(150);
      set("", 0);
      await menuPaste("Paste");
      expect("pasting a copied folder and file inserts their paths", text(), copied.join("\n"));
      set("", 0);
      await menuPaste("Paste as plain text");
      expect("copied files paste as paths as plain text", text(), copied.join("\n"));
      await invoke("dev_set_clipboard_files", { paths: [sample.replace("showcase.md", "assets/sunset.png")] });
      await sleep(150);
      set("", 0);
      await menuPaste("Paste");
      expect("pasting a copied image file imports it", text().trim(), "![sunset](assets/sunset.png)");
    } catch (e) {
      log("SKIP file paste: " + e);
    }

    // Unclosed $$ stops at a blank line
    set("$$\nx^2\n\nAfter", 0);
    await sleep(50);
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    await sleep(50);
    const afterLine = Array.from(view.dom.querySelectorAll(".cm-line")).find((l) => l.textContent === "After");
    expect("unclosed math block ends at blank line", !!afterLine && !afterLine.classList.contains("cm-math-block-source"), true);

    // Unsaved-changes prompt
    set("dirty!", 0);
    const closing = mdw.closeDoc(doc);
    await sleep(150);
    const modal = document.querySelector(".modal h2");
    expect("close prompts for unsaved changes", modal?.textContent, "Save changes to “note.md”?");
    Array.from(document.querySelectorAll(".modal .btn")).find((b) => b.textContent === "Cancel")?.click();
    expect("cancel keeps the document", await closing, false);

    // An image added to a new document: it's saved first, then again with
    // the image's link, so no unsaved changes are left.
    try {
      const realDialog = mdw.saveAsDialog.show;
      let savePath = "";
      mdw.saveAsDialog.show = async () => savePath;
      const sunset = sample.replace("showcase.md", "assets/sunset.png");
      const pasteIntoNew = async (name) => {
        savePath = dir + "/" + name;
        const d = mdw.createDoc("Notes\n");
        d.view.dispatch({ selection: { anchor: d.view.state.doc.length } });
        d.view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true }));
        for (let i = 0; i < 40 && !document.querySelector(".modal"); i++) await sleep(50);
        Array.from(document.querySelectorAll(".modal .btn")).find((b) => b.textContent === "Save…")?.click();
        for (let i = 0; i < 60 && (!/!\[/.test(d.view.state.doc.toString()) || d.dirty); i++) await sleep(50);
        return d;
      };
      try {
        await invoke("dev_set_clipboard_image", { path: sunset });
        const shot = await pasteIntoNew("shot.md");
        expect("screenshot into a new document: link saved", await invoke("read_text_file", { path: savePath }), (t) => /^Notes\n!\[image\]\(assets\/pasted-image-[\d-]+\.png\)\n?$/.test(t));
        expect("screenshot into a new document: nothing left unsaved", shot.dirty, false);
        await invoke("dev_set_clipboard_files", { paths: [sunset] });
        const pic = await pasteIntoNew("pic.md");
        expect("copied image file into a new document: link saved", await invoke("read_text_file", { path: savePath }), (t) => /^Notes\n!\[sunset\]\(assets\/sunset\.png\)\n?$/.test(t));
        expect("copied image file into a new document: nothing left unsaved", pic.dirty, false);
      } finally {
        mdw.saveAsDialog.show = realDialog;
      }
    } catch (e) {
      log("SKIP image into a new document: " + e);
    }

    log(`DONE: ${pass} passed, ${fail} failed`);
  } catch (e) {
    log("CRASH: " + (e?.stack || e));
  } finally {
    await sleep(200);
    // discard so the app can exit without prompting
    for (const d of window.__mdw?.docs ?? []) d.dirty = false;
    await invoke("dev_exit", { code: 0 });
  }
})();
