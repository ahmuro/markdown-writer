// Debug-only checks for links and files: ⌘/Ctrl+click on a link inside a
// rendered table, callout or HTML block opens it in the app and never
// navigates the window; the window refuses to load any other page; links
// only open safe file types; files that aren't UTF-8 open without losing
// characters, binary files don't open, Windows line endings survive a save,
// #heading links work in both views, document ids can't replace the app's,
// stored settings are checked, and the reading view follows a reload from
// disk. Prepend
// `window.__MDW_OUT__='/tmp/dir';`. scripts/check.sh also puts a
// Windows-1252 file at $OUT/doc-test/latin1.md, and a stand-in xdg-open on
// the PATH that only logs to $OUT/opened.log, so web links reach it instead
// of the browser.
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
      const v = await fn();
      if (v) return v;
      await sleep(50);
    }
    return null;
  };
  const finish = async () => {
    log(failures ? `${failures} FAILED` : "ALL PASSED");
    await sleep(100);
    await invoke("dev_exit", { code: failures ? 1 : 0 });
  };

  // This script runs again on every page load. A second run means something
  // navigated the window away from the app.
  const run = Number(sessionStorage.getItem("mdw.safety.run") ?? 0) + 1;
  sessionStorage.setItem("mdw.safety.run", String(run));
  if (run > 1) {
    failures++;
    log(`FAIL the window navigated away (now at ${location.href}); the earlier checks that passed are above`);
    return finish();
  }

  try {
    for (let i = 0; i < 100 && !(window.__mdw && window.__mdw.commands); i++) await sleep(100);
    const mdw = window.__mdw;
    const dir = `${window.__MDW_OUT__}/doc-test`;
    const name = (doc) => doc?.path?.split("/").pop();

    // ── Links inside rendered blocks ──
    await invoke("write_text_file", { path: `${dir}/target.md`, contents: "# Target\n" });
    const SRC = [
      "| Link |",
      "| --- |",
      "| [in a table](target.md) |",
      "",
      "> [!note]",
      "> [in a callout](target.md)",
      "",
      '<div><a href="target.md">in HTML</a></div>',
      "",
      "Last line",
    ].join("\n");
    await invoke("write_text_file", { path: `${dir}/links.md`, contents: SRC });
    await mdw.openPaths([`${dir}/links.md`]);
    const links = mdw.active();
    expect("links document open", name(links), "links.md");
    links.view.dispatch({ selection: { anchor: SRC.length } });
    links.view.focus();
    await sleep(300);

    const fire = (el, type, ctrl) => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ctrlKey: ctrl, view: window });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    };
    for (const [kind, label] of [["table", "in a table"], ["callout", "in a callout"], ["html", "in HTML"]]) {
      mdw.activate(links);
      await sleep(150);
      const a = Array.from(links.view.dom.querySelectorAll(`.cm-rendered-${kind} a[href]`)).find((x) => x.textContent === label);
      expect(`${kind}: link rendered`, !!a, true);
      if (!a) continue;
      expect(`${kind}: a plain click doesn't follow the link`, fire(a, "click", false), true);
      // The plain click's mousedown would reveal the source; fire it only
      // with Ctrl, as a real Ctrl+click does.
      const down = fire(a, "mousedown", true);
      fire(a, "mouseup", true);
      const click = fire(a, "click", true);
      expect(`${kind}: Ctrl+click is handled by the app`, down && click, true);
      const opened = await until(() => name(mdw.active()) === "target.md");
      expect(`${kind}: Ctrl+click opens the linked document in a tab`, !!opened, true);
    }
    await sleep(500);
    expect("no link navigated the window", location.pathname, (p) => p === "/" || p === "/index.html");

    // ── Web links go to the browser ──
    const WEB = "See [the site](https://example.com/inline) or www.example.com/bare.\n\n| T |\n| - |\n| [in a table](https://example.com/table) |\n\n> [!note]\n> [in a callout](mailto:someone@example.com)\n\nLast";
    const web = mdw.createDoc(WEB);
    web.view.dispatch({ selection: { anchor: WEB.length } });
    web.view.focus();
    await sleep(300);
    const ctrlClick = async (el) => {
      if (!el) return;
      for (const type of ["mousedown", "mouseup", "click"]) fire(el, type, true);
      web.view.dispatch({ selection: { anchor: WEB.length } });
      await sleep(250);
    };
    await ctrlClick(web.view.dom.querySelector("[data-href$='/inline']"));
    await ctrlClick(web.view.dom.querySelector("[data-href$='/bare']"));
    await ctrlClick(web.view.dom.querySelector(".cm-rendered-table a[href]"));
    await ctrlClick(web.view.dom.querySelector(".cm-rendered-callout a[href]"));
    await mdw.setMode(web, "read");
    await sleep(300);
    const readLink = web.rendered.querySelector("a[href$='/inline']");
    readLink?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true, view: window }));
    const wanted = ["https://example.com/inline", "https://www.example.com/bare", "https://example.com/table", "mailto:someone@example.com"];
    const opened = await until(async () => {
      const lines = (await invoke("read_text_file", { path: `${window.__MDW_OUT__}/opened.log` }).catch(() => "")).trim().split("\n");
      return lines.length >= wanted.length + 1 ? lines : null;
    });
    const got = opened ?? [];
    expect("Ctrl+click opens web and mail links (text, bare www., table, callout, reading view)", JSON.stringify(got), JSON.stringify([...wanted, "https://example.com/inline"]));

    // ── The window only shows the app ──
    location.href = location.origin + "/notes/elsewhere.md";
    await sleep(1500);
    expect("loading another page is refused", run, 1);

    // ── What a link to a local file may open ──
    const opens = (p) => mdw.opensWithDefaultApp(p);
    expect("links open documents, images and media", ["/x/report.pdf", "/x/photo.JPG", "/x/song.flac", "/x/sheet.ods", "/x/clip.webm"].every(opens), true);
    expect(
      "links never run programs",
      ["/x/run.sh", "/x/app.desktop", "/x/tool.AppImage", "/x/setup.exe", "/x/Thing.app", "/x/script.py", "/x/noext", "/x/x.jar"].some(opens),
      false,
    );

    // ── Files that aren't UTF-8 ──
    await mdw.openPaths([`${dir}/latin1.md`]);
    const latin = mdw.active();
    expect("Windows-1252 file opens", name(latin), "latin1.md");
    expect("its accents and quotes come through", latin.text, "café “mañana” €\n");
    const note = await until(() => document.getElementById("toasts")?.textContent.includes("Windows-1252"));
    expect("a notice says it was converted", !!note, true);
    await mdw.saveDoc(latin);
    const back = await invoke("read_document", { path: `${dir}/latin1.md` });
    expect("saved back as UTF-8, unchanged", JSON.stringify(back), JSON.stringify({ text: "café “mañana” €\n", encoding: null }));

    // ── Binary files and Windows line endings ──
    const docCount = mdw.docs.length;
    await mdw.openPaths([`${dir}/photo.png`]);
    expect("a binary file isn't opened as text", mdw.docs.length === docCount && name(mdw.active()) !== "photo.png", true);
    const refused = await until(() => document.getElementById("toasts")?.textContent.includes("isn't a text file"));
    expect("and an error says why", !!refused, true);
    await mdw.openPaths([`${dir}/crlf.md`]);
    const crlf = mdw.active();
    expect("CRLF file opens", crlf.text, "one\ntwo\n");
    crlf.view.dispatch({ changes: { from: 3, insert: " edited" } });
    await mdw.saveDoc(crlf);
    expect("saving keeps its Windows line endings", JSON.stringify(await invoke("read_text_file", { path: `${dir}/crlf.md` })), JSON.stringify("one edited\r\ntwo\r\n"));

    // ── Heading links and document ids ──
    const filler = Array.from({ length: 40 }, (_, i) => `Filler paragraph ${i + 1}.`).join("\n\n");
    const HEAD = [
      "# Índice",
      "",
      "[GitHub style](#mi-sección) · [Obsidian style](#Mi%20sección) · [second one](#mi-sección-1) · [broken escape](#100%) · [other doc](other.md#part-two)",
      "",
      '<div id="outline">Not the outline</div>',
      "",
      '<svg width="20" height="20"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><rect width="20" height="20" fill="url(#g)"/></svg>',
      "",
      filler,
      "",
      "## Mi sección",
      "",
      "First.",
      "",
      filler,
      "",
      "## Mi sección",
      "",
      "Second.",
    ].join("\n");
    await invoke("write_text_file", { path: `${dir}/headings.md`, contents: HEAD });
    await invoke("write_text_file", { path: `${dir}/other.md`, contents: `# Other\n\n${filler}\n\n## Part two\n\nHere.\n` });
    await mdw.openPaths([`${dir}/headings.md`]);
    const hd = mdw.active();
    const errors = [];
    const onError = (e) => errors.push(String(e.message ?? e.reason ?? e));
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onError);

    // In the editor: Ctrl+click on a #heading link goes to its line.
    hd.view.dispatch({ selection: { anchor: HEAD.length } });
    await sleep(300);
    const lineOfCursor = () => hd.view.state.doc.lineAt(hd.view.state.selection.main.head).text;
    const editLink = (part) => hd.view.dom.querySelector(`[data-href="${part}"]`);
    const ctrl = (el) => ["mousedown", "mouseup", "click"].forEach((t) => el?.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, button: 0, ctrlKey: true, view: window })));
    hd.view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
    await sleep(200);
    ctrl(editLink("#mi-sección-1"));
    await sleep(200);
    expect("edit: Ctrl+click on #heading goes to that heading", hd.view.state.doc.lineAt(hd.view.state.selection.main.head).number, HEAD.split("\n").lastIndexOf("## Mi sección") + 1);
    expect("edit: and doesn't open the file manager or leave the document", name(mdw.active()), "headings.md");
    hd.view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
    await sleep(200);
    ctrl(editLink("#Mi%20sección"));
    await sleep(200);
    expect("edit: Obsidian-style #Heading%20text works too", lineOfCursor(), "## Mi sección");
    hd.view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
    await sleep(200);
    ctrl(editLink("other.md#part-two"));
    const otherOpen = await until(() => name(mdw.active()) === "other.md");
    expect("edit: other.md#part-two opens the document", !!otherOpen, true);
    const other = mdw.active();
    expect("edit: at that heading", other.view.state.doc.lineAt(other.view.state.selection.main.head).text, "## Part two");
    mdw.activate(hd);
    await sleep(200);

    // In the reading view.
    await mdw.setMode(hd, "read");
    await sleep(500);
    const hdPage = hd.rendered;
    const ids = Array.from(hdPage.querySelectorAll("h1, h2")).map((h) => h.id);
    expect("read: headings get ids, repeats numbered", JSON.stringify(ids), JSON.stringify(["user-content-índice", "user-content-mi-sección", "user-content-mi-sección-1"]));
    const hrefs = Array.from(hdPage.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect("read: #links point at those ids", JSON.stringify(hrefs.slice(0, 3)), JSON.stringify(["#user-content-mi-sección", "#user-content-mi-sección", "#user-content-mi-sección-1"]));
    expect("read: a document's id=\"outline\" doesn't replace the app's", document.getElementById("outline")?.tagName, "ASIDE");
    expect("read: its own element keeps a prefixed id", !!hdPage.querySelector("#user-content-outline"), true);
    expect("read: SVG references follow the prefixed ids", hdPage.querySelector("svg rect")?.getAttribute("fill"), "url(#user-content-g)");
    const second = hdPage.querySelectorAll("h2")[1];
    const readClick = (a) => a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, view: window }));
    readClick(hdPage.querySelectorAll("a")[2]);
    await sleep(900);
    const r = second.getBoundingClientRect();
    const box = hd.reading.getBoundingClientRect();
    expect("read: clicking a #heading link scrolls to it", r.top >= box.top && r.bottom <= box.bottom, true);
    readClick(hdPage.querySelectorAll("a")[3]); // #100%
    await sleep(300);
    expect("a malformed #link does nothing, without errors", JSON.stringify(errors), "[]");
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onError);

    // ── A document can't cover the app ──
    const COVER = {
      "position: fixed": '<div style="position:fixed;inset:0;z-index:99999;background:red">X</div>',
      "position: absolute": '<div style="position:absolute;top:-300px;left:-300px;width:3000px;height:3000px;z-index:99999;background:red">X</div>',
      "the app's own classes": '<div class="modal-backdrop">X</div>',
      "a dialog": '<dialog open style="position:fixed;inset:0;width:100vw;height:100vh;z-index:99999">X</dialog>',
    };
    for (const [what, html] of Object.entries(COVER)) {
      const src = `Top\n\n${html}\n\nLast`;
      const cover = mdw.createDoc(src);
      cover.view.dispatch({ selection: { anchor: src.length } });
      const covered = [];
      for (const mode of ["edit", "read"]) {
        await mdw.setMode(cover, mode);
        await sleep(200);
        for (const id of ["titlebar", "viewbar", "statusbar"]) {
          const b = document.getElementById(id).getBoundingClientRect();
          const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
          if (!top || cover.host.contains(top)) covered.push(`${id} (${mode})`);
        }
      }
      expect(`${what} can't cover the window`, covered.join(", "), "");
      cover.dirty = false;
      await mdw.closeDoc(cover);
    }
    const POP = '<button popovertarget="user-content-p" commandfor="user-content-d" command="show-modal">Open</button>\n<div popover id="p">P</div>\n<dialog id="d">D</dialog>';
    const pop = mdw.createDoc(POP);
    await mdw.setMode(pop, "read");
    pop.rendered.querySelector("button")?.click();
    await sleep(150);
    expect("a button can't open a popover or modal dialog", [!!pop.rendered.querySelector("button"), pop.rendered.querySelectorAll("[popover], [popovertarget], [commandfor], dialog[open]").length].join(), "true,0");
    pop.dirty = false;
    await mdw.closeDoc(pop);
    const styled = mdw.createDoc("$x^2$\n\n| a |\n| -: |\n| 1 |\n\n<p style=\"color: red\">Red</p>");
    await mdw.setMode(styled, "read");
    const page = styled.rendered;
    expect("formulas, table alignment and coloured text keep their styles", [!!page.querySelector(".katex [style*='height']"), page.querySelector("td")?.style.textAlign, page.querySelector("p[style]")?.style.color].join(), "true,right,red");
    styled.dirty = false;
    await mdw.closeDoc(styled);

    // ── Stored settings are checked as they load ──
    const v = mdw.validateSettings({ theme: "purple", recent: "oops", fontSize: 400, spellLanguages: ["es_MX", 3], pdf: { paper: "a0", landscape: true }, grammar: null, extra: 1 });
    expect("bad settings fall back to defaults", JSON.stringify([v.theme, v.recent, v.fontSize, v.spellLanguages, v.pdf.paper, v.pdf.landscape, v.grammar.server, "extra" in v]), JSON.stringify(["system", [], 28, ["es_MX"], "iso_a4", true, "local", false]));

    // ── Word count follows the text ──
    const wc = mdw.createDoc("one two three");
    await sleep(200);
    expect("word count", document.getElementById("status-words").textContent, "3 words");
    wc.view.dispatch({ selection: { anchor: 4 } });
    await sleep(150);
    expect("word count after a cursor move", document.getElementById("status-words").textContent, "3 words");
    wc.view.dispatch({ changes: { from: 13, insert: " four" } });
    await sleep(150);
    expect("word count after an edit", document.getElementById("status-words").textContent, "4 words");

    // ── Reading view after a reload from disk ──
    await invoke("write_text_file", { path: `${dir}/reload.md`, contents: "Before\n" });
    await mdw.openPaths([`${dir}/reload.md`]);
    const rel = mdw.active();
    await mdw.setMode(rel, "read");
    await sleep(300);
    await mdw.checkFiles(); // records the file's stamp
    await sleep(1100); // a new modification time
    await invoke("write_text_file", { path: `${dir}/reload.md`, contents: "After\n" });
    await mdw.checkFiles();
    const reloadBtn = await until(() => Array.from(rel.host.querySelectorAll("button")).find((b) => b.textContent === "Reload"));
    expect("changed on disk: Reload offered", !!reloadBtn, true);
    reloadBtn?.click();
    const shown = await until(() => rel.rendered.textContent.includes("After"));
    expect("the reading view shows the reloaded text", !!shown, true);
  } catch (e) {
    failures++;
    log("FAIL crashed: " + (e && e.stack ? e.stack : e));
  } finally {
    await finish();
  }
})();
