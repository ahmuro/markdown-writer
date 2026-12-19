// Session restore across two launches. Run twice with the same XDG
// directories: first with window.__MDW_PHASE__ = 1, then = 2 (see README).
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const out = window.__MDW_OUT__;
  const phase = window.__MDW_PHASE__;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (m) => invoke("dev_log", { message: String(m) });
  let pass = 0, fail = 0;
  const expect = (name, actual, expected) => {
    const ok = typeof expected === "function" ? expected(actual) : actual === expected;
    ok ? pass++ : fail++;
    log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n     got:      ${JSON.stringify(actual)}\n     expected: ${JSON.stringify(expected)}`));
  };
  window.addEventListener("unhandledrejection", (e) => log("rejection: " + (e.reason?.stack || e.reason)));
  const dir = out + "/doc-test";
  const type = (view, text, at = view.state.doc.length) =>
    view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: "input.type" });
  try {
    for (let i = 0; i < 100 && !(window.__mdw && window.__mdw.commands); i++) await sleep(100);
    const mdw = window.__mdw;
    if (phase === 1) {
      await invoke("write_text_file", { path: dir + "/saved.md", contents: "Original\n" });
      await invoke("write_text_file", { path: dir + "/clean.md", contents: "# Clean\n\nNothing changed.\n" });
      const untitled = mdw.docs[0];
      type(untitled.view, "# Draft\n\nUnsaved text");
      expect("typing marks the untitled doc unsaved", untitled.dirty, true);
      await mdw.openPaths([dir + "/saved.md", dir + "/clean.md"]);
      const clean = mdw.active();
      await mdw.setMode(clean, "read");
      mdw.createDoc(""); // empty: nothing to keep
      const saved = mdw.docs.find((d) => d.name === "saved.md");
      type(saved.view, " edited", 8);
      saved.view.dispatch({ selection: { anchor: 3 } });
      mdw.docs.find((d) => d === saved) && saved.tab.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
      window.dispatchEvent(new MouseEvent("mouseup"));
      await sleep(1600); // drafts and the session are written shortly after each change
      const sess = JSON.parse(await invoke("session_read"));
      expect("session lists the kept documents", sess.docs.map((d) => d.path?.split("/").pop() ?? "untitled").join(","), "untitled,saved.md,clean.md");
      log(`phase 1: ${pass} passed, ${fail} failed`);
      await mdw.quit(); // keeps everything; the window closes without asking
      await sleep(3000);
      log("FAIL quit did not close the window");
    } else {
      await sleep(500);
      const names = mdw.docs.map((d) => d.name).join(",");
      expect("tabs come back in order", names, "Untitled,saved.md,clean.md");
      const [untitled, saved, clean] = mdw.docs;
      expect("untitled text restored", untitled?.text, "# Draft\n\nUnsaved text");
      expect("untitled still unsaved", untitled?.dirty, true);
      expect("unsaved edit to a file restored", saved?.text, "Original edited\n");
      expect("edited file still marked unsaved", saved?.dirty, true);
      expect("clean file is clean", clean?.dirty, false);
      expect("reading view restored", clean?.mode, "read");
      expect("active tab restored", mdw.active()?.name, "saved.md");
      expect("cursor restored", saved?.view.state.selection.main.head, 3);
      expect("file on disk untouched", await invoke("read_text_file", { path: dir + "/saved.md" }), "Original\n");

      // Saving drops the draft
      const savedDraft = saved.draftId;
      await mdw.saveDoc(saved);
      await sleep(1400); // drafts follow changes after a second (DRAFT_DELAY)
      expect("save clears the draft", saved.draftId, null);
      expect("draft file removed after save", await invoke("draft_read", { id: savedDraft }).then(() => "exists", () => "gone"), "gone");

      // Closing a tab with unsaved text still asks; "Don't save" drops the draft
      const draftId = untitled.draftId;
      const closing = mdw.closeDoc(untitled);
      await sleep(150);
      expect("closing an unsaved tab asks", document.querySelector(".modal h2")?.textContent, "Save changes to “Untitled”?");
      Array.from(document.querySelectorAll(".modal .btn")).find((b) => b.textContent === "Don't save")?.click();
      expect("tab closed", await closing, true);
      await sleep(300);
      expect("discarded draft is deleted", await invoke("draft_read", { id: draftId }).then(() => "exists", () => "gone"), "gone");
      log(`DONE: ${pass} passed, ${fail} failed`);
      for (const d of mdw.docs) d.dirty = false;
      await invoke("dev_exit", { code: 0 });
    }
  } catch (e) {
    log("CRASH: " + (e?.stack || e));
    await invoke("dev_exit", { code: 1 });
  }
})();
