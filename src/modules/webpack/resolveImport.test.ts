import {
  mkdtempSync,
  mkdirSync,
  linkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { fileTextVersion } from "../editor/location.ts";
import { resolveWebpackImport } from "./resolveImport.ts";

const checkouts: string[] = [];
const main = "app/src/main.ts";
const savedSource = "export {};\n";
const sourceVersion = fileTextVersion(savedSource);
const checkout = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "grove-webpack-test-")));
  checkouts.push(root);
  const put = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  put(main, savedSource);
  function lookup(specifier: string, origin = main) {
    const prefix = 'import demo from "';
    return resolveWebpackImport(root, origin, {
      source: `${prefix}${specifier}";`,
      offset: prefix.length,
      sourceVersion,
    });
  }
  return { root, put, lookup };
};
afterEach(() => {
  for (const root of checkouts.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const cjs = (
  alias: string,
  extensions?: string,
) => `const path = require("node:path");
module.exports = {
  resolve: {
    alias: { ${alias} },
    ${extensions ? `extensions: ${extensions},` : ""}
  },
};
`;

it("最寄りの設定を使い、指定された順にファイルの拡張子を調べる", () => {
  const { lookup, put } = checkout();
  put("webpack.config.cjs", cjs('"@": path.resolve(__dirname, "root")'));
  put(
    "app/webpack.config.cjs",
    cjs('"@": path.resolve(__dirname, "aliases")', '[".ts", "..."]'),
  );
  put("root/thing.js", "export {};");
  put("app/aliases/thing.js", "export {};");
  put("app/aliases/thing.ts", "export {};");
  expect(lookup("@/thing")).toMatchObject({
    status: "found",
    configPath: "app/webpack.config.cjs",
    path: "app/aliases/thing.ts",
    specifier: "@/thing",
  });
  expect(lookup("@similar/thing")).toEqual({ status: "unmatched" });
});

it("ESM の公式例と完全一致・ワイルドカードの別名を使う", () => {
  const { lookup, put } = checkout();
  put(
    "app/webpack.config.mjs",
    `import path from "node:path";
import { fileURLToPath } from "node:url";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default {
  resolve: {
    alias: {
      "@fixed$": path.resolve(__dirname, "lib/fixed.js"),
      "@item-*": path.resolve(__dirname, "lib/*"),
      "@disabled$": false,
    },
  },
};
`,
  );
  put("app/lib/fixed.js", "export {};");
  put("app/lib/message.js", "export {};");
  expect(lookup("@fixed")).toMatchObject({
    status: "found",
    path: "app/lib/fixed.js",
  });
  expect(lookup("@fixed/subpath")).toEqual({ status: "unmatched" });
  expect(lookup("@item-message")).toMatchObject({
    status: "found",
    path: "app/lib/message.js",
  });
  expect(lookup("@disabled")).toEqual({ status: "unresolved" });
});

it("同じ階層に複数の設定があるときや動的な子の設定では親を代用しない", () => {
  const { lookup, put } = checkout();
  put("webpack.config.cjs", cjs('"@": path.resolve(__dirname, "root")'));
  put("root/thing.js", "export {};");
  expect(lookup("@/thing")).toMatchObject({
    status: "found",
    path: "root/thing.js",
  });
  put(
    "app/webpack.config.mjs",
    "export default function () { throw Error(); }",
  );
  expect(lookup("@/thing")).toEqual({ status: "configuration" });
  put("app/webpack.config.ts", "export default {};");
  expect(lookup("@/thing")).toEqual({ status: "ambiguous" });
});

it("作業ツリー外やリンクを指す移動先は候補にしない", () => {
  const { root, lookup, put } = checkout();
  const outside = checkout();
  outside.put("outside.js", "export {};");
  put("app/webpack.config.cjs", cjs(`"@": ${JSON.stringify(outside.root)}`));
  expect(lookup("@/outside")).toEqual({ status: "scope" });
  put("app/webpack.config.cjs", cjs('"@": path.resolve(__dirname, "link")'));
  symlinkSync(outside.root, join(root, "app/link"));
  expect(lookup("@/outside")).toEqual({ status: "scope" });
  put("app/lib/local.js", "export {};");
  symlinkSync("lib", join(root, "app/inside-link"));
  put(
    "app/webpack.config.cjs",
    cjs('"@": path.resolve(__dirname, "inside-link")'),
  );
  expect(lookup("@/local")).toEqual({ status: "scope" });
});

it("別名の配列は記述順に調べ、ディレクトリーの既定の index を開く", () => {
  const { lookup, put } = checkout();
  put(
    "app/webpack.config.cjs",
    cjs(
      '"@app$": [path.resolve(__dirname, "absent"), path.resolve(__dirname, "choices"), path.resolve(__dirname, "later.js")]',
    ),
  );
  put("app/choices/index.js", "export {};");
  put("app/later.js", "export {};");
  expect(lookup("@app")).toMatchObject({
    status: "found",
    path: "app/choices/index.js",
  });
  put("app/choices/package.json", '{"main":"another.js"}');
  put("app/choices/another.js", "export {};");
  expect(lookup("@app")).toEqual({ status: "configuration" });
});

it("拡張子の置き換えが設定されている場合は解決を確定しない", () => {
  const { lookup, put } = checkout();
  put(
    "app/webpack.config.cjs",
    `const p = require("path");
module.exports = { resolve: {
  extensionAlias: { ".js": [".ts", ".js"] },
  alias: { "@title": p.resolve(__dirname, "title.js") },
} };`,
  );
  put("app/title.js", "export {};");
  put("app/title.ts", "export {};");
  expect(lookup("@title")).toEqual({ status: "configuration" });
});

it("ファイルを作る処理を含む構成は実行しない", () => {
  const { root, lookup, put } = checkout();
  put(
    "app/webpack.config.cjs",
    `const p = require("path");
require("fs").writeFileSync(${JSON.stringify(join(root, "marker"))}, "unsafe");
module.exports = { resolve: { alias: { "@title": p.resolve(__dirname, "title.js") } } };
`,
  );
  put("app/title.js", "export {};");
  expect(lookup("@title")).toEqual({ status: "configuration" });
  expect(() => statSync(join(root, "marker"))).toThrow(/ENOENT/);
});

it("実際の import、再エクスポート、動的 import のリテラルだけを使う", () => {
  const { root, put } = checkout();
  put("app/webpack.config.cjs", cjs('entry: "../entry.js"'));
  put("app/entry.js", "export {};");
  for (const source of [
    'import "entry";',
    'export { name } from "entry";',
    'const module = import("entry");',
    "const module = import(`entry`);",
  ]) {
    expect(
      resolveWebpackImport(root, main, {
        source,
        offset: source.indexOf("entry"),
        sourceVersion,
      }),
    ).toMatchObject({
      status: "found",
      path: "app/entry.js",
    });
  }
  for (const source of [
    'const unused = "entry";',
    'import "./entry";',
    'export { name } from "@entry?raw";',
    'import "node:entry";',
    "const module = import(`entry${dynamic}`);",
    'import "a" with { type: "entry" };',
    '// import "entry";',
  ]) {
    expect(
      resolveWebpackImport(root, main, {
        source,
        offset: source.indexOf("entry"),
        sourceVersion,
      }),
    ).toEqual({ status: "selection" });
  }
});

it("カーソルが対象外の場合は解決せず、大きすぎる本文は拒否する", () => {
  const { root } = checkout();
  const source = 'import "entry";';
  for (const offset of [-1, 1, 1.5, source.length]) {
    expect(
      resolveWebpackImport(root, main, { source, offset, sourceVersion }),
    ).toEqual({
      status: "selection",
    });
  }
  expect(
    resolveWebpackImport(root, "notes.txt", {
      source,
      offset: 9,
      sourceVersion,
    }),
  ).toEqual({ status: "selection" });
  expect(
    resolveWebpackImport(root, main, {
      source: "//" + "寄".repeat(400_000),
      offset: 0,
      sourceVersion,
    }),
  ).toEqual({ status: "limit" });
});

it("設定の欠落、対象ファイルの欠落、対象外の解決先を区別する", () => {
  const { put, lookup } = checkout();
  expect(lookup("entry")).toEqual({ status: "unconfigured" });
  put(
    "app/webpack.config.cjs",
    cjs('entry: "../entry", external: "external-package"'),
  );
  expect(lookup("entry")).toEqual({ status: "unresolved" });
  expect(lookup("external")).toEqual({ status: "configuration" });
  expect(lookup("entry/../other")).toEqual({ status: "scope" });
  expect(lookup("entry", "missing.js")).toEqual({ status: "unreadable" });
  expect(lookup("entry", "../main.ts")).toEqual({ status: "unreadable" });
  put("app/webpack.config.cjs", cjs('entry: "../image.png"'));
  put("app/image.png", "fake bytes");
  expect(lookup("entry")).toEqual({ status: "unreadable" });
});

it("設定・import 元のシンボリックリンクと移動先のハードリンクを拒否する", () => {
  const { root, put, lookup } = checkout();
  put("app/config.cjs", cjs('entry: "../entry.js"'));
  put("app/entry.js", "export {};");
  symlinkSync("config.cjs", join(root, "app/webpack.config.cjs"));
  expect(lookup("entry")).toEqual({ status: "scope" });
  symlinkSync("main.ts", join(root, "app/src/copy.ts"));
  expect(lookup("entry", "app/src/copy.ts")).toEqual({ status: "scope" });
  put("app/src/webpack.config.cjs", cjs('entry: "./linked.js"'));
  linkSync(join(root, "app/entry.js"), join(root, "app/src/linked.js"));
  expect(lookup("entry")).toEqual({ status: "unreadable" });
});

it.each([
  [
    "Rule.resolve",
    '{ rules: [{ resolve: { alias: { entry: "../overridden.js" } } }] }',
  ],
  [
    "入れ子の rules",
    '{ rules: [{ rules: [{ resolve: { alias: { entry: "../overridden.js" } } }] }] }',
  ],
  [
    "入れ子の oneOf",
    '{ rules: [{ oneOf: [{ resolve: { alias: { entry: "../overridden.js" } } }] }] }',
  ],
  ["動的なルール一覧", "{ rules: customRules }"],
  ["展開したルール一覧", "{ rules: [...customRules] }"],
  [
    "既定のルールの変更",
    '{ defaultRules: [{ resolve: { alias: { entry: "../overridden.js" } } }] }',
  ],
  ["動的な module 設定", "customModule"],
])("%s がある場合はトップレベルの別名だけで移動しない", (_case, rules) => {
  const { lookup, put } = checkout();
  put(
    "app/webpack.config.cjs",
    `module.exports = {
    resolve: { alias: { entry: "../default.js" } },
    module: ${rules},
  };`,
  );
  put("app/default.js", "export {};");
  put("app/overridden.js", "export {};");
  expect(lookup("entry")).toEqual({ status: "configuration" });
});

it("別名を変更しないローダーのルールがあっても移動できる", () => {
  const { lookup, put } = checkout();
  put(
    "app/webpack.config.cjs",
    `module.exports = {
    resolve: { alias: { entry: "../default.js" } },
    module: { rules: [{ test: /main/, oneOf: [false, null, { use: "ts-loader" }] }] },
  };`,
  );
  put("app/default.js", "export {};");
  expect(lookup("entry")).toMatchObject({
    status: "found",
    path: "app/default.js",
  });
});

it("独自の descriptionFiles があるときは既定の index を移動先にしない", () => {
  const { lookup, put } = checkout();
  put(
    "app/webpack.config.cjs",
    `module.exports = { resolve: {
    alias: { entry: "../library" },
    descriptionFiles: ["manifest.json"],
  } };`,
  );
  put("app/library/index.js", "export {};");
  put("app/library/manifest.json", '{"main":"override.js"}');
  put("app/library/override.js", "export {};");
  expect(lookup("entry")).toEqual({ status: "configuration" });
});

it.each(["絶対パス", "相対パス", "拡張子補完後のファイル"])(
  "%s を別名で再解決する場合は中間のファイルを開かない",
  (kind) => {
    const { root, lookup, put } = checkout();
    const initial =
      kind === "絶対パス"
        ? join(root, "app/default.js")
        : kind === "相対パス"
          ? "../default.js"
          : "../default";
    const rewritten =
      kind === "相対パス" ? initial : join(root, "app/default.js");
    put(
      "app/webpack.config.cjs",
      cjs(
        `entry: ${JSON.stringify(initial)}, ${JSON.stringify(rewritten)}: "../overridden.js"`,
      ),
    );
    put("app/default.js", "export {};");
    put("app/overridden.js", "export {};");
    expect(lookup("entry")).toEqual({ status: "configuration" });
  },
);

it("browser フィールドが対象パスを書き換えうる場合は移動しない", () => {
  const { lookup, put } = checkout();
  put("app/webpack.config.cjs", cjs('entry: "../default.js"'));
  put("app/default.js", "export {};");
  put("app/overridden.js", "export {};");
  put(
    "app/package.json",
    '{"name":"checkout","browser":{"./default.js":"./overridden.js"}}',
  );
  expect(lookup("entry")).toEqual({ status: "configuration" });
});

it("整数の別名はワイルドカードより先に、複合拡張子は指定された順に扱う", () => {
  const { lookup, put } = checkout();
  put(
    "app/webpack.config.cjs",
    cjs('"1*": "../wildcard.js", 1: "../entry"', '[".web.js", ".js"]'),
  );
  put("app/wildcard.js", "export {};");
  put("app/entry.js", "export {};");
  put("app/entry.web.js", "export {};");
  expect(lookup("1")).toMatchObject({
    status: "found",
    path: "app/entry.web.js",
  });
});

it("検索する前に表示中のファイルがディスクで変わると旧 import へ移動しない", () => {
  const { lookup, put } = checkout();
  put("app/webpack.config.cjs", cjs('entry: "../default.js"'));
  put("app/default.js", "export {};");
  expect(lookup("entry")).toMatchObject({
    status: "found",
    path: "app/default.js",
  });
  put(main, 'import "replacement";');
  expect(lookup("entry")).toEqual({ status: "changed" });
});

it("末尾にスラッシュがある別名を異なる名前の接頭辞に使わない", () => {
  const { lookup, put } = checkout();
  put("app/webpack.config.cjs", cjs('"entry/": "../library"'));
  put("app/library/item.js", "export {};");
  expect(lookup("entry/item")).toEqual({ status: "unmatched" });
});

it.each([
  [
    "resolve.fallback",
    ', fallback: {"../missing.js": "../replacement.js"}',
    "",
  ],
  ["resolve.fileSystem", ", fileSystem: customFs", ""],
  ["resolve.resolver", ", resolver: customResolver", ""],
  [
    "設定プラグイン",
    "",
    ', plugins: [new NormalModuleReplacementPlugin(/default/, "replacement")]',
  ],
])("%s を含む設定では静的な候補を確定しない", (_name, options, fields) => {
  const { lookup, put } = checkout();
  put(
    "app/webpack.config.cjs",
    `module.exports = {
    resolve: { alias: { entry: ["../missing.js", "../default.js"] } ${options} }
    ${fields}
  };`,
  );
  put("app/default.js", "export {};");
  put("app/replacement.js", "export {};");
  expect(lookup("entry")).toEqual({ status: "configuration" });
});

it("Webpack と同じく置換先の最初の * だけを展開し、残りはファイル名の一部として扱う", () => {
  const { lookup, put } = checkout();
  put("app/webpack.config.cjs", cjs('"@x-*": ["../*-*.js", "../fallback.js"]'));
  put("app/entry-*.js", "export {};");
  put("app/entry-entry.js", "export {};");
  put("app/*-*.js", "export {};");
  put("app/fallback.js", "export {};");
  expect(lookup("@x-entry")).toMatchObject({
    status: "found",
    path: "app/entry-*.js",
  });
  expect(lookup("@x-$&")).toMatchObject({
    status: "found",
    path: "app/*-*.js",
  });
  expect(lookup("@x-other")).toMatchObject({
    status: "found",
    path: "app/fallback.js",
  });
});
