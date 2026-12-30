#!/bin/sh
# Isolated Linux smoke test. The flags are for the disposable CI sandbox only.
set -eu
dir=$(mktemp -d)
cleanup() {
  status=$?
  if [ "$status" != 0 ] && [ -f "$dir/packlog" ]; then
    tail -c 1800 "$dir/packlog" || true
  fi
  rm -rf "$dir"
}
trap cleanup EXIT
app="grove-$(node -p "require('./package.json').version")-$(node -p process.arch)"
(cd release/assets && sha256sum --check SHA256SUMS)
tar -xzf "release/assets/${app%-x64}-linux-x64.tar.gz" -C "$dir"
mv "$dir/$app" "$dir/app"
test -s "$dir/app/LICENSE.grove"
# Bundled runtime dependencies must survive without access to the source tree.
modules="$dir/app/resources/app/node_modules"
test -z "$(find "$modules" -type l -print -quit)"
test ! -e "$modules/.pnpm"
test ! -e "$modules/vitest"
node --experimental-import-meta-resolve test/staged-imports.ts "$dir/app/resources/app"
test -f "$modules/monaco-editor/package.json"
test -s "$modules/monaco-editor/esm/vs/languages/features/typescript/lib/typescriptServices.js"
test "$(find "$modules/monaco-editor" -type f | wc -l)" -eq 2
test -f "$modules/fast-xml-parser/package.json"
test -f "$modules/smol-toml/package.json"
test -f "$modules/slimdom/package.json"
test -f "$modules/yaml/package.json"
test ! -e "$modules/prettier"
test -f "$modules/node-pty/build/Release/pty.node"
test -f "$modules/editorconfig/node_modules/@one-ini/wasm/package.json"
test -f "$dir/app/notices/monaco-editor/"*/version.txt
test -s "$dir/app/notices/monaco-editor/"*/ThirdPartyNotices.txt
test -f "$dir/app/notices/@one-ini/wasm/"*/version.txt
cp -r test "$dir/"
cd "$dir"
node test/staged-custom-elements.mjs app/resources/app
mkdir -p lookup/node_modules/widget
printf '%s\n' 'export {};' >lookup/main.cts
printf '%s\n' '{"name":"widget","version":"1.2.3","types":"index.d.ts"}' >lookup/node_modules/widget/package.json
printf '%s\n' 'export declare const widget: true;' >lookup/node_modules/widget/index.d.ts
node <<'JS'
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { lookupDependencyType } from "./app/resources/app/out/modules/editor/dependencyTypeLookup.js";
const source = 'import "widget";';
const result = await lookupDependencyType({ root: resolve("lookup"), path: "main.cts", request: { source, offset: 10 } });
assert.equal(result.status, "found");
assert.equal(result.provider.version, "1.2.3");
assert.equal(result.declarationPath, "node_modules/widget/index.d.ts");
JS
echo "PASS 配布版のワーカーで型宣言を解決"
node test/staged-thymeleaf.ts ./app/resources/app
echo "PASS 配布版の Worker で Thymeleaf のフラグメントを解決"
timeout 5 ./app/grove --ozone-platform=headless --no-sandbox --disable-gpu --user-data-dir="$dir/profile" > "$dir/packlog" 2>&1 || test $? = 124
test -f profile/grove.sqlite
echo "PASS 配布用ディレクトリからの起動"
sed -i 's@../out/desktop.js@../app/resources/app/out/desktop.js@' test/desktop.mjs
for phase in run reopen; do
if [ "$phase" = run ];then
mkdir repo
git -C repo init -q
echo "// base" >repo/main.ts
git -C repo add main.ts
git -C repo -c user.name=Test -c user.email=test@example.org commit -qm base
fi
cp test/desktop.mjs app/resources/app/probe.mjs
sed -i 's@../app/resources/app/out/desktop.js@./out/desktop.js@' app/resources/app/probe.mjs
sed -i 's@../out/platform/logger.js@./out/platform/logger.js@' app/resources/app/probe.mjs
sed -i 's@out/main.js@probe.mjs@' app/resources/app/package.json
PATH="$dir/test/fixtures:$PATH" GROVE_TEST_DIR="$dir" ADE_WORKTREES="$dir/trees" SHELL=/bin/sh GROVE_FAKE=1 GROVE_PHASE=$phase timeout 40 ./app/grove --ozone-platform=headless --no-sandbox --disable-gpu >>"$dir/packlog" 2>&1
done
grep PASS "$dir/packlog"
