import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import {
  capabilities,
  completions,
  hoverText,
  locations,
  published,
  validPosition,
} from "./responses.ts";

const cwd = "/worktree/project";
const path = "src/café.go";
const uri = pathToFileURL(join(cwd, path)).href;
const line = "a😺bc";
const lines = [line, "last"];
const point = (character: number, line = 0) => ({ line, character });
const span = (start: number, end: number) => ({
  start: point(start),
  end: point(end),
});

test("UTF-16 の文書同期とサーバーが明示した機能だけを利用する", () => {
  expect(capabilities({ capabilities: { textDocumentSync: 1 } })).toEqual({
    sync: 1,
    features: [],
    save: undefined,
  });
  expect(
    capabilities({
      capabilities: {
        positionEncoding: "utf-16",
        textDocumentSync: {
          openClose: true,
          change: 2,
          save: { includeText: true },
        },
        definitionProvider: {},
        referencesProvider: true,
        completionProvider: { triggerCharacters: ["."] },
        hoverProvider: false,
      },
    }),
  ).toEqual({
    sync: 2,
    features: ["definition", "references", "completion"],
    save: { includeText: true },
  });
  expect(
    capabilities({
      capabilities: {
        textDocumentSync: { openClose: true, change: 1, save: true },
        hoverProvider: true,
      },
    }),
  ).toEqual({ sync: 1, features: ["hover"], save: { includeText: false } });

  for (const server of [
    {},
    { textDocumentSync: 0 },
    { textDocumentSync: { openClose: false, change: 1 } },
    { textDocumentSync: { openClose: true } },
    { textDocumentSync: 1, positionEncoding: "utf-8" },
  ])
    expect(capabilities({ capabilities: server })).toBeUndefined();
});

test.each([true, {}, false, undefined])(
  "実装検索の機能通知 %j を確認する",
  (implementationProvider) => {
    expect(
      capabilities({
        capabilities: { textDocumentSync: 1, implementationProvider },
      })?.features,
    ).toEqual(implementationProvider ? ["implementation"] : []);
  },
);

test("現在の文書と版に対応する診断だけを読み、存在しない行と絵文字の途中を省く", () => {
  expect(validPosition(lines, point(5))).toBe(true);
  expect(validPosition(lines, point(6))).toBe(false);
  expect(validPosition(lines, point(2))).toBe(false);
  const version = 7;
  const diagnostics = [
    { range: span(1, 300), message: "幅".repeat(2_001) },
    {
      range: { start: point(4), end: point(2, 1) },
      severity: 2,
      message: "次の行まで",
    },
    { range: span(2, 3), message: "絵文字の途中" },
    { range: span(1, 2), message: "終点が絵文字の途中" },
    { range: span(4, 3), message: "逆方向" },
    {
      range: { start: point(0, 3), end: point(1, 3) },
      message: "存在しない行",
    },
    { range: span(1, 1), severity: 5, message: "LSP にない重要度" },
    ...Array.from({ length: 93 }, () => null),
    { range: span(1, 1), message: "101件目" },
  ];
  expect(
    published({ uri, version, diagnostics }, cwd, path, version, lines),
  ).toEqual({
    kind: "results",
    issues: [
      { range: span(1, 5), severity: 1, message: "幅".repeat(2_000) },
      {
        range: { start: point(4), end: point(2, 1) },
        severity: 2,
        message: "次の行まで",
      },
    ],
    total: 101,
  });
  for (const invalid of [
    { uri, version, diagnostics: null },
    { uri, version: 6, diagnostics },
    { uri: `${uri}x`, version, diagnostics },
  ]) {
    expect(published(invalid, cwd, path, version, lines)).toBeUndefined();
  }
  for (const versionless of [
    { uri, diagnostics },
    { uri, version: null, diagnostics },
  ]) {
    expect(published(versionless, cwd, path, version, lines)).toEqual({
      kind: "unversioned",
    });
  }
});

test("定義と参照の応答から作業ツリー内のファイル位置だけを提示する", () => {
  const range = span(0, 1);
  const match = { path, range };
  expect(
    locations(
      {
        targetUri: uri.replace("file:///", "file://localhost/"),
        targetSelectionRange: range,
      },
      cwd,
    ),
  ).toEqual({ targets: [match], excluded: false });
  expect(locations(null, cwd)).toEqual({ targets: [], excluded: false });
  expect(locations(undefined, cwd)).toEqual({ targets: [], excluded: false });
  const skipped = [
    "a plain path",
    "http://localhost/worktree/project/main.go",
    "file://elsewhere/worktree/project/main.go",
    `${uri}?path=main.go`,
    `${uri}#anchor`,
    "file://user:pass@localhost/worktree/project/main.go",
    "file:///worktree/project-other/main.go",
    "file:///worktree/project/src%2fmain.go",
  ].map((uri) => ({ uri, range }));
  expect(
    locations([{ uri, range }, ...skipped, { uri, range: span(2, 1) }], cwd),
  ).toEqual({ targets: [match], excluded: true });
});

test("補完は現在行のカーソルを含む平文の置換だけを提示する", () => {
  const replace = span(1, 80);
  const long = "字".repeat(2_001);
  expect(
    completions(
      {
        items: [
          { label: "関数" },
          { label: long, insertText: "関数2", detail: long },
          { label: "互換", textEdit: { range: span(1, 3), newText: "旧" } },
          {
            label: "置換",
            textEdit: { insert: span(1, 3), replace, newText: "新" },
          },
          {
            label: "別ファイルも編集",
            additionalTextEdits: [{ range: span(0, 1), newText: "import" }],
          },
          { label: "コマンド", command: { command: "execute" } },
          { label: "スニペット", insertTextFormat: 2, insertText: "$1" },
          { label: "入力に使えない文字", insertText: "\u0000" },
          { label: "空の候補", insertText: "" },
          { label: "" },
          { label: "大きすぎる置換", insertText: long },
          {
            label: "カーソルより左",
            textEdit: { range: span(0, 1), newText: "x" },
          },
          {
            label: "カーソルより右",
            textEdit: { range: span(4, 4), newText: "x" },
          },
          {
            label: "別行",
            textEdit: {
              range: { start: point(0, 1), end: point(1, 1) },
              newText: "x",
            },
          },
          {
            label: "行をまたぐ",
            textEdit: {
              range: { start: point(0), end: point(1, 1) },
              newText: "x",
            },
          },
          {
            label: "絵文字の途中",
            textEdit: { range: span(2, 4), newText: "x" },
          },
          { label: 7 },
        ],
      },
      lines,
      point(3),
    ),
  ).toEqual([
    { label: "関数", text: "関数" },
    { label: "字".repeat(2_000), detail: "字".repeat(2_000), text: "関数2" },
    { label: "互換", text: "旧", range: span(1, 3) },
    { label: "置換", text: "新", range: span(1, 5) },
  ]);
  expect(completions([null], lines, point(0))).toEqual([]);
  expect(completions({ items: false }, lines, point(0))).toEqual([]);
});

test("説明はマークアップを実行せず、複数の部分を区切り、表示量を制限する", () => {
  expect(
    hoverText({
      contents: { kind: "markdown", value: "[link](file:///path)" },
    }),
  ).toBe("[link](file:///path)");
  expect(
    hoverText({
      contents: ["説明", { language: "go", value: "func main() {}" }],
    }),
  ).toBe("説明\n\nfunc main() {}");
  expect(hoverText({ contents: "長".repeat(8_001) })).toBe("長".repeat(8_000));
  expect(hoverText({ contents: false })).toBeUndefined();
});

test("Vue の補完はタブ位置と既定値を展開し、変数や追加編集を含む候補を拒む", () => {
  const text = 'title="${1:Lunch}" :count="$2"';
  expect(
    completions(
      [
        {
          label: "title",
          insertTextFormat: 2,
          textEdit: { range: span(1, 3), newText: text },
        },
        { label: "variable", insertTextFormat: 2, insertText: "$CLIPBOARD" },
        {
          label: "trailing variable",
          insertTextFormat: 2,
          insertText: "$12".repeat(400) + "$CLIPBOARD",
        },
        {
          label: "nested variable",
          insertTextFormat: 2,
          insertText: "${1:$TM_FILENAME}",
        },
        {
          label: "command",
          insertTextFormat: 2,
          insertText: "$1",
          command: { command: "execute" },
        },
        {
          label: "other edit",
          insertTextFormat: 2,
          insertText: "$1",
          additionalTextEdits: [{}],
        },
      ],
      lines,
      point(3),
      { snippets: true },
    ),
  ).toEqual([{ label: "title", text, range: span(1, 3), snippet: true }]);
});

test("Tailwind の全候補から入力中の接頭辞で絞ってから上限を適用する", () => {
  const replacement = { start: point(12), end: point(16) };
  const candidate = (label: string) => ({
    label,
    textEdit: { newText: label, range: replacement },
  });
  const theme = "bg-sage";
  const catalog = [
    ...Array.from({ length: 101 }, (_, index) => candidate(`flex-${index}`)),
    { label: "bg-extra", insertText: "bg-extra" },
    candidate(theme),
    ...Array.from({ length: 100 }, (_, index) => candidate(`bg-sage-${index}`)),
  ];
  const matches = completions(
    { items: catalog },
    ['<div class="bg-s"></div>'],
    point(16),
    { tailwind: true },
  );
  expect(matches.map(({ label }) => label)).toEqual([
    theme,
    ...Array.from({ length: 99 }, (_, index) => `bg-sage-${index}`),
  ]);
  expect(matches[0].range).toEqual(replacement);
});

test("Tailwind の共有範囲は候補ごとの明示的な編集がない場合だけ使う", () => {
  const replace = { start: point(12), end: point(20) };
  const insert = { start: point(12), end: point(16) };
  const list = {
    itemDefaults: { data: { project: 0 }, editRange: { replace, insert } },
    items: [
      { label: "bg-sage", insertText: "must-not-override-label" },
      { label: "sage preview", textEditText: "bg-sage-light" },
      {
        label: "sage dark preview",
        textEditText: "must-not-override-text-edit",
        textEdit: { range: insert, newText: "bg-sage-dark" },
      },
      { label: "bg-symbol", command: { command: "other.action" } },
    ],
  };
  const lines = ['<div class="bg-stale" />'];
  expect(completions(list, lines, point(16), { tailwind: true })).toEqual([
    { label: "bg-sage", text: "bg-sage", range: replace },
    { label: "sage preview", text: "bg-sage-light", range: replace },
    { label: "sage dark preview", text: "bg-sage-dark", range: insert },
  ]);
  expect(
    completions(
      {
        ...list,
        itemDefaults: { editRange: { start: point(15, 1), end: point(17, 1) } },
      },
      lines,
      point(16),
      { tailwind: true },
    ).map(({ label }) => label),
  ).toEqual(["sage dark preview"]);
  expect(
    completions({ ...list, items: [list.items[0]] }, lines, point(16)),
  ).toEqual([{ label: "bg-sage", text: "must-not-override-label" }]);
});

test("Tailwind の既知の再補完だけを許可し、他のコマンドや引数を使わない", () => {
  const position = point(9);
  const edit = { start: point(4), end: position };
  const list = {
    itemDefaults: { editRange: edit },
    items: [
      {
        label: "hover:",
        command: { title: "", command: "editor.action.triggerSuggest" },
      },
      {
        label: "hover:fake",
        command: {
          title: "",
          command: "editor.action.triggerSuggest",
          arguments: ["file:///other/worktree"],
        },
      },
      {
        label: "hover:other",
        command: { title: "", command: "editor.action.formatDocument" },
      },
    ],
  };
  expect(
    completions(list, ["    hover"], position, { tailwind: true }),
  ).toEqual([
    { label: "hover:", text: "hover:", range: edit, suggestAgain: true },
  ]);
  expect(completions(list, ["    hover"], position)).toEqual([]);
});
