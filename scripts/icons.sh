#!/bin/sh
# Regenerate the app icons (run: npm run icons):
#   assets-src/icon.svg        → src-tauri/icons/        Linux (rpm, AppImage, window)
#   assets-src/icon-macos.svg  → src-tauri/icons/macos/  macOS (see tauri.macos.conf.json)
# Both should be square, ideally with a 1024×1024 viewBox. Without
# icon-macos.svg, the Mac app gets icon.svg too.
set -e
cd "$(dirname "$0")/.."

# gen SOURCE DIR KEEP: every platform's icons from SOURCE into DIR, then only
# the files named in KEEP are kept.
gen() {
  mkdir -p "$2"
  npx tauri icon "$1" -o "$2"
  for f in "$2"/*; do
    case " $3 " in
      *" $(basename "$f") "*) ;;
      *) rm -rf "$f" ;;
    esac
  done
}

gen assets-src/icon.svg src-tauri/icons "32x32.png 64x64.png 128x128.png 128x128@2x.png icon.png macos"
mac=assets-src/icon-macos.svg
[ -f "$mac" ] || mac=assets-src/icon.svg
gen "$mac" src-tauri/icons/macos "32x32.png 128x128.png 128x128@2x.png icon.icns icon.png"
ls src-tauri/icons src-tauri/icons/macos
