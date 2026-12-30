import { expect, test } from "vitest";
import { gradleCatalogDeclaration } from "./toml.ts";

function libraryDeclaration(content: string, alias: string, kotlin = false) {
  return gradleCatalogDeclaration(
    content,
    { section: "libraries", alias },
    kotlin,
  );
}

test("複数行文字列やコメントの中にある同名キーに移動しない", () => {
  const catalog = [
    "[metadata]",
    'description = """',
    "[libraries]",
    'http-client = "com.example:example:1.0"',
    '"""',
    "[libraries] # declarations",
    '# http-client = "com.example:example:1.0"',
    '  "http-client" = "com.example:http-client:1.0"',
  ].join("\r\n");
  expect(libraryDeclaration("\uFEFF" + catalog, "http.client")).toEqual({
    kind: "found",
    declaration: { key: "http-client", line: 8, column: 3 },
  });
});

test.each([
  [
    'http-client = "group:client:1.0"\nhttp_client = "group:client:2.0"',
    "ambiguousAlias",
  ],
  ['"http.client" = "group:client:1.0"', "unsupportedAlias"],
  ['http.client.module = "group:client"', "missingAlias"],
  ['http-client = "group:client:1.0"\nunfinished = {', "invalidCatalog"],
  [
    'http-client = "group:client:1.0"\nhttp-client = "group:client:2.0"',
    "invalidCatalog",
  ],
])("別名を確定できない宣言 %s は行を返さない", (entry, kind) => {
  expect(libraryDeclaration("[libraries]\n" + entry, "http.client")).toEqual({
    kind,
  });
});

test.each([
  ['http = { reject = ["1.0", "2.0"], strictly = "3.0" }', "found"],
  ["http = { rejectAll = true }", "found"],
  ["http = { reject = [1, 2] }", "unsupported"],
  ['http = { prefer = "1.0", other = "2.0" }', "unsupported"],
  ['http = { rejectAll = "false" }', "unsupported"],
  ['http = "  "', "unsupported"],
  ['"http.base" = "1.0"', "missing"],
])("異なる版宣言 %s の存在を判定する", (version, kind) => {
  expect(
    libraryDeclaration(
      `[versions]\n${version}\n[libraries]\n'http-client' = { group = "example", name = "client", version.ref = "http" }`,
      "http.client",
    ),
  ).toMatchObject({
    kind: "found",
    declaration: { key: "http-client" },
    version: { kind },
  });
});

test("版キーが文字列でなければライブラリの行だけ返す", () => {
  expect(
    libraryDeclaration(
      `[libraries]\nhttp-client = { module = "example:client", version.ref = 123 }\n`,
      "http.client",
    ),
  ).toMatchObject({
    kind: "found",
    declaration: { line: 2 },
    version: { kind: "unsupported" },
  });
});

test("配列のテーブルと引用符の値をまたいで宣言行を得る", () => {
  const text = [
    "[[metadata.info]]",
    'description = """sample \\" prefix',
    '"""',
    "[libraries]",
    '  "http-client" = { module = "example:client" }',
  ].join("\n");
  expect(libraryDeclaration(text, "http.client")).toEqual({
    kind: "found",
    declaration: { key: "http-client", line: 5, column: 3 },
  });
});

test("インラインテーブルにある二つ目のキーの宣言行と列を返す", () => {
  const versions = 'versions = { base = "2.0", "http_base" = "1.0" }';
  const libraries =
    'libraries = { other = { module = "example:other", version = { prefer = "2.0" } }, http-client = { module = "example:client", version.ref = "http-base" } }';
  expect(
    libraryDeclaration(versions + "\n" + libraries, "http.client"),
  ).toEqual({
    kind: "found",
    declaration: {
      key: "http-client",
      line: 2,
      column: libraries.indexOf("http-client") + 1,
    },
    version: {
      kind: "found",
      key: "http_base",
      line: 1,
      column: versions.indexOf('"http_base"') + 1,
    },
  });
});

test("ライブラリのアクセサーと版キーで大文字を照合する規則が異なる", () => {
  const text = [
    "[versions]",
    'http-Base = "1.0"',
    "[libraries]",
    'http-Client = { module = "example:client", version.ref = "http-base" }',
  ].join("\n");
  expect(libraryDeclaration(text, "http.client")).toEqual({
    kind: "found",
    declaration: { key: "http-Client", line: 4, column: 1 },
    version: { kind: "missing", key: "http-base" },
  });
  expect(
    libraryDeclaration(
      text + '\nhttp-client = "example:other:2.0"',
      "http.client",
    ),
  ).toEqual({ kind: "ambiguousAlias" });
});

test.each([
  ["hTTP", "http", "HTTP"],
  ["http-URLParser", "http.urlParser", "http.URLParser"],
])(
  "Kotlin ではライブラリ別名 %s の連続する大文字を合成プロパティ名に合わせる",
  (key, kotlin, groovy) => {
    const text = `[libraries]\n${key} = "example:client:1.0"`;
    expect(libraryDeclaration(text, kotlin, true)).toMatchObject({
      kind: "found",
      declaration: { key },
    });
    expect(libraryDeclaration(text, kotlin, false)).toEqual({
      kind: "missingAlias",
    });
    expect(libraryDeclaration(text, groovy, false)).toMatchObject({
      kind: "found",
      declaration: { key },
    });
  },
);

test.each([
  ["hTTP", "hTTP"],
  ["http-URLParser", "http.uRLParser"],
])(
  "Groovy の %s で連続大文字を含むアクセサーの先頭を変えても一致しない",
  (key, alias) => {
    expect(
      libraryDeclaration(
        `[libraries]\n${key} = "example:client:1.0"`,
        alias,
        false,
      ),
    ).toEqual({ kind: "missingAlias" });
  },
);

test("プラグインの短縮形には版キーへの移動先を付けない", () => {
  expect(
    gradleCatalogDeclaration(
      `[versions]\nhttp = "1.0"\n[plugins]\n  'http-client' = "example.http:1.0"`,
      { section: "plugins", alias: "http.client" },
    ),
  ).toEqual({
    kind: "found",
    declaration: { key: "http-client", line: 4, column: 3 },
  });
});

test.each([
  [
    "plugins",
    'plugins = { other = "example.other:1.0", "http-client" = { id = "example.http", version.ref = "base" } }',
    { kind: "found", key: "base", line: 3, column: 1 },
  ],
  [
    "bundles",
    'bundles = { other = [], "http-client" = ["client"] }',
    undefined,
  ],
] as const)(
  "%s のインライン宣言で同じ行にある最初の別名を選ばない",
  (section, entries, expectedVersion) => {
    const found = gradleCatalogDeclaration(
      entries +
        '\n[versions]\nbase = "1.0"\n[libraries]\nclient = "example:client:1.0"',
      { section, alias: "http.client" },
    );
    expect(found).toMatchObject({
      kind: "found",
      declaration: {
        key: "http-client",
        line: 1,
        column: entries.indexOf('"http-client"') + 1,
      },
    });
    expect(found.kind === "found" ? found.version : undefined).toEqual(
      expectedVersion,
    );
  },
);

test.each([
  [
    "plugins",
    '"example.http:1.0"',
    '"example.same:2.0"',
    "http_client",
    "ambiguousAlias",
  ],
  ["bundles", '["client"]', '["other"]', "http_client", "ambiguousAlias"],
  ["plugins", '"example.http"', "[]", "unrelated", "unsupportedAlias"],
  ["bundles", "[42]", "[]", "unrelated", "unsupportedAlias"],
] as const)(
  "%s の衝突や未対応の宣言を開かない (%s)",
  (section, entry, second, key, kind) => {
    expect(
      gradleCatalogDeclaration(
        `[${section}]\nhttp-client = ${entry}\n${key} = ${second}`,
        { section, alias: "http.client" },
      ),
    ).toEqual({ kind });
  },
);

test.each(["plugins", "bundles"] as const)(
  "対応する %s に別名がない場合、同名のライブラリへ移動しない",
  (section) => {
    expect(
      gradleCatalogDeclaration(
        '[libraries]\nhttp-client = "example:client:1.0"',
        { section, alias: "http.client" },
      ),
    ).toEqual({ kind: "missingAlias" });
  },
);
