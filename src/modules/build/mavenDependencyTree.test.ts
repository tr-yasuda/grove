import { expect, it } from "vitest";
import {
  mavenDependencyTreeSchema,
  parseMavenDependencyTree,
} from "./mavenDependencyTree.ts";

it("専用の出力ファイルから直下の依存先を読み取る", () => {
  expect(
    parseMavenDependencyTree(
      "dev.example:store:jar:1\n\\- dev.example:printer:jar:1:compile\n",
    ),
  ).toEqual({
    root: "dev.example:store:jar:1",
    nodes: [
      {
        depth: 1,
        groupId: "dev.example",
        artifactId: "printer",
        type: "jar",
        version: "1",
        scope: "compile",
      },
    ],
  });
});

it("実際の Maven のツリーから採用版と競合で除外された版を別々に読む", () => {
  const text = [
    "dev.example:store:jar:1",
    "+- dev.example:printer:jar:1:compile",
    "|  \\- dev.example:book:jar:1:compile (scope not updated to compile)",
    "\\- dev.example:binder:jar:1:test",
    "   \\- (dev.example:book:jar:2:test - omitted for conflict with 1)",
    "",
  ].join("\n");

  expect(parseMavenDependencyTree(text)?.nodes).toEqual([
    {
      depth: 1,
      groupId: "dev.example",
      artifactId: "printer",
      type: "jar",
      version: "1",
      scope: "compile",
    },
    {
      depth: 2,
      groupId: "dev.example",
      artifactId: "book",
      type: "jar",
      version: "1",
      scope: "compile",
      note: "scope not updated to compile",
    },
    {
      depth: 1,
      groupId: "dev.example",
      artifactId: "binder",
      type: "jar",
      version: "1",
      scope: "test",
    },
    {
      depth: 2,
      groupId: "dev.example",
      artifactId: "book",
      type: "jar",
      version: "2",
      scope: "test",
      omitted: "conflict",
      winner: "1",
    },
  ]);
});

it("管理前の版とスコープ、classifier、optional、各除外理由を区別する", () => {
  const text = [
    "example:project:pom:1",
    "+- example:library:test-jar:tests:2:test (version managed from [1, 2); scope managed from compile; scope updated from runtime)",
    "+- example:extra:jar:1:runtime (optional)",
    "+- (example:library:test-jar:tests:2:test - version managed from 1; omitted for duplicate)",
    "\\- (example:project:pom:1:test - omitted for cycle)",
    "",
  ].join("\r\n");
  expect(parseMavenDependencyTree(text)?.nodes).toMatchObject([
    {
      depth: 1,
      artifactId: "library",
      type: "test-jar",
      classifier: "tests",
      version: "2",
      scope: "test",
      note: "version managed from [1, 2); scope managed from compile; scope updated from runtime",
    },
    { depth: 1, artifactId: "extra", note: "optional" },
    {
      depth: 1,
      artifactId: "library",
      omitted: "duplicate",
      note: "version managed from 1",
    },
    { depth: 1, artifactId: "project", omitted: "cycle" },
  ]);
});

it("ルートだけの出力を依存先が0件の木として扱う", () => {
  expect(parseMavenDependencyTree("example:project:pom:1\n")).toEqual({
    root: "example:project:pom:1",
    nodes: [],
  });
});

const root = "example:project:jar:1";
const dependency = "example:library:jar:1:compile";

it.each([
  ["空のファイル", ""],
  ["ログ", `[INFO] ${root}\n`],
  ["複数のルート", `${root}\n${root}\n`],
  ["途中の空行", `${root}\n\n\\- ${dependency}\n`],
  ["拡張文字の枝", `${root}\n└─ ${dependency}\n`],
  ["スコープを欠く行", `${root}\n\\- example:library:jar:1\n`],
  ["空の classifier", `${root}\n\\- example:library:jar::1:compile\n`],
  ["制御文字を含む行", `${root}\n\\- ${dependency}\x1b\n`],
  ["未知の注記", `${root}\n\\- ${dependency} (unresolved)\n`],
  ["未知の除外理由", `${root}\n\\- (${dependency} - omitted for exclusion)\n`],
  [
    "閉じカッコを欠く注記",
    `${root}\n\\- ${dependency} (version managed from 1\n`,
  ],
  [
    "閉じカッコを欠く除外行",
    `${root}\n\\- (${dependency} - omitted for duplicate\n`,
  ],
  [
    "採用版のない競合",
    `${root}\n\\- (${dependency} - omitted for conflict with )\n`,
  ],
  ["改行を欠く終端", `${root}\n\\- ${dependency}`],
  ["最後の兄弟が省かれた枝", `${root}\n+- ${dependency}\n`],
  ["最後の枝に続く兄弟", `${root}\n\\- ${dependency}\n\\- ${dependency}\n`],
  [
    "途中の枝の兄弟を欠く木",
    `${root}\n+- ${dependency}\n|  +- ${dependency}\n\\- ${dependency}\n`,
  ],
  ["親を欠く枝", `${root}\n|  \\- ${dependency}\n`],
  [
    "親と合わないインデント",
    `${root}\n\\- ${dependency}\n|  \\- ${dependency}\n`,
  ],
  [
    "除外された行の子",
    `${root}\n\\- (${dependency} - omitted for duplicate)\n   \\- ${dependency}\n`,
  ],
])("%s は履歴に保存できるツリーとして扱わない", (_invalidCase, text) => {
  expect(parseMavenDependencyTree(text)).toBeUndefined();
});

const storedNode = {
  depth: 1,
  groupId: "example",
  artifactId: "library",
  type: "jar",
  version: "1",
  scope: "compile",
};

it("依存先が2,048件を超える木は解析と履歴読み込みの両方で拒否する", () => {
  const report = (count: number) =>
    root +
    "\n" +
    Array.from(
      { length: count },
      (_, index) =>
        `${index + 1 === count ? "\\-" : "+-"} example:library-${index}:jar:1:compile\n`,
    ).join("");
  expect(parseMavenDependencyTree(report(2_048))?.nodes).toHaveLength(2_048);
  expect(parseMavenDependencyTree(report(2_049))).toBeUndefined();
  expect(
    mavenDependencyTreeSchema.safeParse({
      root,
      nodes: Array(2_049).fill(storedNode),
    }).success,
  ).toBe(false);
});

it("深さ64までの枝を保存し、それより深い木は拒否する", () => {
  const report = (depth: number) =>
    root +
    "\n" +
    Array.from(
      { length: depth },
      (_, index) =>
        `${"   ".repeat(index)}\\- example:library-${index}:jar:1:compile\n`,
    ).join("");
  expect(parseMavenDependencyTree(report(64))?.nodes.at(-1)?.depth).toBe(64);
  expect(parseMavenDependencyTree(report(65))).toBeUndefined();
  expect(
    mavenDependencyTreeSchema.safeParse({
      root,
      nodes: Array.from({ length: 65 }, (_, index) => ({
        ...storedNode,
        depth: index + 1,
      })),
    }).success,
  ).toBe(false);
});

it("履歴を読み込むときも親のない行や採用版のない競合を拒否する", () => {
  expect(
    mavenDependencyTreeSchema.safeParse({ root, nodes: [storedNode] }).success,
  ).toBe(true);
  expect(
    mavenDependencyTreeSchema.safeParse({
      root,
      nodes: [{ ...storedNode, depth: 2 }],
    }).success,
  ).toBe(false);
  expect(
    mavenDependencyTreeSchema.safeParse({
      root,
      nodes: [{ ...storedNode, omitted: "conflict" }],
    }).success,
  ).toBe(false);
});

it("履歴の座標と注記の合計が128 Ki UTF-16コード単位を超える場合は読み込まない", () => {
  const longRoot = root + "a".repeat(64 * 1_024);
  const node = { ...storedNode, version: "b".repeat(64 * 1_024) };
  expect(
    mavenDependencyTreeSchema.safeParse({ root: longRoot, nodes: [node] })
      .success,
  ).toBe(false);
});
