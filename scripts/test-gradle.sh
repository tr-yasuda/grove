#!/usr/bin/env bash
set -euo pipefail

test "$(uname -s)" = Linux
if [[ ${GROVE_TEST_GRADLE:-} != /* || ! -x $GROVE_TEST_GRADLE ]]; then
  echo "GROVE_TEST_GRADLE に Gradle 8.14.4 の実行ファイルの絶対パスを指定してください。" >&2
  exit 1
fi
java --describe-module jdk.compiler >/dev/null
java --describe-module jdk.jdi >/dev/null
version_home=$(mktemp -d)
trap 'rm -rf -- "$version_home"' EXIT
version=$(GRADLE_USER_HOME="$version_home" "$GROVE_TEST_GRADLE" --offline --version | awk '/^Gradle / { print $2 }')
if [[ $version != 8.14.4 ]]; then
  echo "Gradle 8.14.4 が必要です。検出した版は ${version:-不明} です。" >&2
  exit 1
fi

# Vitest と node:test は試験をスキップしても正常終了する。
require_gradle_tests() {
  "$@" | awk '
    { print }
    /^ok [0-9]+ / { passed++ }
    /^[[:space:]]*(not ok |ok [0-9]+ .* # (SKIP|TODO))/ { incomplete = 1 }
    END {
      if (!passed || incomplete) {
        print "Gradle の試験がすべて実行されたことを確認できません。" > "/dev/stderr"
        exit 1
      }
    }'
}

require_gradle_tests pnpm exec vitest run --maxWorkers=1 --reporter=tap-flat test/gradle-debug-lifecycle.test.ts
require_gradle_tests pnpm exec vitest run --maxWorkers=1 --reporter=tap-flat test/gradle-task.test.ts
require_gradle_tests node --test --test-reporter=tap test/gradle-test-debug.e2e.ts
require_gradle_tests node --test --test-reporter=tap test/gradle-task.e2e.ts
node test/gradle-dependencies-browser.ts
