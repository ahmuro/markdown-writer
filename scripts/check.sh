#!/bin/bash
# Builds the debug app and runs the automated checks in its real window
# (run: npm run check, or npm run check -- features render).
#   Suites: interaction ui features selection render session safety locale
#   (default: all). locale exports a PDF under a Spanish locale, and is
#   skipped if none is installed.
#   OUT=dir      where logs, screenshots and PDFs go (default /tmp/mdw-check)
#   NO_BUILD=1   reuse the current debug build
# Each suite runs with its own XDG directories under $OUT, so your settings,
# recent files and drafts aren't touched, and links they open are only
# logged; the selection suite does replace the clipboard. Exits non-zero if any check fails or a suite doesn't finish.
set -u
cd "$(dirname "$0")/.."
OUT=${OUT:-/tmp/mdw-check}
BIN=src-tauri/target/debug/markdown-writer
SAMPLE=$PWD/samples/showcase.md
LT_PORT=8099
suites=${*:-interaction ui features selection render session safety locale}
status=0

mkdir -p "$OUT"
if [ -z "${NO_BUILD:-}" ]; then
  npm run tauri build -- --debug --no-bundle >"$OUT/build.log" 2>&1 || {
    echo "Debug build failed; see $OUT/build.log"
    exit 1
  }
fi

# Links the checks open go to this stand-in xdg-open, which writes them to
# the suite's opened.log instead of opening your browser.
mkdir -p "$OUT/bin"
printf '%s\n' '#!/bin/sh' 'echo "$*" >>"$(dirname "$XDG_DATA_HOME")/opened.log"' >"$OUT/bin/xdg-open"
chmod +x "$OUT/bin/xdg-open"

# run NAME DIR PRELUDE TEST [VAR=value...]: one launch of the app with TEST
# evaluated in it, and any extra environment.
run() {
  local name=$1 dir=$2 prelude=$3 test=$4
  shift 4
  printf "%s\n" "$prelude" | cat - "$test" >"$dir/run.js"
  env PATH="$OUT/bin:$PATH" "$@" XDG_DATA_HOME=$dir/data XDG_CACHE_HOME=$dir/cache XDG_CONFIG_HOME=$dir/config MDW_EVAL=$dir/run.js \
    timeout 240 "$BIN" >"$dir/log.txt" 2>&1
  local code=$? pass fail
  pass=$(grep -c '\] PASS' "$dir/log.txt")
  fail=$(grep -c '\] FAIL' "$dir/log.txt")
  printf "%-12s %3s passed, %s failed" "$name" "$pass" "$fail"
  grep -q '\] SKIP' "$dir/log.txt" && printf " (%s)" "$(grep -o 'SKIP.*' "$dir/log.txt" | paste -sd ';')"
  echo
  grep -A2 '\] FAIL\|CRASH\|error:\|rejection:' "$dir/log.txt" | sed 's/^/    /'
  grep -q 'ALL PASSED\|[0-9] FAILED\|DONE\|phase 1:\|pdf done' "$dir/log.txt" || echo "    didn't finish (exit code $code); see $dir/log.txt"
  if [ "$code" -ne 0 ] || [ "$fail" -gt 0 ] || grep -q 'CRASH' "$dir/log.txt"; then status=1; fi
}

for suite in $suites; do
  dir=$OUT/$suite
  rm -rf "$dir" && mkdir -p "$dir/doc-test/My Notes"
  base="window.__MDW_OUT__='$dir';"
  case $suite in
    interaction | ui) run "$suite" "$dir" "$base window.__MDW_SAMPLE__='$SAMPLE';" "tests/$suite-check.js" ;;
    features)
      python3 tests/mock-languagetool.py $LT_PORT "$dir/lt.log" &
      lt=$!
      sleep 0.5
      run features "$dir" "$base window.__MDW_LT__='http://127.0.0.1:$LT_PORT';" tests/features-check.js
      kill $lt
      ;;
    selection | render) run "$suite" "$dir" "$base" "tests/$suite-check.js" ;;
    session)
      run session-1 "$dir" "$base window.__MDW_PHASE__=1;" tests/session-check.js
      mv "$dir/log.txt" "$dir/log-1.txt"
      run session-2 "$dir" "$base window.__MDW_PHASE__=2;" tests/session-check.js
      ;;
    safety)
      # A Windows-1252 file: "café “mañana” €".
      printf 'caf\xe9 \x93ma\xf1ana\x94 \x80\n' >"$dir/doc-test/latin1.md"
      # The start of a PNG, and a file with Windows line endings.
      printf '\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR' >"$dir/doc-test/photo.png"
      printf 'one\r\ntwo\r\n' >"$dir/doc-test/crlf.md"
      run safety "$dir" "$base" tests/safety-check.js
      ;;
    locale)
      es=$(locale -a 2>/dev/null | grep -im1 '^es_.*utf-\?8$')
      if [ -n "$es" ]; then
        run "locale" "$dir" "$base" tests/locale-check.js LANG="$es" LC_ALL="$es" LANGUAGE=es
      else
        echo "locale         skipped: no Spanish UTF-8 locale installed (locale -a)"
      fi
      ;;
    *) echo "unknown suite: $suite"; status=1 ;;
  esac
done
echo "Logs and screenshots: $OUT"
exit $status
