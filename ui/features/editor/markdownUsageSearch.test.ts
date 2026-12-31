import { expect, it, vi } from "vitest";
import { findMarkdownUsages } from "./markdownUsageSearch.ts";
import { textVersion } from "./textVersion.ts";

const request = {
  source: "# Setup\n\n[here](#setup)",
  path: "docs/index.md",
  line: 1,
  files: ["docs/index.md", "start.MD", "old.markdown", "notes.txt"],
  localOnly: false,
};
it("同名の別ファイルを混ぜず、現在の原稿と参照元の版を区別する", async () => {
  const start = "[別](#setup) [対象](docs/index.md#setup)";
  const read = vi
    .fn()
    .mockResolvedValueOnce(start)
    .mockRejectedValueOnce(Error("missing"));
  const result = await findMarkdownUsages(request, read);
  expect(result).toMatchObject({
    kind: "matches",
    slug: "setup",
    path: request.path,
    localOnly: false,
    unread: 1,
    omitted: 0,
    limited: false,
    matches: [
      { line: 3, column: 1, path: request.path, excerpt: "[here](#setup)" },
      {
        line: 1,
        column: 13,
        path: "start.MD",
        version: await textVersion(start),
      },
    ],
  });
  expect(read.mock.calls.map(([path]) => path)).toEqual([
    "start.MD",
    "old.markdown",
  ]);
});
it("保存前の同名見出しの追加で別の文書のリンク先を取り違えない", async () => {
  const read = vi.fn();
  const result = await findMarkdownUsages(
    {
      ...request,
      source: "# Setup\n\n# Setup\n\n[new](#setup-1) [old](#setup)",
      line: 3,
      localOnly: true,
    },
    read,
  );
  expect(result).toMatchObject({
    kind: "matches",
    localOnly: true,
    slug: "setup-1",
    matches: [{ path: request.path, line: 5, column: 1 }],
  });
  expect(read).not.toHaveBeenCalled();
});
it.each([2, 3, 4])(
  "見出し以外の行 %s ではファイルを取得しない",
  async (line) => {
    const read = vi.fn();
    expect(await findMarkdownUsages({ ...request, line }, read)).toEqual({
      kind: "missing",
    });
    expect(read).not.toHaveBeenCalled();
  },
);
it("同じ行の複数参照も数え、打ち切りと一致なしを区別する", async () => {
  const result = await findMarkdownUsages(
    { ...request, source: "# Setup\n\n" + "[x](#setup) ".repeat(101) },
    vi.fn(),
  );
  expect(result.kind).toBe("matches");
  if (result.kind !== "matches") throw Error("見出しなし");
  expect(result.matches).toHaveLength(100);
  expect(result.limited).toBe(true);
  expect(result.matches.slice(0, 2).map((m) => m.column)).toEqual([1, 13]);
});

it("作業ツリーの候補が上限を超えても同じファイルを二重に読まず、未検索の範囲を伝える", async () => {
  const files = Array.from({ length: 256 }, (_, n) => n + ".md");
  const read = vi.fn().mockResolvedValue("本文");
  const result = await findMarkdownUsages(
    { ...request, files: ["0.md", ...files] },
    read,
  );
  expect(read).toHaveBeenCalledTimes(255);
  expect(new Set(read.mock.calls.map(([file]) => file)).size).toBe(255);
  expect(result).toMatchObject({ limited: true, unread: 0 });
});
it("読み取り総量に達したら次のファイルに進まない", async () => {
  const files = Array.from({ length: 18 }, (_, n) => n + ".md");
  const read = vi.fn(async (_path: string, maxBytes: number) =>
    "a".repeat(maxBytes),
  );
  const result = await findMarkdownUsages({ ...request, files }, read);
  expect(read).toHaveBeenCalledTimes(16);
  expect(read).toHaveBeenLastCalledWith(
    "15.md",
    512 * 1024 - new TextEncoder().encode(request.source).length,
  );
  expect(result).toMatchObject({ limited: true, unread: 0 });
});
it("大きすぎる参照元を飛ばし、先頭の BOM は列と抜粋に含めず版には含める", async () => {
  const source = "\uFEFF[参照](docs/index.md#setup)";
  const read = vi
    .fn()
    .mockResolvedValueOnce("あ".repeat(200000))
    .mockResolvedValueOnce(source);
  const result = await findMarkdownUsages(
    { ...request, source: "# Setup" },
    read,
  );
  expect(result).toMatchObject({
    limited: false,
    unread: 1,
    matches: [
      {
        path: "old.markdown",
        column: 1,
        excerpt: source.slice(1),
        version: await textVersion(source),
      },
    ],
  });
});
it("水平線で囲まれた見出しとそのリンクをメタデータと混同しない", async () => {
  const source = "---\n\n# Setup\n\n[リンク](#setup)\n\n---\n";
  expect(
    await findMarkdownUsages(
      { ...request, source, line: 3, localOnly: true },
      vi.fn(),
    ),
  ).toMatchObject({ kind: "matches", matches: [{ line: 5, column: 1 }] });
});
it("設定内に見出しのようなコメントがあっても検索を開始しない", async () => {
  const source = "---\ntitle: test\n\n# Setup\n\n---\n";
  expect(
    await findMarkdownUsages({ ...request, source, line: 4 }, vi.fn()),
  ).toEqual({ kind: "missing" });
});
it("混在する改行の原稿でも別文書と同じ文書からの参照を行ごとに返す", async () => {
  const source = "# Setup\r\n\r\n[手順](#setup)\n";
  const read = vi.fn().mockResolvedValue("本文\r[他](docs/index.md#setup)");
  const result = await findMarkdownUsages(
    { ...request, source, files: ["other.md"] },
    read,
  );
  expect(result).toMatchObject({
    kind: "matches",
    matches: [
      { path: "docs/index.md", line: 3, column: 1 },
      { path: "other.md", line: 2, column: 1 },
    ],
  });
});
