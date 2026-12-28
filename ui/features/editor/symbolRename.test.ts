import { expect, test } from "vitest";
import { lookupSymbolProject } from "./symbolProject.ts";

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

test("診断が増えなくても外側の変数への参照が内側の同名変数へ移る改名を拒否する", async () => {
  const source =
    "const oldName = 1;\nfunction example() { const newName = 2; return oldName; }\n";
  const files = { "tsconfig.json": "{}", "main.ts": source };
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
  "tsconfig.json": '{"compilerOptions":{"jsx":"preserve"}}',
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
    "lib/tsconfig.json": '{"include":["*.ts"]}',
    "lib/value.ts": "export const oldName = 1;\n",
    "app/tsconfig.build.json":
      '{"include":["*.ts"],"compilerOptions":{"paths":{"@lib/*":["../lib/*"]}}}',
    "app/entry.ts":
      'import { oldName } from "@lib/value";\nconsole.log(oldName);\n',
  };
  expect(
    await rename(files, "lib/value.ts", "oldName", "newName"),
  ).toMatchObject({
    status: "renameOutsideProject",
  });
});

test("tsconfig の対象外のファイルから解決できる参照が残る改名を拒否する", async () => {
  const files = {
    "tsconfig.json": '{"include":["definition.ts"]}',
    "definition.ts": "export const oldName = 1;",
    "consumer.ts":
      'import { oldName } from "./definition"; console.log(oldName);',
  };
  expect(
    await rename(files, "definition.ts", "oldName", "newName"),
  ).toMatchObject({
    status: "renameOutsideProject",
  });
});

test("設定で選ばれた標準ライブラリの宣言と衝突する名前を拒否する", async () => {
  const files = {
    "tsconfig.json": '{"compilerOptions":{"target":"ES2022"}}',
    "main.ts": "const oldName = 1; oldName.toString();",
  };
  expect(await rename(files, "main.ts", "oldName", "window")).toMatchObject({
    status: "renameConflict",
  });
});

test("ローカル名の変更時に shorthand のキーとエクスポート名を維持する", async () => {
  const source =
    "const oldName = 1; export { oldName }; export const record = { oldName };";
  const declarations = [...source.matchAll(/oldName/g)].map(
    ({ index }) => index,
  );
  const files = { "tsconfig.json": "{}", "main.ts": source };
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
    "tsconfig.json": "{}",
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
      '{"compilerOptions":{"module":"NodeNext"},"include":["lib/a.ts"]}',
    "lib/a.ts": "export const oldName = 1;",
    "sub/entry.ts": 'import { oldName } from "#alias"; console.log(oldName);',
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
        '{"include":["*.ts"],"compilerOptions":{"paths":{"@variant":["./a"]}}}',
      "secondary/tsconfig.json": JSON.stringify({
        compilerOptions: { noResolve, paths: { "@variant": ["../b"] } },
        files: [
          ...(includeDefinition ? ["../a.ts"] : []),
          "../b.ts",
          "../consumer.ts",
        ],
      }),
      "a.ts": "export const oldName = 1;",
      "b.ts": "export const oldName = 2;",
      "consumer.ts":
        'import { oldName } from "@variant"; console.log(oldName);',
    };
    expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
      status: "renameOutsideProject",
    });
  },
);

test("別設定のファイルが同名の独立した宣言だけを持つ場合は選んだ宣言だけを改名する", async () => {
  const files = {
    "tsconfig.json": '{"include":["a.ts"]}',
    "a.ts": "export const oldName = 1;",
    "other/tsconfig.json": '{"include":["b.ts"]}',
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
    "tsconfig.build.json": '{"include":["a.ts"]}',
    "a.ts": "export const oldName = 1;",
  };
  expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
    status: "rename",
    configPath: "tsconfig.build.json",
  });
});

test("リテラル型の計算キーが指すエクスポートが失われる場合は改名を拒否する", async () => {
  const files = {
    "tsconfig.json": "{}",
    "a.ts": "export const oldName = 1;",
    "b.ts":
      'import * as a from "./a"; const key = "oldName"; console.log(a[key]);',
  };
  expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
    status: "renameConflict",
  });
  expect(
    await rename(
      {
        ...files,
        "b.ts": 'import * as a from "./a"; console.log(a["oldName"]);',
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
      "tsconfig.json": '{"compilerOptions":{"strict":false}}',
      "a.ts":
        "export const oldName = 1; export const other = 2; export const third = 3;",
      "b.ts": `import * as a from "./a"; ${key} console.log(a[key]);`,
    };
    expect(await rename(files, "a.ts", "oldName", "newName")).toMatchObject({
      status,
    });
  },
);
