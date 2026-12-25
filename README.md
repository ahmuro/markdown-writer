# Markdown Writer

A focused markdown editor for Linux (and [macOS](#macos)) with Obsidian-style
live preview. No vault, no file manager: open, create and save `.md` files.

Built with **Tauri 2** (Rust) and **CodeMirror 6**, the same editor engine Obsidian uses.

There are no prebuilt downloads: one command builds the app from source and
packages it for your system. See [Installing](#installing).

## Features

- **Three views.** Live preview hides markdown syntax and renders it in
  place, showing it again wherever the cursor is. The reading view is fully
  rendered. The source view shows the text exactly as written, in monospace
  with line numbers, spaces as dots, tabs as arrows and trailing spaces
  marked, for when spacing makes markdown behave oddly. `Ctrl+E` cycles
  through all three, and `Ctrl+/` jumps straight to source and back.
- **Math.** `$inline$` and `$$block$$` LaTeX, rendered with KaTeX. While you
  edit a block, a live preview shows underneath. Chemistry works too:
  `$\ce{H2O}$`, `$\ce{CO2 + C -> 2 CO}$`, units with `$\pu{123 kJ//mol}$`.
- **Mermaid diagrams.** ` ```mermaid ` blocks render as diagrams in the app's
  theme. Templates are under *Insert → Mermaid diagram*.
- **Callouts.** Obsidian syntax: `> [!note] Title`, with the same types
  (tip, warning, danger, example, quote and so on, plus their aliases).
  `[!faq]-` starts folded, `[!faq]+` starts open; click the title to toggle.
  Templates are under *Insert → Callout*.
- **Front matter and tags.** A YAML block at the top shows as a properties
  panel: tags as pills, dates, checkboxes and lists. Click it to edit the
  YAML. The reading view shows tags at the top; PDFs leave front matter out.
  Tags autocomplete from the documents you've opened, in the `tags` field and
  after `#`. *Insert → Properties* adds a block.
- **Spelling and grammar.** Spelling is checked offline against the system's
  Hunspell dictionaries, several languages at once (English and Spanish in
  the same document is fine). Grammar and style come from LanguageTool,
  with each paragraph checked in its own language. Right-click an underline
  for suggestions, *Add to dictionary* or *Ignore*. See
  [Spelling and grammar](#spelling-and-grammar).
- **Tables.** GFM pipe tables and raw HTML tables are rendered, also inside
  lists and quotes. Click a cell to edit it. Right-click for *Table* actions:
  add or delete rows and columns, align, tidy. A table wider than the text
  column extends into the margins, and past the window edge it scrolls
  sideways on its own while the rest of the page stays put. In PDFs, wide
  tables shrink to fit the page.
- **HTML.** Entities (`&copy;`, `&mdash;`) show as their characters, and
  inline elements such as `<kbd>`, `<mark>`, `<sub>`, `<sup>`, `<u>` and
  `<small>` are formatted, with their tags hidden until the cursor reaches
  them. Block elements render as in the reading view, including a
  `<details>` section with markdown inside it. HTML in a document can style
  the document, but not cover the rest of the window.
- **Images.** Paste them (screenshots, copied images, copied image files),
  drag them in, or use *Insert → Image from file…*. Every image is copied into
  an `assets/` folder next to the document and linked with a relative path.
  `![alt|300](…)` sets the width. Other files and folders copied in a file
  manager paste as their paths.
- **PDF export** (`Ctrl+P`). Choose paper size, orientation, margins and
  page numbers; the PDF is written directly to a file through WebKitGTK's
  print engine (on macOS, through the print panel). Pages are light, with
  math, diagrams, callouts, highlighted code and footnotes.
- **Context menu.** Format, Paragraph and Insert submenus, similar to
  Obsidian, plus spelling and grammar fixes on underlined words. The
  reading view's menu has Copy, Select all and link actions. Text copied
  from the reading view keeps formulas as LaTeX (`$\pi r^2$`), diagrams as
  their Mermaid source and checkboxes as `[ ]` / `[x]`. Code blocks have a
  *Copy* button (shown on hover) in both the editing and reading views.
- **Outside changes.** When another program changes or deletes an open
  file, a bar above the document offers to reload it (or to keep your
  version if you have unsaved changes).
- **Safe saving.** Files are written to a temporary file and then moved
  into place, so a crash never leaves half a document. The file keeps its
  permissions, group, access control list and extended attributes (such as
  Finder tags). A file with several hard links, or one another user shares
  with you, is rewritten in place instead, to keep the links and the owner;
  until that's done, a complete copy sits next to it. Saving
  through a symbolic link updates the file it points to. Windows line
  endings are kept. Files that aren't UTF-8 (older Windows files, UTF-16)
  open without losing characters, with a note that saving stores them as
  UTF-8. Images, PDFs and other binary files aren't opened as text.
- **Nothing lost on close.** Open tabs come back on the next launch, with
  their cursor and scroll position. Untitled documents and unsaved changes
  are kept as drafts in `~/.local/share/dev.markdownwriter.editor/`, so
  closing the window never asks. Closing a single tab with unsaved text
  still does. Untitled documents stay "Untitled" until you save them.
  Turn this off in *Preferences → Documents*.
- **Preferences** (`Ctrl+,`): light or dark (or follow the system), the
  Adwaita or macOS colour theme, accent colour (or follow the system's),
  fonts for body text, headings and code (the bundled ones or any installed
  font), text size, line length, spelling and grammar, strict line breaks,
  and reopening documents on launch.
- GNOME-style window: one header bar with tabs, window buttons that follow
  your desktop's button layout, and blue accents by default.
- Tabs (drag to reorder), heading outline (`Ctrl+Shift+O`), find and replace
  (`Ctrl+F`), word count, recent files, and one window that opens files
  passed on the command line.

## Installing

This downloads the latest version from GitHub, builds it and packages it for
your system ([the script](scripts/build-from-github.sh), if you'd like to
read it first). It takes a few minutes. If a tool is missing, it stops and
says how to install it.

```sh
curl -fsSL https://raw.githubusercontent.com/ahmuro/markdown-writer/master/scripts/build-from-github.sh | sh
```

| System | What you get |
| ------ | ------------ |
| Arch, CachyOS | a pacman package, installed for you (it asks for your password) |
| Fedora and other rpm distributions | an `.rpm` in the current folder, and the command to install it |
| Other Linux distributions | an `.AppImage` in the current folder |
| macOS | a `.dmg` in the current folder (see [macOS](#macos)) |

To choose the package yourself, add `-s` and its name (`arch`, `rpm`,
`appimage` or `dmg`), and a folder for it if you like:
`… | sh -s appimage ~/Downloads`.

**To update,** run the same command again. Each build is numbered by commit,
so pacman and dnf treat a newer one as an update.

**On Arch and CachyOS** you can use the [PKGBUILD](packaging/arch/PKGBUILD)
directly instead. It builds the latest version from GitHub as well:

```sh
git clone https://github.com/ahmuro/markdown-writer.git
cd markdown-writer/packaging/arch
makepkg -si                          # again to update
sudo pacman -R markdown-writer-git   # to remove it
```

A package built with makepkg records the folder it was built in, so to pass
a build on to others, the rpm or AppImage is the better choice.

## Keyboard shortcuts

| Action                      | Shortcut              |
| --------------------------- | --------------------- |
| New / Open / Save / Save as | `Ctrl+N` / `Ctrl+O` / `Ctrl+S` / `Ctrl+Shift+S` |
| Close tab / quit            | `Ctrl+W` / `Ctrl+Q`   |
| Next / previous tab         | `Ctrl+Tab` / `Ctrl+Shift+Tab` (or `Ctrl+PgDn` / `Ctrl+PgUp`) |
| Outline / find and replace  | `Ctrl+Shift+O` / `Ctrl+F` |
| Cycle editing → reading → source / source | `Ctrl+E` / `Ctrl+/` |
| Export PDF                  | `Ctrl+P`              |
| Bold / italic / code        | `Ctrl+B` / `Ctrl+I` / ``Ctrl+` `` |
| Strikethrough / highlight   | `Ctrl+Shift+X` / `Ctrl+Shift+H` |
| Inline math / math block    | `Ctrl+M` / `Ctrl+Shift+M` |
| Link / code block           | `Ctrl+K` / `Ctrl+Shift+C` |
| Heading 1–6 / body text     | `Ctrl+1`…`Ctrl+6` / `Ctrl+0` |
| Bullet / numbered / task    | `Ctrl+Shift+8` / `Ctrl+Shift+7` / `Ctrl+L` |
| Text size                   | `Ctrl+=` / `Ctrl+-` / `Ctrl+scroll` |
| Preferences                 | `Ctrl+,`              |
| Paste as plain text         | `Ctrl+Shift+V`        |

Ctrl+click opens links, in the text and in rendered tables, callouts and
HTML. Web and email links open in your browser and mail app. Relative links
to other `.md` files open in a new tab. Links to a heading go to it, in the
same document (`#my-heading`, or Obsidian's `#My%20heading`) or another one
(`notes.md#my-heading`); headings get the same ids as on GitHub. Links to
PDFs, office documents,
images, audio and video open in their default app. Any other file (a script,
a program, a launcher) is only shown in its folder, never run, since a
document can come from anyone.

## Spelling and grammar

Spelling needs Hunspell dictionaries for your languages:

```sh
sudo pacman -S hunspell-en_us hunspell-es_any    # Arch, CachyOS
sudo dnf install hunspell-en hunspell-es          # Fedora
```

Every installed dictionary is used unless you pick some in *Preferences →
Spelling & grammar*. Words you add go to
`~/.local/share/dev.markdownwriter.editor/dictionary.txt`.

Grammar checking is off until you turn it on in the same place. It can use:

- **On this computer** (default): a LanguageTool server the app starts when
  needed and stops on quit. Install `languagetool` (Arch/CachyOS; it needs
  Java). The app looks for `languagetool-server.jar` in
  `/usr/share/java/languagetool/`, a few other system locations, or an
  unpacked download in `~/.local/share/languagetool/`. A server already
  running on port 8081 (for example `systemctl start languagetool`) is used
  as is.
- **LanguageTool public API**: nothing to install, but your text is sent to
  languagetool.org, with limits of 20 checks a minute.
- **LanguageTool Premium**: your account e-mail and an API key.
- **Other server**: any LanguageTool server URL, starting with `http://` or
  `https://`. Your text is sent to it, so Preferences says when the
  connection to it isn't encrypted.

## Desktop integration

The rpm and the Arch package install a desktop entry, so the app shows in
the app grid and dock with its icon and is offered for `.md` files. For the
AppImage, use *Preferences → System → Add to applications*. That writes
`~/.local/share/applications/markdown-writer.desktop` (pointing at the
AppImage) and installs the icons. *Make default* then makes it the app that
opens Markdown files. If you move the AppImage, use *Update*. If an AppImage
manager such as Gear Lever already added it, the app uses that entry
instead of adding a second one.

File dialogs go through the desktop portal, so on GNOME they're the
standard GNOME file chooser.

## Building

To work on the code, you need Rust (stable), Node.js 20 or newer, and the
WebKitGTK 4.1 development packages.

```sh
# Arch / CachyOS
sudo pacman -S --needed base-devel git nodejs npm rust webkit2gtk-4.1 librsvg
# Fedora
sudo dnf install git nodejs nodejs-npm cargo gcc file webkit2gtk4.1-devel librsvg2-devel

git clone https://github.com/ahmuro/markdown-writer.git
cd markdown-writer
npm install
npm run tauri dev        # run with hot reload
npm run tauri build      # release bundles of this checkout: .rpm and .AppImage
npm run build:github     # a package of the latest version on GitHub (see Installing)
npm run check            # automated checks (see below)
npm run icons            # regenerate the icons from assets-src/ (see App icon)
```

The bundles are written to `src-tauri/target/release/bundle/`. The release
binary alone is `src-tauri/target/release/markdown-writer`.

`npm run tauri` goes through `scripts/tauri.sh`, which keeps the build
machine's folder names, and with them its user name, out of release builds.
Use it rather than `cargo build` or `npx tauri` for builds meant for others.

### Automated checks

The checks run inside the real app window (a debug build) and drive it
like a user: typing, clicking, menus, saving, exporting PDFs. One command
builds the debug app and runs them all:

```sh
npm run check                     # every suite
npm run check -- features render  # some of them
```

Each suite prints its PASS/FAIL counts, with details for failures, and the
command exits non-zero if anything failed. Logs, screenshots and PDFs go to
`/tmp/mdw-check` (set `OUT=` to change it; `NO_BUILD=1` reuses the last
debug build). The runs use their own settings, recent files and drafts, and
they work while the app is open. Links they open go to a stand-in
`xdg-open` that only logs them, so your browser stays shut. The interaction
and selection suites replace your clipboard's contents.

| Suite | Covers |
| ----- | ------ |
| `interaction` | formatting commands, lists, callouts, tables, saving, images, paste, closing a tab with unsaved changes |
| `ui` | screenshots of every view and a sample PDF (no pass/fail) |
| `features` | the three views, front matter, tags, spelling, grammar (against `tests/mock-languagetool.py`), outside changes, preferences, menus |
| `selection` | clicking and right-clicking selections in all three views, and what Copy puts on the clipboard |
| `render` | wide and nested tables, nested quotes, HTML, `<details>`, typing among unclosed HTML, chemistry, and a PDF where every table must fit the page |
| `session` | two launches: the first leaves unsaved documents and quits, the second checks they came back |
| `safety` | Ctrl+click on web, mail, document and heading links (in the text, rendered blocks and the reading view), the window refusing to load other pages, HTML that tries to cover the window, which files links may open, document ids, Windows-1252, binary and CRLF files, stored settings, word count, reloading in the reading view |
| `locale` | PDF export under a Spanish locale (skipped if `locale -a` has no `es_*` UTF-8 locale) |

The spelling checks need English and Spanish Hunspell dictionaries. The
Rust unit tests (`cd src-tauri && cargo test`) cover saving, encodings,
desktop entries, page numbers and the navigation guard. Under the hood,
`scripts/check.sh` starts `src-tauri/target/debug/markdown-writer` with
`MDW_EVAL` pointing at a test script from `tests/`, which reports through
debug-only commands in `src-tauri/src/devtools.rs`.

### App icon

The icon's sources are `assets-src/icon.svg` (Linux) and
`assets-src/icon-macos.svg` (macOS, drawn to Apple's rounded-square grid).
To change the icon, edit either file or replace it with another square SVG
(a 1024×1024 viewBox works best), then run:

```sh
npm run icons        # regenerates src-tauri/icons/ and src-tauri/icons/macos/
```

Without `icon-macos.svg`, the Mac app uses `icon.svg` too. The next
`npm run tauri build` puts the new icons in the bundles and the desktop entry.

## Project layout

```
src/
  main.ts      startup, window chrome, keyboard shortcuts, app menu
  editor/      CodeMirror setup, live preview decorations, widgets, syntax
               extensions (math, ==highlight==), commands, tables, proofing
  render/      markdown-it pipeline (reading view and PDF), KaTeX, Mermaid,
               callouts, front matter
  app/         tabs and files, session restore, menus, dialogs, preferences,
               settings, fonts and accents, images, PDF, outline, spelling
               and grammar, outside changes; platform.ts holds the macOS
               differences
  styles/      app chrome and colour themes, live preview, rendered output
               and print
src-tauri/
  src/
    lib.rs       app setup, commands, file opening, navigation guard
    files.rs     safe saving, reading other encodings
    images.rs    assets/ folder handling, clipboard images
    pdf.rs       PDF export (WebKitGTK print to file and page numbers;
                 the macOS print panel)
    session.rs   session file and drafts of unsaved documents
    spell.rs     Hunspell spell checking (spellbook), personal dictionary
    languagetool.rs  LanguageTool requests, local server start/stop
    desktop.rs   applications entry, default app, file timestamps
    macos.rs     macOS menu bar
    system.rs    window-button layout, installed fonts, accent colour
    webview.rs   WebKit settings, clipboard text
    devtools.rs  debug-only hooks for the automated checks
  tauri.conf.json, tauri.macos.conf.json   app, window and bundle settings
assets-src/    icon sources (icon.svg, icon-macos.svg)
packaging/     arch/PKGBUILD
scripts/       tauri.sh (the Tauri CLI, as npm run tauri),
               build-from-github.sh, icons.sh, check.sh
tests/         the automated checks and a mock LanguageTool server
samples/       showcase.md, a document that uses every feature
```

## macOS

The same code builds a macOS app; `src-tauri/tauri.macos.conf.json` holds
the Mac-specific settings and is picked up automatically there. The command
in [Installing](#installing) makes a `.dmg` of what's on GitHub. To build a
local copy instead (on a Mac; Tauri can't build macOS apps from Linux):

```sh
xcode-select --install                 # Apple's compilers and SDK
curl https://sh.rustup.rs -sSf | sh    # Rust
brew install node                      # Node.js 20 or newer
npm install
npm run tauri build                    # .app and .dmg
```

The bundles are written to `src-tauri/target/release/bundle/macos/` and
`…/bundle/dmg/`. For one app that runs on both Apple Silicon and Intel,
run `rustup target add aarch64-apple-darwin x86_64-apple-darwin` and add
`-- --target universal-apple-darwin`. A build you make runs on your own Mac
as is; giving it to others needs an Apple Developer ID to sign and notarize
it, or macOS refuses to open it.

What's different on a Mac:

- **Window and menus.** macOS's own window buttons sit at the left of the
  header bar, and the menu bar has the app menu (Settings…, Quit) and an
  Edit menu. Shortcuts use ⌘ instead of Ctrl, ⌘-click opens links, and
  tabs switch with Ctrl+Tab or ⌘⇧[ / ⌘⇧].
- **Opening files.** Finder can open `.md` files with the app (the bundle
  registers itself for Markdown); *Preferences → System* is Linux-only and
  hidden.
- **PDF export** asks for paper, orientation and margins as on Linux, then
  opens the print panel set up with them and named after the document; its
  *PDF* button saves the file. There are no page numbers (the panel can't
  add them, so the option is hidden).
- **Spelling.** macOS has no Hunspell dictionaries, so spell checking stays
  out of Preferences until some are installed: put the `.dic` and `.aff`
  files (from LibreOffice's dictionaries, or copied from a Linux system's
  `/usr/share/hunspell`) in `~/Library/Spelling`. Homebrew's
  `/opt/homebrew/share/hunspell` is searched too.
- **Grammar on this computer:** `brew install languagetool` (it brings Java).
  Words you add to the dictionary go to
  `~/Library/Application Support/dev.markdownwriter.editor/`.
- **Colours.** The macOS theme (neutral greys, Xcode's syntax colours,
  macOS's accent colours) is the default; *Preferences → Theme* switches to
  Adwaita. The accent follows macOS's accent colour.
- **Fonts.** The font lists offer the bundled fonts and every installed
  family (read from AppKit's font manager through `osascript`).

## Licence

Markdown Writer is free software under the [GNU General Public License,
version 3](LICENSE). It comes with no warranty.

The bundled fonts (Inter, JetBrains Mono and Source Serif 4) are under the
SIL Open Font License 1.1.
