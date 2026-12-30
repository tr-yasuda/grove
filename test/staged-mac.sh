#!/bin/sh
# Run the real PTY and restart scenarios in a disposable copy of the bundle.
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
dir=$(cd "$dir" && pwd -P)
bundle="$dir/Grove.app"
ditto release/Grove.app "$bundle"
app="$bundle/Contents/Resources/app"
test -x "$app/node_modules/node-pty/build/Release/spawn-helper"
test -s "$app/node_modules/node-pty/build/Release/pty.node"
test -f "$app/node_modules/fast-xml-parser/package.json"
test -f "$app/node_modules/smol-toml/package.json"
test -s "$bundle/Contents/Resources/LICENSE.grove"
test -s "$bundle/Contents/Resources/LICENSE"
test -s "$bundle/Contents/Resources/LICENSES.chromium.html"
test ! -e "$app/node_modules/.pnpm"
node test/staged-custom-elements.mjs "$app"
node --experimental-import-meta-resolve test/staged-imports.ts "$app"
sed 's@../out/@./out/@g' test/desktop.mjs > "$app/probe.mjs"
sed -i '' 's@out/main.js@probe.mjs@' "$app/package.json"
codesign --force --deep --sign - "$bundle"
mkdir "$dir/repo"
git -C "$dir/repo" init -q
echo "// base" > "$dir/repo/main.ts"
git -C "$dir/repo" add main.ts
git -C "$dir/repo" -c user.name=Test -c user.email=test@example.org commit -qm base
export PATH="$PWD/test/fixtures:$PATH"
cd "$dir"
for phase in run reopen; do
  GROVE_TEST_DIR="$dir" ADE_WORKTREES="$dir/trees" SHELL=/bin/sh GROVE_FAKE=1 GROVE_PHASE="$phase" \
    "$bundle/Contents/MacOS/Electron" > "$dir/$phase.log" 2>&1 || { cat "$dir/$phase.log"; exit 1; }
  cat "$dir/$phase.log"
  grep -q PASS "$dir/$phase.log"
done
