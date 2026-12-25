# Notes for Claude

Markdown Writer is a Tauri 2 (Rust) + CodeMirror 6 (TypeScript) markdown
editor with Obsidian-style live preview. It's built for Linux (rpm and
AppImage, GNOME look), and the same code builds for macOS. README.md is the
user-facing documentation: features, shortcuts, building, the checks and
the project layout. Read it first. This file covers what the README doesn't.

## Working here

- **Commits.** The maintainer commits and pushes; don't commit or push
  unless asked.
- **Keep the README current.** When a feature, shortcut, setting or file
  changes, update the README in the same change.
- **Wording.** UI text is British English ("colour") and sentence case, in
  GNOME's plain style. Be clear and brief, and say what something does.
- **Design.** The app follows libadwaita (GNOME HIG): a header bar with
  tabs, Preferences rather than crowded menus, blue accent by default.
  Colours come from CSS tokens in `src/styles/app.css`: Adwaita dark and
  light, then a macOS palette in `[data-palette="macos"][data-theme=…]`
  blocks that override only what differs. Use tokens, not hard-coded
  colours. PDF output has its own fixed light colours (`.print-doc` in
  `src/styles/rendered.css`).
- **Nothing personal.** The repository is public: no real names, home
  folders, e-mail addresses or private notes in code, tests, samples or
  screenshots. Made-up paths are `/home/u` or `/home/someone`.
- **Licence.** GPL-3.0-only. Check that a new dependency's licence is
  compatible.
- **Installed copies.** Rebuilding doesn't update an AppImage installed
  through an AppImage manager (Gear Lever and the like), since that's a
  copy. Say so when a change needs it.

## Commands

```sh
npm install
npm run tauri build -- --debug --no-bundle   # debug binary only, for the checks
npm run check                                # build debug + run every check
npm run check -- features                    # one suite
npm run tauri build                          # release .rpm and .AppImage
npm run build:github -- rpm                  # package what's on GitHub (or appimage, dmg, arch)
npx tsc --noEmit -p .                        # type-check the frontend
(cd src-tauri && cargo check && cargo test)  # Rust (cargo comes from rustup)
```

`npm run tauri` runs `scripts/tauri.sh`. For release builds it adds
`--remap-path-prefix` flags, so the binary doesn't contain the builder's home
folder. After changing the build, check it:
`strings src-tauri/target/release/markdown-writer | grep "$HOME"` should
print nothing.

`scripts/build-from-github.sh` and `packaging/arch/PKGBUILD` build the public
repository, not the working copy: the maintainer pushes, then builds with
them. A new build or runtime dependency goes in the PKGBUILD, in the script's
`check_tools` and in the README. To test changes to either before they're
pushed, commit them to a scratch clone and point git at it with
`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.file:///path/to/clone.insteadOf
GIT_CONFIG_VALUE_0=https://github.com/ahmuro/markdown-writer.git`, with a
stand-in `sudo` on the PATH so nothing gets installed.

Before reporting a change as done, run `npx tsc --noEmit -p .`, plus
`cargo check` if Rust changed, and `npm run check`. Give the actual pass/fail
counts. The `interaction` suite's two "context menu Paste" checks
occasionally fail on clipboard timing; rerun that suite before treating it
as real. `interaction` and `selection` use the clipboard and need the window
focus, so nothing else may run beside them; the other suites can run side by
side (each with its own `OUT`), but not during a build. Rebuild the release bundles when the user will want to try the
change in the installed app.

## Seeing the app

The checks run the real window: a debug build with `MDW_EVAL=script.js`
evaluates the script after the page loads (`src-tauri/src/devtools.rs`).
The single-instance handoff is skipped in that mode, so it works while the
app is open. To look at something, write a small script on the pattern of
`tests/ui-check.js` and run the debug binary with it. Use your own
`XDG_DATA_HOME`/`XDG_CACHE_HOME`/`XDG_CONFIG_HOME`, as `scripts/check.sh` does,
so the user's settings and drafts stay untouched. Then open the PNGs.

- **Test API.** `window.__mdw` (end of `src/main.ts`) exposes docs,
  `active()`, `openPaths`, `settings`, `updateSettings`,
  `openPreferences`, `commands`, `exportPdfTo` and more. Replace
  `saveAsDialog.show` to answer the Save As dialog, which is GNOME's own
  file chooser and can't be filled in from the app.
- **Debug-only commands.**
  - `dev_snapshot {path}`: PNG of the window.
  - `dev_click {x, y, button}`: a real GTK click.
  - `dev_log`: a line on stdout.
  - `dev_exit`: quit the test run.
  - clipboard: `dev_set_clipboard_text`, `dev_get_clipboard_text`,
    `dev_set_clipboard_image` and `dev_set_clipboard_files` (as a file
    manager's Copy, which WebKit hides from the page).
  - `dev_remove_file`: delete a file.
- **Writing checks.** Use `expect(name, actual, expected)` and end with
  `ALL PASSED`/`N FAILED` (or `DONE`), like `tests/safety-check.js`.
  `scripts/check.sh` counts the `PASS`/`FAIL` lines and reports a suite
  that never logs its end. The script runs again on every page load, so a
  check that might navigate the window needs a `sessionStorage` run counter
  (see the safety suite).

## How it fits together

- **Frontend.**
  - `src/main.ts`: startup, window chrome, keyboard shortcuts, the app
    menu and theme application (`data-theme`, `data-palette`,
    `--accent-base` on `<html>`).
  - Settings: a single object in localStorage (`mdw.settings.v1`,
    `src/app/settings.ts`). `load()` migrates old shapes, then `validate()`
    makes the result match `DEFAULTS`, dropping wrong types and unknown keys.
    Add new fields to `DEFAULTS`, and list a new choice in `CHOICES`.
  - Live preview: CodeMirror decorations and widgets in `src/editor/`.
  - Reading view and PDF: rendered by the markdown-it pipeline in
    `src/render/`.
- **Links.** `openLink` (`src/app/workspace.ts`) decides what a link does,
  for clicks in the text and inside rendered blocks (`openLinkFacet` in
  `src/editor/widgets.ts`). The web view must never follow a link itself:
  that would replace the app. A navigation guard in `lib.rs` blocks
  anything but the app's own page, so a link that slips through does
  nothing rather than reloading the window. Links never run programs;
  `opensWithDefaultApp` lists the file types they may open.
- **Styles in rendered documents.** `style` attributes stay allowed: KaTeX
  and table alignment need them. Instead, `contain: paint` on `.reading-view`
  and `.cm-scroller` keeps a document's HTML (and its use of the app's own
  classes) inside its pane, and the sanitiser drops the popover and command
  attributes, which would open above it. The `safety` suite checks both.
- **Ids in rendered documents.** The sanitiser prefixes every id from a
  document with `user-content-` (`src/render/slug.ts`), so a document can't
  take over the app's own ids (`#outline`, `#print-root`). Headings get
  GitHub-style ids; `findAnchor` and `headingFor` resolve `#fragment` links
  in the reading view and the editor.
- **Backend.**
  - Every Tauri command is listed in `generate_handler!` in
    `src-tauri/src/lib.rs`. A command that isn't `async` runs on the main
    thread and freezes the window while it works, so file work goes through
    `files::blocking`.
  - Plugin and window permissions are in `src-tauri/capabilities/default.json`.
  - Backend-to-frontend events: `open-files`, `menu-preferences`,
    `menu-quit`.
- **PDF on Linux.** `pdf.rs` prints the page through WebKitGTK's print
  operation straight to a file, on GTK's file printer, whose name is
  translated, so it's looked up with `dgettext` (the `locale` suite). The
  print goes to a private temporary file, and the finished PDF is saved with
  `files::write_bytes`, like a document. WebKit ignores `@page` margin boxes,
  so page numbers are stamped in between with lopdf. The frontend fills
  `#print-root` first (`src/app/pdf.ts`), with tables shrunk to fit.
- **Spelling and grammar.**
  - Spelling: Hunspell dictionaries through spellbook (`spell.rs`).
  - Grammar: LanguageTool (`languagetool.rs`, local server on port 8081).
    Requests use annotated text. LanguageTool checks the text with each
    `interpretAs` in place of its markup, but reports match offsets for the
    original, so they index the concatenated pieces, markup included
    (`src/editor/proofing.ts`).
- **Icons.** `npm run icons` regenerates `src-tauri/icons/` (Linux) and
  `src-tauri/icons/macos/` from `assets-src/`. `desktop.rs` embeds the Linux
  PNGs to install them for the AppImage entry.
- **KaTeX.** `package.json` overrides `@vscode/markdown-it-katex` to use
  the top-level katex, so there's one KaTeX (and no audit warning).

## macOS

The maintainer builds the Mac app on their own Mac (pull, then
`npm run tauri build`) and reports back. This Linux machine can't compile
or run macOS code.

- **Where the Mac differences live.**
  - `src/app/platform.ts`: `isMac`, ⌘ shortcuts and their labels.
  - `src-tauri/tauri.macos.conf.json`: window, bundle and icons. Tauri
    merges it over `tauri.conf.json`, and arrays are replaced whole.
  - `src-tauri/src/macos.rs`: the menu bar.
  - Rust gated by `#[cfg(target_os = "macos")]`:
    - `pdf.rs`: the print job, built with objc2 because Tauri's `print()`
      has no margins.
    - `system.rs`: fonts via `osascript`, and the accent colour.
    - `spell.rs` and `languagetool.rs`: macOS search paths.
- **Mac-only Rust is never compiled here.** Check every objc2 call against
  the crate sources in `~/.cargo/registry/src/*/` (objc2-app-kit,
  objc2-foundation and objc2-web-kit 0.3.2, the versions wry locks). Mind
  the feature flags in `Cargo.toml`. Prefer approaches that fail gracefully
  at runtime, and tell the maintainer which parts are untested until their
  next Mac build.
- **Window buttons.** `trafficLightPosition` (y = 25) and `.macos #titlebar`
  padding were tuned against screenshots from the Mac. Change them only with
  a new screenshot.
