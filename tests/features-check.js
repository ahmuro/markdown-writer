// Debug-only checks for source view, front matter, tags, spelling, grammar
// and outside-change detection. Run like interaction-check.js. Spelling
// needs Hunspell dictionaries (en_US and es_*); grammar runs only when
// window.__MDW_LT__ points at a LanguageTool server.
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const out = window.__MDW_OUT__;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (m) => invoke("dev_log", { message: String(m) });
  let pass = 0, fail = 0;
  const expect = (name, actual, expected) => {
    const ok = typeof expected === "function" ? expected(actual) : actual === expected;
    ok ? pass++ : fail++;
    log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : `\n     got:      ${JSON.stringify(actual)}\n     expected: ${typeof expected === "function" ? expected.toString() : JSON.stringify(expected)}`));
  };
  const until = async (fn, ms = 4000) => {
    for (let t = 0; t < ms; t += 100) {
      const v = fn();
      if (v) return v;
      await sleep(100);
    }
    return fn();
  };
  window.addEventListener("error", (e) => log("error: " + e.message + " @ " + e.filename + ":" + e.lineno));
  window.addEventListener("unhandledrejection", (e) => log("rejection: " + (e.reason?.stack || e.reason)));
  const dir = out + "/doc-test";
  try {
    for (let i = 0; i < 100 && !(window.__mdw && window.__mdw.commands); i++) await sleep(100);
    const mdw = window.__mdw;
    const doc = mdw.active();
    const view = doc.view;
    const text = () => view.state.doc.toString();
    const set = (t, anchor = t.length) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: t }, selection: { anchor } });
    const key = (k, o = {}) =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: k, ctrlKey: !!o.ctrl, shiftKey: !!o.shift, bubbles: true, cancelable: true }));
    view.focus();

    // ── View modes ──
    set("# Title\n\nTrailing   \n\tTabbed");
    key("e", { ctrl: true });
    await sleep(200);
    expect("Ctrl+E: editing → reading", doc.mode, "read");
    key("e", { ctrl: true });
    await sleep(300);
    expect("Ctrl+E: reading → source", doc.mode, "source");
    expect("source view styles the editor", view.dom.classList.contains("cm-source-view"), true);
    expect("source view has line numbers", !!view.dom.querySelector(".cm-lineNumbers"), true);
    expect("trailing spaces are marked", !!view.dom.querySelector(".cm-trailingSpace"), true);
    expect("markdown stays visible in source", view.dom.querySelector(".cm-line")?.textContent, "# Title");
    key("e", { ctrl: true });
    await sleep(300);
    expect("Ctrl+E: source → editing", doc.mode, "edit");
    expect("live preview is back", view.dom.classList.contains("cm-source-view"), false);
    key("/", { ctrl: true });
    await sleep(200);
    expect("Ctrl+/ jumps to source", doc.mode, "source");
    key("/", { ctrl: true });
    await sleep(200);
    expect("Ctrl+/ back to editing", doc.mode, "edit");

    // ── Front matter ──
    const fm = "---\ntitle: Field notes\ntags: [writing, ideas]\ndraft: true\n---\n\n# Heading\n\nBody text here.";
    set(fm);
    await sleep(200);
    const props = view.dom.querySelector(".cm-properties");
    expect("front matter shows as a properties panel", !!props, true);
    expect("properties: one row per key", props?.querySelectorAll(".property").length, 3);
    expect("tags as pills", Array.from(props?.querySelectorAll(".tag-pill") ?? []).map((p) => p.textContent).join(","), "writing,ideas");
    expect("booleans as a checkbox", !!props?.querySelector(".property-check.checked"), true);
    expect("heading after front matter still renders", !!view.dom.querySelector(".cm-line.cm-h1"), true);
    expect("word count skips front matter", (await until(() => document.getElementById("status-words").textContent === "4 words" && "4 words")) || document.getElementById("status-words").textContent, "4 words");
    const tagsRow = Array.from(props.querySelectorAll(".property")).find((r) => r.textContent.includes("tags"));
    const r = tagsRow.getBoundingClientRect();
    tagsRow.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5 }));
    await sleep(150);
    expect("clicking a property goes to its line", view.state.doc.lineAt(view.state.selection.main.head).text, "tags: [writing, ideas]");
    expect("YAML source shown while editing it", view.dom.querySelectorAll(".cm-line.cm-frontmatter").length, 5);
    await mdw.setMode(doc, "read");
    await sleep(200);
    expect("reading view: properties header", !!doc.rendered.querySelector(".properties-compact .tag-pill"), true);
    expect("reading view: no stray rule from front matter", doc.rendered.firstElementChild?.tagName !== "HR", true);
    await mdw.setMode(doc, "edit");
    set("---\n\nNot front matter, just a rule.\n\n---\n\nMore.");
    await sleep(150);
    expect("a leading rule isn't mistaken for front matter", !!view.dom.querySelector(".cm-properties"), false);
    set("---\ntitle: [unclosed\n---\n\nText", 0);
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    await sleep(150);
    expect("invalid YAML is reported", !!view.dom.querySelector(".properties-error"), true);
    // Values that contain themselves, or stand for far more text than they
    // are, and tags that aren't text.
    const nine = (s) => Array(9).fill(s).join(", ");
    const bomb = "bcdefghi".split("").map((c, i) => `${c}: &${c} [${nine("*" + "abcdefgh"[i])}]`).join("\n");
    for (const [name, yaml, shown] of [
      ["a value inside itself", "a: &a\n  n: 1\n  self: *a", (t) => t.includes('{"n":1,"self":…}')],
      ["aliases that multiply", `a: &a [${nine("x")}]\n${bomb}`, (t) => t.length > 1000 && t.length < 200_000],
      ["tags that aren't text", "tags: &t\n  - *t\n  - {toString: 1}\n  - 2026\n  - ok", (t) => t.includes("2026ok")],
    ]) {
      const odd = `---\n${yaml}\n---\n\nBody`;
      const start = performance.now();
      const d = mdw.createDoc(odd);
      d.view.dispatch({ selection: { anchor: odd.length } });
      await sleep(150);
      expect(`front matter, ${name}: panel shown`, d.view.dom.querySelector(".cm-properties")?.textContent, (t) => !!t && shown(t));
      await mdw.setMode(d, "read");
      expect(`front matter, ${name}: document rendered`, d.rendered.querySelector("p")?.textContent, "Body");
      expect(`front matter, ${name}: without delay`, performance.now() - start < 2000, true);
      await mdw.closeDoc(d);
    }
    mdw.activate(doc);
    set("Hello", 5);
    mdw.commands.insertFrontmatter(view);
    expect("insert properties", text(), "---\ntags: \n---\n\nHello");
    expect("cursor in the tags value", view.state.selection.main.head, 10);

    // ── Tag completion ──
    const other = mdw.createDoc("---\ntags: [writing, research]\n---\nx", null, false);
    await sleep(100);
    mdw.docs.forEach((d) => d === doc && d.tab.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true })));
    window.dispatchEvent(new MouseEvent("mouseup"));
    set("---\ntags:\n  - wri\n---\n", 17);
    view.focus();
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: " ", ctrlKey: true, bubbles: true, cancelable: true }));
    const opts = await until(() => document.querySelectorAll(".cm-tooltip-autocomplete li").length && Array.from(document.querySelectorAll(".cm-tooltip-autocomplete li")).map((l) => l.textContent));
    expect("tags field completes known tags", (opts || []).join(","), "writing");
    await sleep(150); // CodeMirror ignores Enter right after the list opens
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await sleep(100);
    expect("completion inserts the tag", view.state.doc.line(3).text, "  - writing");
    set("A note about #res", 17);
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: " ", ctrlKey: true, bubbles: true, cancelable: true }));
    const opts2 = await until(() => document.querySelectorAll(".cm-tooltip-autocomplete li").length && Array.from(document.querySelectorAll(".cm-tooltip-autocomplete li")).map((l) => l.textContent));
    expect("#tag in text completes", (opts2 || []).join(","), "research");
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await mdw.closeDoc(other);

    // ── Spelling ──
    const dicts = await invoke("spell_dictionaries");
    if (dicts.some((d) => d.startsWith("en")) && dicts.some((d) => d.startsWith("es"))) {
      set("This sentense is in English.\n\nEsta frase está en español, con una palabra mal escrita: ortografia.", 0);
      view.contentDOM.blur();
      const marks = await until(() => {
        const m = Array.from(view.dom.querySelectorAll(".cm-misspelled")).map((e) => e.textContent);
        return m.length >= 2 && m;
      }, 6000);
      expect("English and Spanish checked together", (marks || []).join(","), "sentense,ortografia");
      const bad = Array.from(view.dom.querySelectorAll(".cm-misspelled")).find((e) => e.textContent === "sentense");
      const br = bad.getBoundingClientRect();
      bad.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: br.left + 6, clientY: br.top + 4 }));
      const labels = await until(() => {
        const l = Array.from(document.querySelectorAll(".menu-item .menu-label")).map((e) => e.textContent);
        return l.includes("sentence") && l;
      });
      expect("right-click offers suggestions", (labels || []).includes("sentence"), true);
      expect("…and add to dictionary", (labels || []).some((l) => l.startsWith("Add “sentense”")), true);
      Array.from(document.querySelectorAll(".menu-item")).find((el) => el.querySelector(".menu-label")?.textContent === "sentence")?.click();
      await sleep(100);
      expect("choosing a suggestion fixes the word", text().startsWith("This sentence is"), true);
      const word = Array.from(view.dom.querySelectorAll(".cm-misspelled")).find((e) => e.textContent === "ortografia");
      const wr = word.getBoundingClientRect();
      word.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: wr.left + 6, clientY: wr.top + 4 }));
      await until(() => document.querySelector(".menu-item"));
      Array.from(document.querySelectorAll(".menu-item")).find((el) => el.querySelector(".menu-label")?.textContent.startsWith("Add “ortografia”"))?.click();
      await sleep(400);
      expect("added words aren't flagged", view.dom.querySelectorAll(".cm-misspelled").length, 0);
      set("Code `misspeled` and $\\alphaa$ and https://example.com/speling are skipped.", 0);
      await sleep(800);
      expect("code, math and URLs aren't checked", view.dom.querySelectorAll(".cm-misspelled").length, 0);
    } else {
      log("SKIP spelling: install en_US and es dictionaries");
    }

    // ── Grammar (mock LanguageTool) ──
    if (window.__MDW_LT__) {
      mdw.updateSettings({ grammar: { enabled: true, server: "custom", customUrl: window.__MDW_LT__, username: "", apiKey: "", picky: false } });
      set("## This are **a** test of the checker.\n\nEsto es un prueba de la herramienta.", 0);
      view.contentDOM.blur();
      const issues = await until(() => {
        const g = Array.from(view.dom.querySelectorAll(".cm-grammar-issue")).map((e) => e.textContent);
        return g.length >= 2 && g;
      }, 8000);
      expect("grammar issues in both languages", (issues || []).join(","), "This are,un prueba");
      const reqs = (await invoke("read_text_file", { path: out + "/lt.log" }).catch(() => "")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      expect("one request per language", reqs.map((q) => q.language).sort().join(","), "en-US,es");
      const g = Array.from(view.dom.querySelectorAll(".cm-grammar-issue")).find((e) => e.textContent === "un prueba");
      const gr = g.getBoundingClientRect();
      g.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: gr.left + 6, clientY: gr.top + 4 }));
      await until(() => document.querySelector(".menu-note"));
      expect("menu explains the issue", document.querySelector(".menu-note")?.textContent, "Possible agreement error (un prueba).");
      Array.from(document.querySelectorAll(".menu-item")).find((el) => el.querySelector(".menu-label")?.textContent === "una prueba")?.click();
      await sleep(100);
      expect("applying a fix", text().endsWith("Esto es una prueba de la herramienta."), true);
      {
        const before = reqs.length;
        view.dispatch({ changes: { from: 0, insert: "" } });
        await sleep(2500);
        const after = (await invoke("read_text_file", { path: out + "/lt.log" })).trim().split("\n").length;
        expect("only the changed paragraph is re-sent", after - before, 1);
      }
      {
        // Offsets count the markup, whatever stands in for it.
        const marked = [
          "Run `npm install --save` or see **the [long manual](https://example.com/a/long/address)** first. This are a test.",
          "Press <kbd>Ctrl</kbd> and *then* `x` again. This are a test.",
          "Well, This **are** a test with markup inside.",
        ].join("\n\n");
        set(marked, 0);
        view.contentDOM.blur();
        const marks = await until(() => {
          const found = Array.from(view.dom.querySelectorAll(".cm-grammar-issue"));
          return found.length >= 3 && found;
        }, 8000);
        const ranges = (marks || []).map((e) => [view.posAtDOM(e), view.posAtDOM(e, e.childNodes.length)]);
        const starts = Array.from(marked.matchAll(/This/g)).map((m) => m.index);
        expect("issues after markup are underlined in the right place", ranges.map(([from]) => from).join(","), starts.join(","));
        expect("…over the whole phrase, markup in it included", ranges.map(([from, to]) => marked.slice(from, to)).join("|"), "This are|This are|This **are");
      }
      mdw.updateSettings({ grammar: { enabled: false, server: "local", customUrl: "", username: "", apiKey: "", picky: false } });
    } else {
      log("SKIP grammar: no LanguageTool server given");
    }

    // ── Outside changes ──
    const path = dir + "/watched.md";
    await invoke("write_text_file", { path, contents: "Line one\nLine two\n" });
    await mdw.openPaths([path]);
    const w = mdw.active();
    await sleep(300);
    await mdw.checkFiles();
    await mdw.saveDoc(w);
    await mdw.checkFiles();
    expect("our own save isn't reported", !!w.banner, false);
    await sleep(1100);
    await invoke("write_text_file", { path, contents: "Line one\nLine two, edited elsewhere\n" });
    await mdw.checkFiles();
    expect("outside change shows a banner", w.banner?.classList.contains("doc-banner-changed"), true);
    Array.from(w.banner?.querySelectorAll("button") ?? []).find((b) => b.textContent === "Reload")?.click();
    await sleep(300);
    expect("reload brings in the new text", w.text, "Line one\nLine two, edited elsewhere\n");
    expect("reloaded document is clean", w.dirty, false);
    w.view.dispatch({ changes: { from: 0, insert: "Mine: " } });
    await sleep(1100);
    await invoke("write_text_file", { path, contents: "Theirs\n" });
    await mdw.checkFiles();
    expect("conflict when both changed", w.banner?.classList.contains("doc-banner-conflict"), true);
    Array.from(w.banner?.querySelectorAll("button") ?? []).find((b) => b.textContent === "Keep my version")?.click();
    expect("keeping mine leaves my text", w.text.startsWith("Mine: "), true);
    await invoke("dev_remove_file", { path });
    await mdw.checkFiles();
    expect("deleted file shows a banner", w.banner?.classList.contains("doc-banner-deleted"), true);
    Array.from(w.banner?.querySelectorAll("button") ?? []).find((b) => b.textContent === "Save again")?.click();
    await sleep(400);
    expect("save again recreates the file", await invoke("read_text_file", { path }), w.text);

    // ── Preferences ──
    // An address without a scheme isn't used (so nothing is sent), and says so.
    mdw.updateSettings({ grammar: { enabled: true, server: "custom", customUrl: "example.com:8081", username: "", apiKey: "", picky: false } });
    mdw.openPreferences();
    const addressRow = document.querySelector('input[aria-label="Server address"]')?.closest(".pref-row");
    expect("a server address without http:// is pointed out", addressRow?.classList.contains("pref-row-warning") && addressRow.querySelector(".pref-subtitle").textContent, "Enter an address that starts with http:// or https://");
    mdw.updateSettings({ grammar: { enabled: false, server: "local", customUrl: "", username: "", apiKey: "", picky: false } });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    mdw.openPreferences();
    await sleep(500);
    const groups = Array.from(document.querySelectorAll(".pref-group-title")).map((h) => h.textContent);
    expect("preferences open with every group", groups.join(","), "Appearance,Fonts,Spelling & grammar,Editor,Documents,System");
    const chips = await until(() => document.querySelectorAll(".lang-chip").length && Array.from(document.querySelectorAll(".lang-chip")).map((c) => c.title));
    expect("installed dictionaries listed", (chips || []).join(","), (await invoke("spell_dictionaries")).join(","));

    // Colour theme: Adwaita by default here, macOS on request.
    const html = document.documentElement;
    const cssVar = (v) => getComputedStyle(html).getPropertyValue(v).trim();
    const themeRow = Array.from(document.querySelectorAll(".pref-row")).find((r) => r.querySelector(".pref-title")?.textContent === "Theme");
    const segs = Array.from(themeRow?.querySelectorAll(".segment") ?? []);
    const blue = document.querySelector('.accent-swatch[data-accent="blue"]');
    expect("theme row offers Adwaita and macOS", segs.map((b) => b.textContent).join(","), "Adwaita,macOS");
    expect("Adwaita is the Linux default", html.dataset.palette, "adwaita");
    const adwaitaBg = cssVar("--bg");
    segs[1].click();
    await sleep(100);
    expect("macOS theme is applied", html.dataset.palette, "macos");
    expect("…with macOS greys", cssVar("--bg"), html.dataset.theme === "light" ? "#ffffff" : "#1e1e1e");
    expect("…and macOS's blue accent", cssVar("--accent-base"), "#007aff");
    expect("swatches show the macOS colours", blue?.style.getPropertyValue("--swatch"), "#007aff");
    expect("slate is Graphite on macOS", document.querySelector('.accent-swatch[data-accent="slate"]')?.title, "Graphite");
    segs[0].click();
    await sleep(100);
    expect("back to Adwaita", [html.dataset.palette, cssVar("--bg"), cssVar("--accent-base")].join(" "), `adwaita ${adwaitaBg} #3584e4`);
    expect("swatches back to GNOME colours", blue?.style.getPropertyValue("--swatch"), "#3584e4");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await sleep(100);

    // ── Menu indicators ──
    document.getElementById("btn-more").click();
    await sleep(150);
    const spellItem = Array.from(document.querySelectorAll(".menu-item")).find((el) => el.textContent.includes("Spell check"));
    expect("on/off items show a switch", !!spellItem?.querySelector(".menu-switch"), true);
    expect("…and keep their icon", !!spellItem?.querySelector(".menu-icon svg"), true);
    const editing = Array.from(document.querySelectorAll(".menu-item")).find((el) => el.textContent.includes("Editing"));
    expect("current view gets an accent check", !!editing?.querySelector(".menu-check"), true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    // ── Open recent: whole names, short folders, no icon column ──
    const savedRecent = mdw.settings.recent;
    mdw.updateSettings({
      recent: [
        "/Users/someone/Library/Mobile Documents/com~apple~CloudDocs/Writing/Drafts 2026/markdown-test.md",
        "/home/someone/Documents/notes.md",
      ],
    });
    document.getElementById("btn-menu").click();
    await sleep(150);
    Array.from(document.querySelectorAll(".menu-item"))
      .find((el) => el.textContent.includes("Open recent"))
      ?.dispatchEvent(new MouseEvent("mouseenter"));
    await sleep(400);
    const sub = Array.from(document.querySelectorAll(".menu")).at(-1);
    const recentItems = Array.from(sub?.querySelectorAll(".menu-item.with-detail") ?? []);
    expect("recent files list folders", recentItems.map((i) => i.querySelector(".menu-detail")?.textContent).join(" | "), "iCloud Drive/Writing/Drafts 2026 | ~/Documents");
    const firstLabel = recentItems[0]?.querySelector(".menu-label");
    expect("…and the whole file name", !!firstLabel && firstLabel.textContent === "markdown-test.md" && firstLabel.scrollWidth <= firstLabel.clientWidth + 1, true);
    expect("a menu without icons has no icon column", sub?.querySelectorAll(".menu-icon").length, 0);
    if (out) await invoke("dev_snapshot", { path: `${out}/recent-menu.png` });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    mdw.updateSettings({ recent: savedRecent });

    log(`DONE: ${pass} passed, ${fail} failed`);
  } catch (e) {
    log("CRASH: " + (e?.stack || e));
  } finally {
    await sleep(200);
    for (const d of window.__mdw?.docs ?? []) d.dirty = false;
    await invoke("dev_exit", { code: 0 });
  }
})();
