// Debug-only UI smoke test. Run with:
//   MDW_EVAL=$PWD/tests/ui-check.js MDW_OUT=/some/dir npm run tauri dev
// Takes screenshots of the real WebKitGTK window and exports a PDF.
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const out = window.__MDW_OUT__ || "/tmp";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (m) => invoke("dev_log", { message: String(m) });
  window.addEventListener("error", (e) => log("error: " + e.message + " @ " + e.filename + ":" + e.lineno));
  window.addEventListener("unhandledrejection", (e) => log("rejection: " + (e.reason?.stack || e.reason)));
  try {
    for (let i = 0; i < 100 && !window.__mdw; i++) await sleep(100);
    const mdw = window.__mdw;
    const sample = window.__MDW_SAMPLE__;
    await mdw.openPaths([sample]);
    await sleep(2500); // fonts, katex, mermaid
    const doc = mdw.active();
    const view = doc.view;

    // 1. Live preview, cursor parked at the end (nothing revealed near the top)
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    view.scrollDOM.scrollTop = 0;
    await sleep(600);
    await invoke("dev_snapshot", { path: `${out}/01-live-top.png` });

    // 2. Cursor on the heading + inside inline math: syntax revealed
    const text = view.state.doc.toString();
    const at = text.indexOf("A(x, y)") + 2;
    view.dispatch({ selection: { anchor: at } });
    view.focus();
    view.scrollDOM.scrollTop = 0;
    await sleep(500);
    await invoke("dev_snapshot", { path: `${out}/02-live-reveal.png` });

    // 3. Scroll to the table / mermaid section
    const tablePos = text.indexOf("Common kernels");
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    const block = view.lineBlockAt(tablePos);
    view.scrollDOM.scrollTop = block.top - 20;
    await sleep(1500);
    await invoke("dev_snapshot", { path: `${out}/03-live-middle.png` });

    // 3b. Callouts rendered, then revealed with the cursor inside one
    const calloutPos = text.indexOf("> [!tip]");
    view.scrollDOM.scrollTop = view.lineBlockAt(calloutPos).top - 120;
    await sleep(600);
    await invoke("dev_snapshot", { path: `${out}/03b-callouts.png` });
    view.dispatch({ selection: { anchor: text.indexOf("Gaussian kernel is") } });
    await sleep(400);
    await invoke("dev_snapshot", { path: `${out}/03c-callout-reveal.png` });
    view.dispatch({ selection: { anchor: view.state.doc.length } });

    // 4. Further down: lists, code, html table
    const listPos = text.indexOf("## Checklist");
    view.scrollDOM.scrollTop = view.lineBlockAt(listPos).top - 20;
    await sleep(800);
    await invoke("dev_snapshot", { path: `${out}/04-live-lists.png` });

    const codePos = text.indexOf("## Code");
    view.scrollDOM.scrollTop = view.lineBlockAt(codePos).top - 20;
    await sleep(800);
    await invoke("dev_snapshot", { path: `${out}/05-live-bottom.png` });

    // 5. Context menu
    const rect = view.contentDOM.getBoundingClientRect();
    const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: rect.left + 120, clientY: 300 });
    view.contentDOM.dispatchEvent(ev);
    await sleep(200);
    const fmt = Array.from(document.querySelectorAll(".menu-item")).find((el) => el.textContent.includes("Insert"));
    fmt?.dispatchEvent(new MouseEvent("mouseenter"));
    await sleep(400);
    await invoke("dev_snapshot", { path: `${out}/06-context-menu.png` });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await sleep(100);

    // 6. Reading view
    await mdw.setMode(doc, "read");
    doc.reading.scrollTop = 0;
    await sleep(1500);
    await invoke("dev_snapshot", { path: `${out}/07-reading.png` });
    doc.reading.querySelector("details.callout").open = true;
    const co = doc.reading.querySelector(".callout").getBoundingClientRect().top;
    doc.reading.scrollTop += co - doc.reading.getBoundingClientRect().top - 160;
    await sleep(300);
    await invoke("dev_snapshot", { path: `${out}/07b-reading-callouts.png` });
    await mdw.setMode(doc, "edit");

    // 7. Light theme
    mdw.updateSettings({ theme: "light" });
    view.scrollDOM.scrollTop = 0;
    await sleep(1500);
    await invoke("dev_snapshot", { path: `${out}/08-light.png` });
    view.scrollDOM.scrollTop = view.lineBlockAt(calloutPos).top - 120;
    await sleep(600);
    await invoke("dev_snapshot", { path: `${out}/08b-light-callouts.png` });
    mdw.updateSettings({ theme: "system" });

    // 8. PDF export (inspect the print container while it renders)
    let probed = false;
    const probe = setInterval(() => {
      const root = document.getElementById("print-root");
      const m = root.querySelector(".mermaid-diagram");
      const svg = m?.querySelector("svg");
      if (svg && !probed) {
        probed = true;
        const r = svg.getBoundingClientRect();
        log(`svg: width=${svg.getAttribute("width")} style=${svg.getAttribute("style")} rect=${r.width}x${r.height} children=${svg.childElementCount}`);
      }
    }, 20);
    await mdw.exportPdfTo(doc, `${out}/showcase.pdf`, { paper: "iso_a4", landscape: false, margin: "normal", pageNumbers: true });
    await mdw.exportPdfTo(doc, `${out}/showcase-landscape.pdf`, { paper: "na_letter", landscape: true, margin: "narrow", pageNumbers: true });
    clearInterval(probe);
    if (!probed) log("no mermaid svg seen in print root");
    log("pdf done");
  } catch (e) {
    log("FAILED: " + (e?.stack || e));
    await invoke("dev_snapshot", { path: `${out}/error.png` }).catch(() => {});
  } finally {
    await sleep(300);
    await invoke("dev_exit", { code: 0 });
  }
})();
