import { expect, test } from "vitest";
import { gradleCatalogAt, hasGradleCatalogRename } from "./script.ts";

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
    gradleCatalogAt(text, text.lastIndexOf("libs.") + 5, path.endsWith(".kts")),
  ).toEqual({ section: "libraries", alias: "http.client" });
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
    gradleCatalogAt(text, text.indexOf("libs.") + 5, path.endsWith(".kts")),
  ).toBeUndefined();
});

test.each([
  "implementation(libs.http /* 設定用コメント */ .client)",
  "implementation(libs.http\n .client)",
])("別名にあるコメントや改行をまたいで最後の要素まで読む", (text) => {
  expect(gradleCatalogAt(text, text.indexOf("http"), true)).toEqual({
    section: "libraries",
    alias: "http.client",
  });
  expect(gradleCatalogAt(text, text.indexOf("client"), true)).toEqual({
    section: "libraries",
    alias: "http.client",
  });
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
    gradleCatalogAt(script, script.indexOf("core"), path.endsWith(".kts")),
  ).toEqual({ section: "libraries", alias: "groovy.core" });
  expect(
    gradleCatalogAt(script, script.indexOf(name), path.endsWith(".kts")),
  ).toBeUndefined();
});

test.each([
  "/* 未完了 libs.http.client",
  'val example = "未完了\nlibs.http.client',
  'val example = """未完了 libs.http.client',
  'val example = "${ run { println("text"); libs.http.client',
])("閉じていない構文の中から別名を拾わない", (script) => {
  expect(
    gradleCatalogAt(script, script.indexOf("libs."), true),
  ).toBeUndefined();
});

test.each([
  [true, "plugins { alias(libs.plugins.http.client) apply false }", "plugins"],
  [false, "plugins { alias(libs.plugins.http.client) }", "plugins"],
  [false, "plugins { alias libs.plugins.http.client apply false }", "plugins"],
  [true, "val dependencies = libs.bundles.http.client", "bundles"],
  [false, "def dependencies = libs.bundles.http.client", "bundles"],
])(
  "プラグインやバンドルの別名を使用箇所から取得する (%s, %s)",
  (kotlin, source, section) => {
    expect(gradleCatalogAt(source, source.indexOf("libs."), kotlin)).toEqual({
      section,
      alias: "http.client",
    });
  },
);

test.each([
  [true, "val libs = fake\nimplementation(libs.bundles.http.client)"],
  [
    true,
    "val (libs, other) = inputs\nimplementation(libs.bundles.http.client)",
  ],
  [
    false,
    "def (libs, other) = inputs\nimplementation libs.bundles.http.client",
  ],
  [
    true,
    "fun use(libs: LocalCatalog): Unit { implementation(libs.bundles.http.client) }",
  ],
  [false, "def use(Map libs) { implementation libs.bundles.http.client }"],
  [false, "Object use(Map libs) { return libs.bundles.http.client }"],
  [
    true,
    "fun use(libs: LocalCatalog) = implementation(libs.bundles.http.client)",
  ],
  [
    true,
    "fun use(libs: LocalCatalog) =\n  implementation(\n    libs.bundles.http.client\n  )",
  ],
  [
    true,
    "catalogs.forEach { (libs, value) -> implementation(libs.bundles.http.client) }",
  ],
  [true, "val `libs` = fake\nimplementation(libs.bundles.http.client)"],
  [false, "def libs = fake; alias(libs.plugins.http.client)"],
  [false, "Map libs = fake\nimplementation libs.bundles.http.client"],
  [false, "libs = fake\nimplementation libs.bundles.http.client"],
  [
    true,
    "catalogs.forEach { libs -> implementation(libs.bundles.http.client) }",
  ],
  [
    false,
    "catalogs.each { Map libs -> implementation libs.bundles.http.client }",
  ],
  [
    true,
    "catalogs.forEach { libs: LocalCatalog -> implementation(libs.bundles.http.client) }",
  ],
  [
    false,
    "catalogs.eachWithIndex { libs, index -> implementation libs.bundles.http.client }",
  ],
])(
  "同名のローカル変数からカタログの別名を取得しない (%s, %s)",
  (kotlin, source) => {
    expect(
      gradleCatalogAt(source, source.lastIndexOf("libs."), kotlin),
    ).toBeUndefined();
  },
);

test("閉じたブロックのローカル変数は後続の参照を隠さない", () => {
  const source =
    "fun use(libs: LocalCatalog) { val configured = libs }; implementation(libs.bundles.http.client)";
  expect(gradleCatalogAt(source, source.lastIndexOf("libs."), true)).toEqual({
    section: "bundles",
    alias: "http.client",
  });
});

test.each([
  [true, "// alias(libs.plugins.http.client)"],
  [false, "def example = $/libs.bundles.http.client/$"],
  [false, "plugins { alias(project?.libs.plugins.http.client) }"],
  [false, "plugins { alias(project.@libs.plugins.http.client) }"],
  [false, "plugins { alias(project*.libs.plugins.http.client) }"],
  [true, "implementation(other.\n/* comment */ libs.bundles.http.client)"],
  [true, "println(libs.plugins)"],
  [true, "println(libs.bundles)"],
  [true, "println(libs.versions.http.client)"],
])(
  "カタログを指さないプラグインやバンドルの記述は移動先を返さない (%s, %s)",
  (kotlin, source) => {
    const cursor = source.lastIndexOf("libs") + 2;
    expect(gradleCatalogAt(source, cursor, kotlin)).toBeUndefined();
  },
);

test("呼び出し引数の別名やラムダ式より後のカタログ参照も取得する", () => {
  const source =
    "configure { use(libs, value -> value); apply(libs.plugins.http.client) }";
  expect(gradleCatalogAt(source, source.lastIndexOf("libs."), false)).toEqual({
    section: "plugins",
    alias: "http.client",
  });
});

test.each([
  [
    true,
    "when (candidate) { libs -> implementation(libs.http.client); else -> Unit }",
  ],
  [false, "configure { use libs, another; implementation libs.http.client }"],
  [
    true,
    "fun use(libs: LocalCatalog) = configure { use(libs) }\nimplementation(libs.http.client)",
  ],
  [false, "def libs() { 42 }\nimplementation libs.http.client"],
])(
  "分岐条件や呼び出し引数の libs は後続の参照を隠さない (%s, %s)",
  (kotlin, source) => {
    expect(
      gradleCatalogAt(source, source.lastIndexOf("libs."), kotlin),
    ).toEqual({
      section: "libraries",
      alias: "http.client",
    });
  },
);

test.each([
  [
    "plugins { alias(libs.plugins.`kotlin`.jvm) }",
    "kotlin",
    "plugins",
    "kotlin.jvm",
  ],
  ["implementation(libs.bundles.`when`)", "when", "bundles", "when"],
  ["implementation(`libs`.bundles.testing)", "testing", "bundles", "testing"],
])(
  "Kotlin のバッククォート付き識別子からも別名を取得する (%s)",
  (source, at, section, alias) => {
    expect(gradleCatalogAt(source, source.indexOf(at), true)).toEqual({
      section,
      alias,
    });
  },
);

test.each([
  [true, "val libs = libs.http.client"],
  [true, "val libs: Catalog =\n  libs.http.client"],
  [true, "val (libs, extra) = libs.http.client"],
  [false, "def libs = libs.http.client"],
])(
  "ローカル変数が有効になるのは初期化式の後 (%s, %s)",
  (kotlin, declaration) => {
    const source = declaration + "\nimplementation(libs.http.client)";
    expect(gradleCatalogAt(source, source.indexOf("libs."), kotlin)).toEqual({
      section: "libraries",
      alias: "http.client",
    });
    expect(
      gradleCatalogAt(source, source.lastIndexOf("libs."), kotlin),
    ).toBeUndefined();
  },
);

test.each([
  ["plugins { alias libs.Plugins.http.client apply false }", "plugins"],
  ["dependencies { implementation libs.Bundles.http.client }", "bundles"],
])(
  "Groovy の getter に対応する大文字始まりの名前空間からも別名を取得する (%s)",
  (source, section) => {
    expect(gradleCatalogAt(source, source.indexOf("libs."), false)).toEqual({
      section,
      alias: "http.client",
    });
  },
);
