import { expect, test } from "vitest";
import { gradleLibraryAt, hasGradleCatalogRename } from "./script.ts";

test.each([
  ["build.gradle.kts", "dependencies { implementation(libs.http.client) }"],
  ["build.gradle", "dependencies { implementation libs.http.client }"],
  ["build.gradle.kts", "val n = 8 / 2\nimplementation(libs.http.client)"],
  ["build.gradle", "def n = 8 / 2\nimplementation libs.http.client"],
  [
    "build.gradle.kts",
    'val str = "${"text"}"\nimplementation(libs.http.client)',
  ],
  ["build.gradle", "def n = (x\n / 2)\nimplementation libs.http.client"],
  ["build.gradle", "def n = x++ / 2\nimplementation libs.http.client"],
  ["build.gradle", "def quote = /regex/\nimplementation libs.http.client"],
])("%s のコード上のライブラリ別名を返す", (path, text) => {
  expect(
    gradleLibraryAt(text, text.lastIndexOf("libs.") + 5, path.endsWith(".kts")),
  ).toBe("http.client");
});

test.each([
  ["build.gradle.kts", "// libs.http.client"],
  ["build.gradle.kts", "/* /* inner */ libs.http.client */"],
  ["build.gradle.kts", 'val sample = """text\nlibs.http.client\n"""'],
  ["build.gradle.kts", 'val sample = "${" libs.http.client "}"'],
  ["build.gradle.kts", "val `libs.http.client` = 0"],
  ["build.gradle.kts", "implementation(project?.libs.http.client)"],
  [
    "build.gradle.kts",
    "implementation(project.\n/* comment */ libs.http.client)",
  ],
  ["build.gradle.kts", "implementation(libs.http.client2_legacy)"],
  ["build.gradle.kts", "alias(libs.plugins.http)"],
  ["build.gradle.kts", "implementation(libs.http?.client)"],
  ["build.gradle.kts", "implementation(libs.http!!.client)"],
  ["build.gradle", "implementation libs.http?.client"],
  ["build.gradle", "'libs.http.client'"],
  ["build.gradle", 'def s = "text ${ "libs.http.client" }"'],
  ["build.gradle", 'def s = """text\nlibs.http.client\n"""'],
  ["build.gradle", "#!/usr/bin/env groovy libs.http.client"],
  [
    "build.gradle",
    "def s = /foo" + "\\".repeat(2) + "/\nlibs.http.client\nbar/",
  ],
  ["build.gradle", "def sample = /regex libs.http.client/"],
  ["build.gradle", "def sample = $/ escaped $/\n libs.http.client /$"],
])("%s で参照元と判断できない位置では宣言を返さない", (path, text) => {
  expect(
    gradleLibraryAt(text, text.indexOf("libs.") + 5, path.endsWith(".kts")),
  ).toBeUndefined();
});

test.each([
  "implementation(libs.http /* 設定用コメント */ .client)",
  "implementation(libs.http\n .client)",
])("別名にあるコメントや改行をまたいで最後の要素まで読む", (text) => {
  expect(gradleLibraryAt(text, text.indexOf("http"), true)).toBe("http.client");
  expect(gradleLibraryAt(text, text.indexOf("client"), true)).toBe(
    "http.client",
  );
});

test("バッククォートを使う Kotlin の設定名も確認する", () => {
  expect(
    hasGradleCatalogRename(
      '`defaultLibrariesExtensionName`.set("other")',
      true,
    ),
  ).toBe(true);
  expect(
    hasGradleCatalogRename(
      '// defaultLibrariesExtensionName.set("other")',
      true,
    ),
  ).toBe(false);
});

test.each([
  ["build.gradle", "get"],
  ["build.gradle.kts", "asProvider"],
])("%s の %s() に渡すライブラリ別名の上から宣言を探せる", (path, name) => {
  const script = `dependencies { implementation(libs.groovy.core.${name}()) }`;
  expect(
    gradleLibraryAt(script, script.indexOf("core"), path.endsWith(".kts")),
  ).toBe("groovy.core");
  expect(
    gradleLibraryAt(script, script.indexOf(name), path.endsWith(".kts")),
  ).toBeUndefined();
});

test.each([
  "/* 未完了 libs.http.client",
  'val example = "未完了\nlibs.http.client',
  'val example = """未完了 libs.http.client',
  'val example = "${ run { println("text"); libs.http.client',
])("閉じていない構文の中から別名を拾わない", (script) => {
  expect(
    gradleLibraryAt(script, script.indexOf("libs."), true),
  ).toBeUndefined();
});
