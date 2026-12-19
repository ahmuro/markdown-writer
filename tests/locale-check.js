// Debug-only check that PDF export works when the desktop isn't in English
// (GTK's file printer has a translated name). scripts/check.sh runs it with
// a Spanish locale. Prepend `window.__MDW_OUT__='/tmp/dir';`.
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
  try {
    for (let i = 0; i < 100 && !(window.__mdw && window.__mdw.commands); i++) await sleep(100);
    const mdw = window.__mdw;
    log(`locale: ${navigator.language}`);
    const doc = mdw.createDoc("# Hola\n\nUn párrafo con acentos: canción, año, ¿qué?\n");
    const path = `${window.__MDW_OUT__}/locale.pdf`;
    let error = null;
    await mdw.exportPdfTo(doc, path, { paper: "iso_a4", landscape: false, margin: "normal", pageNumbers: true }).catch((e) => (error = String(e)));
    expect("PDF export succeeds", error, null);
    expect("the PDF is written", await invoke("file_exists", { path }), true);
    const url = window.__TAURI_INTERNALS__.convertFileSrc(path);
    const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
    expect("it is a PDF", String.fromCharCode(...bytes.slice(0, 5)), "%PDF-");
    expect("and isn't opened as text", String(await invoke("read_text_file", { path }).catch((e) => e)), (m) => m.includes("isn't a text file"));
  } catch (e) {
    failures++;
    log("FAIL crashed: " + (e && e.stack ? e.stack : e));
  } finally {
    log(failures ? `${failures} FAILED` : "ALL PASSED");
    await sleep(100);
    await invoke("dev_exit", { code: failures ? 1 : 0 });
  }
})();
