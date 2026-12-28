import { expect, test } from "vitest";
import { lookupSymbolProject } from "./symbolProject.ts";

const es5Config = '{"compilerOptions":{"lib":["es5"]}}';
const nonStrictEs5Config = '{"compilerOptions":{"lib":["es5"],"strict":false}}';

function rename(
  files: Record<string, string>,
  path: string,
  marker: string,
  name: string,
  occurrence = 0,
) {
  const text = files[path];
  const matches = [...text.matchAll(new RegExp(`\\b${marker}\\b`, "g"))];
  return lookupSymbolProject(
    {
      lookup: "rename",
      path,
      text,
      offset: matches[occurrence].index,
      name,
      sourceVersion: path,
      configPaths: Object.keys(files).filter((path) =>
        /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/.test(path),
      ),
      files: Object.keys(files),
      conflictingPaths: new Set(),
    },
    async ({ path }) =>
      Object.hasOwn(files, path)
        ? { status: "file", content: files[path], version: path }
        : { status: "missing" },
  );
}

test.each([
  { marker: "1", name: "newName", status: "renameUnavailable" },
  { marker: "oldName", name: "oldName", status: "renameInvalidName" },
  { marker: "oldName", name: "new-name", status: "renameInvalidName" },
])(
  "カーソル位置 $marker と新しい名前 $name を検査する",
  async ({ marker, name, status }) => {
    const files = {
      "tsconfig.json": es5Config,
      "a.ts": "export const oldName = 1;",
    };
    expect(await rename(files, "a.ts", marker, name)).toMatchObject({ status });
  },
);

test("変更箇所がプレビューの上限を超える場合は部分的な変更候補を返さない", async () => {
  const files = {
    "tsconfig.json": es5Config,
    "a.ts":
      "const oldName = 1; export const values = [" +
      "oldName,".repeat(4096) +
      "];",
  };
  const result = await rename(files, "a.ts", "oldName", "newName");
  expect(result).toMatchObject({ status: "tooLarge", path: "tsconfig.json" });
  expect(result).not.toHaveProperty("files");
});

test("モジュール内で arguments を変数名にできないため改名を拒否する", async () => {
  const files = {
    "tsconfig.json": es5Config,
    "a.ts": "export function read() { const oldName = 1; return oldName; }",
  };
  expect(await rename(files, "a.ts", "oldName", "arguments")).toMatchObject({
    status: "renameConflict",
  });
});

test("改名で後続の既存診断の位置だけがずれる場合は変更候補を返す", async () => {
  const source =
    'export const oldName = 1; const wrongType: number = "text"; export const value = oldName;';
  const files = { "tsconfig.json": es5Config, "a.ts": source };
  expect(await rename(files, "a.ts", "oldName", "updatedName")).toMatchObject({
    status: "rename",
    files: [
      {
        path: "a.ts",
        edits: [
          {
            start: source.indexOf("oldName"),
            before: "oldName",
            after: "updatedName",
          },
          {
            start: source.lastIndexOf("oldName"),
            before: "oldName",
            after: "updatedName",
          },
        ],
      },
    ],
  });
});

test("診断が増えなくても外側の変数への参照が内側の同名変数へ移る改名を拒否する", async () => {
  const source =
    "const oldName = 1;\nfunction example() { const newName = 2; return oldName; }\n";
  const files = { "tsconfig.json": es5Config, "main.ts": source };
  expect(await rename(files, "main.ts", "oldName", "newName")).toMatchObject({
    status: "renameConflict",
  });
  expect(await rename(files, "main.ts", "oldName", "renamed")).toMatchObject({
    status: "rename",
    files: [
      {
        path: "main.ts",
        edits: [
          { start: 6, before: "oldName", after: "renamed" },
          {
            start: source.lastIndexOf("oldName"),
            before: "oldName",
            after: "renamed",
          },
        ],
      },
    ],
  });
});

const component =
  "export function Card({ label }: { label?: string }) { return <span>{label}</span>; }\n";
const app =
  'import { Card } from "./Card";\nconst label = "Grove";\nconst props = { label };\nexport const page = <Card {...props}></Card>;\nfunction other(Card: number) { return Card; }\n';
const react = {
  "tsconfig.json": '{"compilerOptions":{"lib":["es5"],"jsx":"preserve"}}',
  "Card.tsx": component,
  "app.tsx": app,
};

test("別ファイルの named import と JSX の開始・終了タグだけにコンポーネント名の変更を反映する", async () => {
  const result = await rename(react, "Card.tsx", "Card", "Panel");
  expect(result).toMatchObject({
    status: "rename",
    files: [
      {
        path: "Card.tsx",
        edits: [
          { before: "Card", after: "Panel", start: component.indexOf("Card") },
        ],
      },
      {
        path: "app.tsx",
        edits: [
          { before: "Card", after: "Panel", start: app.indexOf("Card") },
          { before: "Card", after: "Panel", start: app.indexOf("<Card") + 1 },
          { before: "Card", after: "Panel", start: app.indexOf("</Card") + 2 },
        ],
      },
    ],
  });
});

test("小文字化で JSX の組み込みタグに変わる改名を拒否する", async () => {
  expect(await rename(react, "Card.tsx", "Card", "card")).toMatchObject({
    status: "renameConflict",
  });
});

test("診断が増えない場合も JSX スプレッド越しには追跡できないプロパティの改名を拒否する", async () => {
  expect(await rename(react, "Card.tsx", "label", "caption", 1)).toMatchObject({
    status: "renameProperty",
  });
});

test("別の tsconfig で解決される参照がプレビューに入らない場合に改名を拒否する", async () => {
  const files = {
    "lib/tsconfig.json":
      '{"include":["*.ts"],"compilerOptions":{"lib":["es5"]}}',
    "lib/value.ts": "export const oldName = 1;\n",
    "app/tsconfig.build.json":
      '{"include":["*.ts"],"compilerOptions":{"lib":["es5"],"paths":{"@lib/*":["../lib/*"]}}}',
    "app/entry.ts": 'import { oldName } from "@lib/value";\nvoid oldName;\n',
  };
  expect(
    await rename(files, "lib/value.ts", "oldName", "newName"),
  ).toMatchObject({
    status: "renameOutsideProject",
  });
});

test("tsconfig の対象外のファイルから解決できる参照が残る改名を拒否する", async () => {
  const files = {
    "tsconfig.json":
      '{"include":["definition.ts"],"compilerOptions":{"lib":["es5"]}}',
    "definition.ts": "export const oldName = 1;",
    "consumer.ts": 'import { oldName } from "./definition"; void oldName;',
  };
  expect(
    await rename(files, "definition.ts", "oldName", "newName"),
  ).toMatchObject({
    status: "renameOutsideProject",
  });
});

test("設定で選ばれた標準ライブラリの宣言と衝突する名前を拒否する", async () => {
  const files = {
    "tsconfig.json": es5Config,
    "main.ts": "const oldName = 1; oldName.toString();",
  };
  expect(await rename(files, "main.ts", "oldName", "Math")).toMatchObject({
    status: "renameConflict",
  });
});

test("ローカル名の変更時に shorthand のキーとエクスポート名を維持する", async () => {
  const source =
    "const oldName = 1; export { oldName }; export const record = { oldName };";
  const declarations = [...source.matchAll(/oldName/g)].map(
    ({ index }) => index,
  );
  const files = { "tsconfig.json": es5Config, "main.ts": source };
  expect(await rename(files, "main.ts", "oldName", "newName")).toMatchObject({
    status: "rename",
    files: [
      {
        path: "main.ts",
        edits: [
          { start: declarations[0], before: "oldName", after: "newName" },
          {
            start: declarations[1],
            before: "oldName",
            after: "newName as oldName",
          },
          {
            start: declarations[2],
            before: "oldName",
            after: "oldName: newName",
          },
        ],
      },
    ],
  });
});

test("既存の同名参照が改名した内側の変数に捕捉される場合は改名を拒否する", async () => {
  const files = {
    "tsconfig.json": es5Config,
    "main.ts":
      "const newName = 1; function usage() { const oldName = 2; return newName + oldName; }",
  };
  expect(await rename(files, "main.ts", "oldName", "newName")).toMatchObject({
    status: "renameConflict",
  });
});

test("設定対象外の import を調べたときに見つけた package.json も版の照合に含める", async () => {
  const files = {
    "tsconfig.json":
      '{"compilerOptions":{"lib":["es5"],"module":"NodeNext"},"include":["lib/a.ts"]}',
    "lib/a.ts": "export const oldName = 1;",
    "sub/entry.ts": 'import { oldName } from "#alias"; void oldName;',
    "sub/unrelated.ts": "export const oldName = 2;",
    "sub/indirect.ts": 'export * from "../lib/a.js";',
    "sub/package.json": '{"imports":{"#alias":"./unrelated.ts"}}',
  };
  const result = await rename(files, "lib/a.ts", "oldName", "newName");
  expect(result).toMatchObject({ status: "rename" });
  if (result.status !== "rename") return;
  expect(result.versions).toContainEqual({
    path: "sub/package.json",
    version: "sub/package.json",
  });
  expect(
    await rename(
      {
        ...files,
        "sub/package.json": '{"imports":{"#alias":"./indirect.ts"}}',
      },
      "lib/a.ts",
      "oldName",
      "newName",
    ),
  ).toMatchObject({
    status: "renameOutsideProject",
  });
});

test.each([
  [true, false],
  [false, false],
  [false, true],
])(
  "別設定で同じ import が別の宣言を指す場合、元の宣言の所属が %s で noResolve が %s でも変更を拒否する",
  async (includeDefinition, noResolve) => {
    const files = {
      "tsconfig.json":
        '{"include":["*.ts"],"compilerOptions":{"lib":["es5"],"paths":{"@variant":["./a"]}}}',
      "secondary/tsconfig.json": JSON.stringify({
        compilerOptions: {
          lib: ["es5"],
          noResolve,
          paths: { "@variant": ["../b"] },
        },
        files: [
          ...(includeDefinition ? ["../a.ts"] : []),
          "../b.ts",
          "../consumer.ts",
        ],
      }),
      "a.ts": "export const oldName = 1;",
      "b.ts": "export const oldName = 2;",
      "consumer.ts": 'import { oldName } from "@variant"; void oldName;',
    };
    expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
      status: "renameOutsideProject",
    });
  },
);

test("別設定のファイルが同名の独立した宣言だけを持つ場合は選んだ宣言だけを改名する", async () => {
  const files = {
    "tsconfig.json": '{"include":["a.ts"],"compilerOptions":{"lib":["es5"]}}',
    "a.ts": "export const oldName = 1;",
    "other/tsconfig.json":
      '{"include":["b.ts"],"compilerOptions":{"lib":["es5"]}}',
    "other/b.ts": "export const oldName = 2;",
  };
  expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
    status: "rename",
    files: [
      {
        path: "a.ts",
        edits: [{ start: 13, before: "oldName", after: "newName" }],
      },
    ],
  });
});

test("規定名の設定がなくても対象を含む tsconfig.build.json で解析する", async () => {
  const files = {
    "tsconfig.build.json":
      '{"include":["a.ts"],"compilerOptions":{"lib":["es5"]}}',
    "a.ts": "export const oldName = 1;",
  };
  expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
    status: "rename",
    configPath: "tsconfig.build.json",
  });
});

test("リテラル型の計算キーが指すエクスポートが失われる場合は改名を拒否する", async () => {
  const files = {
    "tsconfig.json": es5Config,
    "a.ts": "export const oldName = 1;",
    "b.ts": 'import * as a from "./a"; const key = "oldName"; void a[key];',
  };
  expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
    status: "renameConflict",
  });
  expect(
    await rename(
      {
        ...files,
        "b.ts": 'import * as a from "./a"; void a["oldName"];',
      },
      "a.ts",
      "oldName",
      "newName",
    ),
  ).toMatchObject({
    status: "rename",
  });
});

test.each([
  {
    key: 'const key: string = "oldName";',
    status: "renameConflict",
  },
  {
    key: 'declare const key: "oldName" | "other";',
    status: "renameConflict",
  },
  {
    key: 'declare const key: "other" | "third";',
    status: "rename",
  },
])(
  "strict を無効にした設定で $key を使う参照を照合する",
  async ({ key, status }) => {
    const files = {
      "tsconfig.json": nonStrictEs5Config,
      "a.ts":
        "export const oldName = 1; export const other = 2; export const third = 3;",
      "b.ts": `import * as a from "./a"; ${key} void a[key];`,
    };
    expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
      status,
    });
  },
);

test.each([
  {
    use: "function read<K extends string>(key: K) { return a[key]; } export const value = read('oldName');",
  },
  {
    use: "declare const key: string & { readonly brand: unique symbol }; export const value = a[key];",
  },
  {
    use: "const key: string = 'oldName'; const { [key]: value } = a; export { value };",
  },
  {
    use: "const key: string = 'oldName'; let value: number; ({ [key]: value } = a); export { value };",
  },
  { use: "const key: string = 'oldName'; export const present = key in a;" },
  { use: "export const present = 'oldName' in a;" },
  { use: "export const present = 'newName' in a;" },
  { use: 'const { "oldName": value, ...rest } = a; export { value, rest };' },
  {
    use: "const key: string = 'oldName'; const copy = { ...a }; export const value = copy[key];",
  },
  {
    use: "const copy: Record<string, number> = { ...a }; export const value = copy.oldName;",
  },
  {
    use: "const copy: Record<string, number> = a; export const value = copy.oldName;",
  },
  {
    use: "const copy: { a: Record<string, number> } = { a }; export const value = copy.a.oldName;",
  },
])(
  "strict を無効にしても $use の参照先を変える改名を拒否する",
  async ({ use }) => {
    const files = {
      "tsconfig.json": nonStrictEs5Config,
      "a.ts": "export const oldName = 1;",
      "b.ts": `import * as a from "./a"; ${use}`,
    };
    expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
      status: "renameConflict",
    });
  },
);

test.each([
  {
    use: "function read<K extends 'other'>(key: K) { return a[key]; } export const value = read('other');",
  },
  { use: "const key = 'other'; const { [key]: value } = a; export { value };" },
  {
    use: "const key = 'other'; let value: number; ({ [key]: value } = a); export { value };",
  },
  { use: "const key = 'other'; export const present = key in a;" },
  { use: "export const present = 'other' in a;" },
  {
    use: "let alias: typeof a; alias = a; export const value = alias.oldName;",
  },
  { use: "export const value = (a satisfies typeof a).oldName;" },
  { use: "export const value = (a as typeof a).oldName;" },
  { use: "while (a) { void a.oldName; break; }" },
])(
  "名前を変えないプロパティや同じ参照先が残る $use を許可する",
  async ({ use }) => {
    const files = {
      "tsconfig.json": nonStrictEs5Config,
      "a.ts": "export const oldName = 1; export const other = 2;",
      "b.ts": `import * as a from "./a"; ${use}`,
    };
    expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
      status: "rename",
    });
  },
);

test("名前空間の型を保つ別名から参照したプロパティも改名する", async () => {
  const source =
    'import * as a from "./a"; const alias = (a); export const value = alias.oldName;';
  const files = {
    "tsconfig.json": nonStrictEs5Config,
    "a.ts": "export const oldName = 1;",
    "b.ts": source,
  };
  const result = await rename(files, "a.ts", "oldName", "newName");
  expect(result).toMatchObject({ status: "rename" });
  if (result.status !== "rename") return;
  expect(result.files).toContainEqual({
    path: "b.ts",
    edits: [
      { start: source.indexOf("oldName"), before: "oldName", after: "newName" },
    ],
  });
});

test("動的 import の名前空間を交差型で受けてコピーすると消える参照を検出する", async () => {
  const files = {
    "tsconfig.json":
      '{"compilerOptions":{"lib":["es5","es2015.promise"],"strict":false,"module":"CommonJS"}}',
    "a.ts": "export const oldName = 1;",
    "b.ts": `import * as a from "./a";
export const value = import("./a").then((obj: typeof a & { other?: number }) => {
  const copy: Record<string, number> = { ...obj };
  return copy.oldName;
});`,
  };
  expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
    status: "renameConflict",
  });
});

test.each([
  "void a;",
  "export const kind = typeof a;",
  "export const same = a === a;",
  "export const different = a !== a;",
  "if (a) { void 0; }",
])("名前空間のキーを使わない %s があっても改名する", async (use) => {
  const files = {
    "tsconfig.json": nonStrictEs5Config,
    "a.ts": "export const oldName = 1;",
    "b.ts": `import * as a from "./a"; ${use}`,
  };
  expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
    status: "rename",
    files: [
      {
        path: "a.ts",
        edits: [{ start: 13, before: "oldName", after: "newName" }],
      },
    ],
  });
});

test("ネストした名前空間をたどる参照を宣言と一緒に改名する", async () => {
  const source =
    "namespace Outer { export namespace Inner { export const oldName = 1; } } export const value = Outer.Inner.oldName;";
  const files = { "tsconfig.json": nonStrictEs5Config, "a.ts": source };
  expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
    status: "rename",
    files: [
      {
        path: "a.ts",
        edits: [
          {
            start: source.indexOf("oldName"),
            before: "oldName",
            after: "newName",
          },
          {
            start: source.lastIndexOf("oldName"),
            before: "oldName",
            after: "newName",
          },
        ],
      },
    ],
  });
});

test.each<{ source: string; otherFiles: Record<string, string> }>([
  {
    source:
      'import * as barrel from "./barrel"; export const value = barrel.nested.oldName;',
    otherFiles: { "barrel.ts": 'export * as nested from "./a";' },
  },
  {
    source: 'import * as a from "./a"; export const value = a!.oldName;',
    otherFiles: {},
  },
])(
  "名前空間のプロパティへの直接参照を改名する $source",
  async ({ source, otherFiles }) => {
    const files = {
      "tsconfig.json": nonStrictEs5Config,
      "a.ts": "export const oldName = 1;",
      "b.ts": source,
      ...otherFiles,
    };
    expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
      status: "rename",
      files: [
        {
          path: "a.ts",
          edits: [{ start: 13, before: "oldName", after: "newName" }],
        },
        {
          path: "b.ts",
          edits: [
            {
              start: source.indexOf("oldName"),
              before: "oldName",
              after: "newName",
            },
          ],
        },
      ],
    });
  },
);

test.each([
  "const { oldName: value, ...rest } = a;",
  "let value: number; let rest: Record<string, number>; ({ oldName: value, ...rest } = a);",
])(
  "明示して取り出したキーを残りのプロパティに含めず改名する %s",
  async (pattern) => {
    const source = `import * as a from "./a"; ${pattern} export { value, rest };`;
    const files = {
      "tsconfig.json": nonStrictEs5Config,
      "a.ts": "export const oldName = 1; export const other = 2;",
      "b.ts": source,
    };
    expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
      status: "rename",
      files: [
        {
          path: "a.ts",
          edits: [{ start: 13, before: "oldName", after: "newName" }],
        },
        {
          path: "b.ts",
          edits: [
            {
              start: source.indexOf("oldName"),
              before: "oldName",
              after: "newName",
            },
          ],
        },
      ],
    });
  },
);

test.each([
  "const { other: value, ...rest } = a;",
  "let value: number; let rest: Record<string, number>; ({ other: value, ...rest } = a);",
])(
  "改名対象のキーが分割後の残りに含まれる %s では改名を止める",
  async (pattern) => {
    const files = {
      "tsconfig.json": nonStrictEs5Config,
      "a.ts": "export const oldName = 1; export const other = 2;",
      "b.ts": `import * as a from "./a"; ${pattern} const copy: Record<string, number> = rest; export const result = copy.oldName + value;`,
    };
    expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
      status: "renameConflict",
    });
  },
);

test.each([
  {
    use: 'export const value = import("./a").then((copy: Record<string, number>) => copy.oldName);',
    status: "renameConflict",
  },
  {
    use: 'declare function receive(value: Promise<Record<string, number>>): void; receive(import("./a"));',
    status: "renameConflict",
  },
  {
    use: 'export const value = import("./a").then((namespace) => namespace.oldName);',
    status: "rename",
  },
  {
    use: 'export async function read() { return (await import("./a")).oldName; }',
    status: "rename",
  },
  {
    use: 'const result = import("./a"); export async function read() { return (await result).oldName; }',
    status: "rename",
  },
  {
    use: 'export const value = import("./a").then((namespace: typeof import("./a") | { other: number }) => "oldName" in namespace);',
    status: "renameConflict",
  },
  {
    use: 'export const value = import("./a").then(<T extends typeof import("./a")>(namespace: T) => namespace.oldName);',
    status: "rename",
  },
  {
    use: 'export async function read() { return (await import("./a")["then"]()).oldName; }',
    status: "rename",
  },
  {
    use: 'export async function read() { return (await import("./a").catch(() => { throw Error("import"); })).oldName; }',
    status: "rename",
  },
  {
    use: 'const method: string = "then"; export const value = import("./a")[method]((copy: Record<string, number>) => copy.oldName);',
    status: "renameConflict",
  },
  {
    use: 'function read(copy: Record<string, number>) { return copy.oldName; } export const value = import("./a").then(read);',
    status: "renameConflict",
  },
  {
    use: 'const result = import("./a"); const then = result.then.bind(result); export const value = then((copy: Record<string, number>) => copy.oldName);',
    status: "renameConflict",
  },
])("Promiseの名前空間型を$use で照合する", async ({ use, status }) => {
  const files = {
    "tsconfig.json":
      '{"compilerOptions":{"lib":["es5","es2015.promise"],"strict":false,"module":"CommonJS"}}',
    "a.ts": "export const oldName = 1;",
    "b.ts": use,
  };
  const result = await rename(files, "a.ts", "oldName", "newName");
  const expected =
    status === "rename"
      ? {
          status,
          files: [
            {
              path: "a.ts",
              edits: [{ start: 13, before: "oldName", after: "newName" }],
            },
            {
              path: "b.ts",
              edits: [
                {
                  start: use.indexOf("oldName"),
                  before: "oldName",
                  after: "newName",
                },
              ],
            },
          ],
        }
      : { status };
  expect(result).toMatchObject(expected);
});
