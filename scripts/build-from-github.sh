#!/bin/sh
# Builds Markdown Writer from a fresh copy of its public GitHub repository, so
# the result is exactly what's been pushed, never local changes.
#
#   sh scripts/build-from-github.sh [rpm | appimage | dmg | arch] [folder]
#   npm run build:github -- [rpm | appimage | dmg | arch] [folder]
#
#   rpm        for Fedora and other rpm distributions
#   appimage   for any Linux distribution
#   dmg        for macOS (on a Mac)
#   arch       for Arch, CachyOS and the like: a pacman package, installed too
#
# Without a format it picks the one for this system. The package goes to
# `folder` (default: the current one). The script needs nothing else from the
# repository, so it also works on its own:
#
#   curl -fsSL https://raw.githubusercontent.com/ahmuro/markdown-writer/master/scripts/build-from-github.sh | sh
set -eu

REPO=https://github.com/ahmuro/markdown-writer.git

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() {
  printf '%s\n' "$*" >&2
  exit 1
}
have() { command -v "$1" >/dev/null 2>&1; }

default_format() {
  if [ "$(uname -s)" = Darwin ]; then
    echo dmg
  elif have pacman; then
    echo arch
  elif have dnf || have zypper; then
    echo rpm
  else
    echo appimage
  fi
}

# Stops with a list of what's missing and, where it's known, how to get it.
check_tools() {
  missing=
  have git || missing="$missing git"
  if [ "$1" = arch ]; then
    have makepkg || missing="$missing makepkg"
  else
    have npm || missing="$missing npm"
    # Node.js 20 or newer.
    node -e 'process.exit(parseInt(process.versions.node) >= 20 ? 0 : 1)' 2>/dev/null || missing="$missing node(20+)"
    # rustup without a toolchain has a cargo that doesn't run.
    cargo --version >/dev/null 2>&1 || missing="$missing cargo"
    have cc || missing="$missing cc"
    if [ "$1" != dmg ]; then
      pkg-config --exists webkit2gtk-4.1 2>/dev/null || missing="$missing webkit2gtk-4.1"
    fi
    if [ "$1" = appimage ]; then
      have file || missing="$missing file"
      pkg-config --exists librsvg-2.0 2>/dev/null || missing="$missing librsvg"
    fi
  fi
  [ -n "$missing" ] || return 0

  echo "To build this you still need:$missing" >&2
  if [ "$1" = dmg ]; then
    die "Install them with:
  xcode-select --install
  brew install node
  curl https://sh.rustup.rs -sSf | sh"
  elif have pacman; then
    die "Install them with:
  sudo pacman -S --needed base-devel git nodejs npm rust webkit2gtk-4.1 librsvg
(leave out rust if you have rustup; then run: rustup default stable)"
  elif have dnf; then
    die "Install them with:
  sudo dnf install git nodejs nodejs-npm cargo gcc file webkit2gtk4.1-devel librsvg2-devel"
  fi
  die "Install them with your package manager (the -dev or -devel packages of
WebKitGTK 4.1 and librsvg), and Rust from https://rustup.rs if it's too old."
}

main() {
  format=${1:-$(default_format)}
  case $format in
    rpm | appimage | arch) [ "$(uname -s)" = Linux ] || die "A $format package can only be built on Linux." ;;
    dmg) [ "$(uname -s)" = Darwin ] || die "A dmg can only be built on a Mac." ;;
    -h | --help)
      echo "Usage: build-from-github.sh [rpm | appimage | dmg | arch] [folder]"
      exit 0
      ;;
    *) die "Unknown format: $format (use rpm, appimage, dmg or arch)." ;;
  esac
  check_tools "$format"
  mkdir -p "${2:-.}"
  out=$(cd "${2:-.}" && pwd)

  # Not in /tmp, which is often kept in memory: a build takes a few GB.
  cache=${XDG_CACHE_HOME:-$HOME/.cache}
  mkdir -p "$cache"
  work=$(mktemp -d "$cache/markdown-writer-build.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' HUP INT TERM

  say "Downloading $REPO"
  git clone --quiet "$REPO" "$work/markdown-writer"
  cd "$work/markdown-writer"
  git log -1 --format='Latest commit: %h %s (%cd)' --date=short

  if [ "$format" = arch ]; then
    say "Building and installing the pacman package"
    cd packaging/arch
    # From `curl … | sh`, stdin is this script, so ask questions on the terminal.
    if [ ! -t 0 ] && (: </dev/tty) 2>/dev/null; then exec </dev/tty; fi
    PKGDEST=$out makepkg -si
  else
    say "Building the $format"
    npm ci --no-audit --no-fund
    if [ "$format" = rpm ]; then
      # Numbered by commit, so dnf sees a newer build as an update.
      release="$(git rev-list --count HEAD).g$(git rev-parse --short=7 HEAD)"
      set -- --config "{\"bundle\":{\"linux\":{\"rpm\":{\"release\":\"$release\"}}}}"
    else
      set --
    fi
    npm run tauri build -- --bundles "$format" "$@" -- --locked
    case $format in
      rpm) set -- src-tauri/target/release/bundle/rpm/*.rpm ;;
      appimage) set -- src-tauri/target/release/bundle/appimage/*.AppImage ;;
      dmg) set -- src-tauri/target/release/bundle/dmg/*.dmg ;;
    esac
    [ -f "$1" ] || die "The build finished, but there's no $format."
    cp "$1" "$out/"
    say "Done: $out/$(basename "$1")"
    if [ "$format" = rpm ] && have dnf; then
      echo "Install or update it with:"
      echo "  sudo dnf install \"$out/$(basename "$1")\""
    fi
  fi
}

# All on one line, so the shell has read the whole script before it starts
# and reads nothing after it.
main "$@"; exit
