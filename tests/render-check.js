// Debug-only checks for rendering in the editing and reading views: wide and
// nested tables, nested quotes, HTML entities and inline HTML, <details>,
// chemistry, and where a click on a long table leaves its source. Prepend
// `window.__MDW_OUT__='/tmp/dir';` as for the other checks. It also writes
// `$OUT/render.pdf`, to look at: every table should fit the page width.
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
  const rect = (el) => el.getBoundingClientRect();
  const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;

  const row = (cells) => `| ${cells.join(" | ")} |`;
  const table = (header, rows) => [row(header), row(header.map(() => "---")), ...rows.map(row)].join("\n");
  const months = ["Year", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Total"];
  const wide = table(months, [["2025", ...Array(12).fill("1,204"), "18,609"], ["2026", ...Array(12).fill("2,016"), "21,159"]]);
  const cols = Array.from({ length: 40 }, (_, i) => `C${i + 1}`);
  const veryWide = table(cols, [cols.map((_, i) => String(i * 1000))]);
  const prose = "Each rendered row wraps over several lines, while its source line is shorter on screen, so the two differ in height.";
  const long = table(["#", "Notes"], Array.from({ length: 30 }, (_, i) => [`R${i + 1}`, prose]));

  const TEXT = [
    "HTML entities: &copy; &mdash; &#8594; &amp; &notanentity;",
    "",
    "> Quotes nest:",
    ">",
    "> > and the inner one,",
    "> >",
    "> > > three deep.",
    "",
    "Wide numbers:",
    "",
    wide,
    "",
    "Very wide:",
    "",
    veryWide,
    "",
    "Narrow:",
    "",
    table(["A", "B"], [["1", "2"]]),
    "",
    "- item",
    "  - nested item:",
    "",
    "    " + table(["xx", "yy"], [["1", "2"]]).split("\n").join("\n    "),
    "",
    "Chemistry $\\ce{H2O}$ and $\\pu{123 kJ//mol}$.",
    "",
    "$$",
    "\\ce{CO2 + C -> 2 CO}",
    "$$",
    "",
    "<details>",
    "<summary>A collapsible section</summary>",
    "",
    "Markdown **inside** it.",
    "",
    "</details>",
    "",
    "<kbd>Ctrl</kbd> + <kbd>S</kbd> saves. <mark>Marked</mark> and <sub>sub</sub> / <sup>sup</sup>.",
    "",
    "Long table, wrnog:",
    "",
    long,
    "",
    "End.",
  ].join("\n");

  try {
    for (let i = 0; i < 100 && !(window.__mdw && window.__mdw.commands); i++) await sleep(100);
    const mdw = window.__mdw;
    const doc = mdw.active();
    const view = doc.view;
    await mdw.setMode(doc, "edit");
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: TEXT }, selection: { anchor: TEXT.length } });
    view.focus();
    await sleep(600);
    const scroller = view.scrollDOM;
    const column = rect(view.contentDOM);
    const lineOf = (text) => Array.from(view.contentDOM.querySelectorAll(".cm-line")).find((l) => l.textContent.includes(text));
    const scrollTo = async (text) => {
      const pos = view.state.doc.toString().indexOf(text);
      scroller.scrollTop = view.lineBlockAt(pos).top - 40;
      await sleep(400);
    };
    const blockWith = (text) =>
      Array.from(view.contentDOM.querySelectorAll(".cm-rendered-block")).find((b) => b.textContent.includes(text));

    // ── Editing view ──
    expect("edit: entities show their characters", Array.from(document.querySelectorAll(".cm-entity")).map((e) => e.textContent).join(""), "©—→&");
    expect("edit: an unknown entity stays as typed", lineOf("HTML entities")?.textContent.endsWith("&notanentity;"), true);
    const pad = (t) => getComputedStyle(lineOf(t)).paddingLeft;
    expect("edit: quotes indent one step per level", [pad("Quotes nest"), pad("inner one"), pad("three deep")].join(" "), "21px 42px 63px");

    await scrollTo("Wide numbers");
    const wideBlock = blockWith("Total");
    const wideTable = wideBlock?.querySelector("table");
    expect("edit: a wide table renders", !!wideTable, true);
    const rowHeights = Array.from(wideTable.rows).map((r) => rect(r).height);
    expect("edit: its cells aren't squeezed (one line per row)", Math.max(...rowHeights) < 50, true);
    expect("edit: it reaches into the margins", rect(wideTable).left < column.left - 20 && rect(wideTable).right > column.right + 20, true);
    expect("edit: centred on the text column", near(rect(wideTable).left - column.left, column.right - rect(wideTable).right, 3), true);

    await scrollTo("Very wide");
    const vwWrap = blockWith("C40")?.querySelector(".table-wrap");
    const sr = rect(scroller);
    expect("edit: a very wide table scrolls on its own", vwWrap && vwWrap.scrollWidth > vwWrap.clientWidth + 100, true);
    expect("edit: within the window", rect(vwWrap).left >= sr.left - 1 && rect(vwWrap).right <= sr.right + 1, true);
    vwWrap.scrollLeft = 300;
    await sleep(100);
    expect("edit: scrolling the table moves only the table", [vwWrap.scrollLeft > 0, scroller.scrollLeft].join(), "true,0");
    expect("edit: the page itself never scrolls sideways", scroller.scrollWidth <= scroller.clientWidth + 1, true);

    await scrollTo("Narrow:");
    const narrow = blockWith("A")?.querySelector("table");
    const narrowBlock = Array.from(view.contentDOM.querySelectorAll(".cm-rendered-table")).find((b) => b.querySelector("th")?.textContent === "A");
    expect("edit: a narrow table starts at the text column", near(rect(narrowBlock.querySelector("table")).left, column.left), true);

    const nested = view.contentDOM.querySelector(".cm-rendered-table.cm-rendered-nested");
    expect("edit: a table inside a list renders", nested?.querySelector("th")?.textContent, "xx");
    expect("edit: with no pipe source showing", !lineOf("| xx |"), true);
    const itemText = view.state.doc.toString().indexOf("nested item");
    expect("edit: lined up with the list item's text", near(rect(nested.querySelector("table")).left, view.coordsAtPos(itemText).left, 4), true);

    await scrollTo("Chemistry");
    expect("edit: chemistry renders without errors", view.contentDOM.querySelectorAll(".katex-error").length, 0);
    // Text only; mhchem adds an invisible "X" strut before subscripts.
    const plain = (el) => el.textContent.replace(/[^\w+]/g, "").replace(/X/g, "");
    expect("edit: inline \\ce", plain(lineOf("Chemistry")?.querySelector(".katex")), "H2O");
    expect("edit: block \\ce", Array.from(view.contentDOM.querySelectorAll(".katex-display")).map(plain).find((t) => t.startsWith("CO")), "CO2+C2CO");

    const details = blockWith("A collapsible section")?.querySelector("details");
    expect("edit: <details> spanning markdown renders as one block", details?.querySelector("strong")?.textContent, "inside");
    expect("edit: no HTML source showing", !lineOf("<details>") && !lineOf("</details>"), true);
    const summary = rect(details.querySelector("summary"));
    const before = view.state.selection.main.head;
    await invoke("dev_click", { x: summary.left + 40, y: summary.top + summary.height / 2, button: 1 });
    await sleep(500);
    expect("edit: clicking its summary opens it", blockWith("A collapsible section")?.querySelector("details")?.open, true);
    expect("edit: without moving the cursor into it", view.state.selection.main.head, before);

    const kbdLine = lineOf("saves.");
    expect("edit: inline HTML renders with its tags hidden", kbdLine?.textContent, "Ctrl + S saves. Marked and sub / sup.");
    expect("edit: <kbd> as keys", Array.from(kbdLine.querySelectorAll(".cm-html-kbd")).map((k) => k.textContent).join(","), "Ctrl,S");
    expect("edit: <mark>, <sub>, <sup>", ["cm-highlight", "cm-html-sub", "cm-html-sup"].map((c) => kbdLine.querySelector("." + c)?.textContent).join(","), "Marked,sub,sup");
    const kbdPos = view.state.doc.toString().indexOf("<kbd>Ctrl") + 6;
    view.dispatch({ selection: { anchor: kbdPos } });
    await sleep(200);
    expect("edit: the cursor on an element shows its tags", lineOf("saves.")?.textContent.startsWith("<kbd>Ctrl</kbd> + S"), true);
    view.dispatch({ selection: { anchor: view.state.doc.length } });

    await scrollTo("saves.");
    const spellOn = await until(() => Array.from(document.querySelectorAll(".cm-misspelled")).some((m) => m.textContent === "wrnog"), 6000);
    if (spellOn) {
      expect("edit: key names aren't spell-checked", Array.from(document.querySelectorAll(".cm-misspelled")).map((m) => m.textContent).includes("Ctrl"), false);
    } else {
      log("SKIP spelling (no dictionaries)");
    }

    // A click low in a long table keeps that row's source where the click was.
    await scrollTo("Long table");
    const longBlock = blockWith("R30");
    const r25 = Array.from(longBlock.querySelectorAll("td")).find((td) => td.textContent === "R25");
    scroller.scrollTop += rect(r25).top - rect(scroller).top - 300;
    await sleep(400);
    const cell = rect(Array.from(blockWith("R30").querySelectorAll("td")).find((td) => td.textContent === "R25"));
    const clickY = cell.top + cell.height / 2;
    await invoke("dev_click", { x: cell.left + cell.width / 2, y: clickY, button: 1 });
    await sleep(600);
    const head = view.state.selection.main.head;
    expect("edit: clicking a cell puts the cursor in its row", view.state.doc.lineAt(head).text.startsWith("| R25 |"), true);
    const caret = view.coordsAtPos(head);
    expect("edit: with the row's source where the click was", caret && Math.abs((caret.top + caret.bottom) / 2 - clickY) < 30, true);
    expect("edit: on screen", caret && caret.top >= rect(scroller).top && caret.bottom <= rect(scroller).bottom, true);
    view.dispatch({ selection: { anchor: view.state.doc.length } });

    // ── Reading view ──
    await mdw.setMode(doc, "read");
    await sleep(800);
    const reading = doc.reading;
    const page = doc.rendered;
    const text = rect(page.querySelector("p"));
    expect("read: the page never scrolls sideways", reading.scrollWidth <= reading.clientWidth + 1, true);
    const tables = Array.from(page.querySelectorAll("table"));
    const rWide = tables.find((t) => t.textContent.includes("Total"));
    expect("read: a wide table reaches into the margins, centred", rect(rWide).left < text.left - 20 && near(rect(rWide).left - text.left, text.right - rect(rWide).right, 3), true);
    expect("read: its cells aren't squeezed", Math.max(...Array.from(rWide.rows).map((r) => rect(r).height)) < 50, true);
    const rVery = tables.find((t) => t.textContent.includes("C40")).closest(".table-wrap");
    const rr = rect(reading);
    expect("read: a very wide table scrolls on its own, within the window", rVery.scrollWidth > rVery.clientWidth + 100 && rect(rVery).left >= rr.left - 1 && rect(rVery).right <= rr.right + 1, true);
    const rNarrow = tables.find((t) => t.rows[0].cells[0].textContent === "A");
    expect("read: a narrow table starts at the text column", near(rect(rNarrow).left, text.left), true);
    const rNested = tables.find((t) => t.textContent.includes("xx"));
    expect("read: a table in a list stays in the list", rect(rNested).left > text.left + 20, true);
    expect("read: quotes nest three deep", !!page.querySelector("blockquote blockquote blockquote"), true);
    expect("read: chemistry renders without errors", page.querySelectorAll(".katex-error").length, 0);
    // Hundreds of HTML elements never closed (each looks for its end).
    const unclosed = mdw.createDoc("Start\n\n" + '<div class="note">\n\nSome **text** between them.\n\n'.repeat(300));
    await sleep(500);
    const strokes = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      unclosed.view.dispatch({ changes: { from: 5, insert: "x" } });
      strokes.push(performance.now() - t0);
      await sleep(20);
    }
    expect("edit: typing stays quick with 300 unclosed HTML elements", Math.round(strokes.sort((a, b) => a - b)[2]), (ms) => ms < 250);
    unclosed.dirty = false;
    await mdw.closeDoc(unclosed);
    mdw.activate(doc);

    expect("read: details, kbd, mark, sub, sup", ["details summary", "kbd", "mark", "sub", "sup"].every((s) => page.querySelector(s)), true);
    expect("read: kbd looks like a key", getComputedStyle(page.querySelector("kbd")).borderBottomWidth, "2px");

    // ── PDF: wide tables shrink to the page ──
    await mdw.exportPdfTo(doc, `${window.__MDW_OUT__}/render.pdf`, { paper: "iso_a4", landscape: false, margin: "normal", pageNumbers: false });
    log("wrote render.pdf");

    // ── What a cursor move or a settings change re-renders ──
    const LB = ["Intro line", "", "| A | B |", "| - | - |", "| 1 | 2 |", "", "> [!note]", "> one", "> two", "", "Last"].join("\n");
    const d2 = mdw.createDoc(LB);
    const v2 = d2.view;
    v2.dispatch({ selection: { anchor: LB.length } });
    v2.focus();
    await sleep(400);
    // The live preview's set of block widgets (the one with block decorations).
    const blockSet = () =>
      v2.state.facet(v2.constructor.decorations).find((d) => {
        if (typeof d === "function" || !d.iter) return false;
        for (const c = d.iter(); c.value; c.next()) if (c.value.block) return true;
        return false;
      });
    const blocksBefore = blockSet();
    expect("edit: the table and callout render", !!v2.dom.querySelector(".cm-rendered-table") && !!v2.dom.querySelector(".cm-rendered-callout"), true);
    v2.dispatch({ selection: { anchor: 3 } });
    v2.dispatch({ selection: { anchor: 7 } });
    v2.dispatch({ selection: { anchor: LB.length - 1 } });
    expect("edit: moving the cursor between ordinary lines doesn't rebuild the blocks", blockSet() === blocksBefore, true);
    v2.dispatch({ selection: { anchor: LB.indexOf("| 1") } });
    await sleep(100);
    expect("edit: moving into the table shows its source", !v2.dom.querySelector(".cm-rendered-table") && !!v2.dom.querySelector(".cm-table-source"), true);
    v2.dispatch({ selection: { anchor: LB.length } });
    await sleep(100);
    expect("edit: and leaving it renders it again", !!v2.dom.querySelector(".cm-rendered-table"), true);

    expect("edit: a callout line break shows (default)", !!v2.dom.querySelector(".cm-rendered-callout br"), true);
    await mdw.setMode(d2, "read");
    await sleep(400);
    d2.rendered.dataset.mark = "kept";
    const keep = d2.rendered.firstElementChild;
    mdw.updateSettings({ fontSize: mdw.settings.fontSize + 1 });
    await sleep(300);
    expect("read: an unrelated setting doesn't re-render the page", d2.rendered.firstElementChild === keep, true);
    mdw.updateSettings({ fontSize: mdw.settings.fontSize - 1 });
    mdw.updateSettings({ strictLineBreaks: true });
    const strict = await until(() => d2.rendered.querySelector(".callout") && !d2.rendered.querySelector(".callout br"));
    expect("read: strict line breaks re-render the page", !!strict, true);
    await mdw.setMode(d2, "edit");
    await sleep(300);
    expect("edit: and the callout in the editor", !v2.dom.querySelector(".cm-rendered-callout br"), true);
    mdw.updateSettings({ strictLineBreaks: false });
    await sleep(300);
    expect("edit: switching back restores the break", !!v2.dom.querySelector(".cm-rendered-callout br"), true);
  } catch (e) {
    failures++;
    log("FAIL crashed: " + (e && e.stack ? e.stack : e));
  } finally {
    log(failures ? `${failures} FAILED` : "ALL PASSED");
    await sleep(100);
    await invoke("dev_exit", { code: failures ? 1 : 0 });
  }
})();
