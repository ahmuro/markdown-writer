#!/bin/sh
# Runs the Tauri CLI (npm run tauri -- …). Release builds also get compiler
# flags that take this computer's folders out of the app: Rust writes the path
# of every source file into its panic messages, which would give the user name
# of whoever built the app to everyone who downloads it.
#
# Only release builds, since the flags differ from those of a plain `cargo
# check` or a debug build, and switching between them recompiles everything.
# (Cargo's trim-paths profile setting will replace this once it's stable.)
cd "$(dirname "$0")/.." || exit 1

release=
for arg in "$@"; do
  case $arg in
    build) release=1 ;;
    --debug | -d) release= && break ;;
    --) break ;;
  esac
done

if [ -n "$release" ]; then
  # Flags are separated by \037, so folders with spaces work. These replace
  # RUSTFLAGS (makepkg sets it, for one), so its flags are carried over. The
  # last match wins, so the more specific folders come after the home folder.
  sep=$(printf '\037')
  flags=${CARGO_ENCODED_RUSTFLAGS:-}
  if [ -z "$flags" ]; then
    for flag in ${RUSTFLAGS:-}; do flags="${flags:+$flags$sep}$flag"; done
  fi
  for map in "$HOME=/home" "${CARGO_HOME:-$HOME/.cargo}=/cargo" "$PWD=/markdown-writer"; do
    flags="${flags:+$flags$sep}--remap-path-prefix=$map"
  done
  export CARGO_ENCODED_RUSTFLAGS="$flags"
fi

exec node_modules/.bin/tauri "$@"
