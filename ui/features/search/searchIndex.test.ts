import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { expect, it, vi } from "vitest";
import { createSearchIndex } from "./searchIndex.ts";
it("履歴の上位が同点でも追加直後に古い検索キャッシュを捨て、1万件を超えた発言を返さない", () => {
  const search = createSearchIndex();
  const entry = (seq: number) => ({
    type: "History",
    seq,
    label: seq === 1 ? "期限の境界" : "修正依頼",
  });
  const historyEntries = Array.from({ length: 10000 }, (_, index) =>
    entry(10000 - index),
  );
  const searchHistory = (id: number, query: string) =>
    search({ id, query, slot: 0 }).results;
  search({ id: 1, slot: 0, query: "", files: [], historyEntries });
  expect(searchHistory(2, "境界")).toEqual([entry(1)]);
  expect(searchHistory(3, "修正")).toEqual(historyEntries.slice(0, 60));
  const latest = entry(10001);
  const refreshed = search({
    id: 4,
    slot: 0,
    query: "修正",
    historyEntries: [latest],
  });
  expect(refreshed.results).toEqual([latest, ...historyEntries.slice(0, 59)]);
  expect(searchHistory(5, "境界")).toEqual([]);
});

it.each([-1, 0.5, 2, NaN])(
  "無効なスロット %s の要求は検索対象を更新する前に拒否する",
  (slot) => {
    const search = createSearchIndex();
    const query = "Grove";
    const original = { type: "Session", label: query };
    search({ id: 1, query, slot: 0, files: [], workspaceEntries: [original] });
    expect(() =>
      search({ id: 2, query, slot, files: [query], workspaceEntries: [] }),
    ).toThrow(errorWithMessage("Invalid file search slot"));
    expect(search({ id: 3, query, slot: 0 }).results).toEqual([original]);
  },
);

it("作業先を往復して同じ語を検索しても、要求番号と作業先に対応するファイルだけを返す", async () => {
  const replies: unknown[] = [];
  const endpoint = {
    onmessage: undefined as ((event: MessageEvent) => void) | undefined,
    postMessage: (reply: unknown) => replies.push(reply),
  };
  vi.stubGlobal("self", endpoint);
  try {
    await import("./search.worker.ts");
    const query = "設定";
    for (const data of [
      { id: 1, slot: 0, files: ["A/設定.ts"] },
      { id: 2, slot: 1, files: ["B/設定.ts"] },
      { id: 3, slot: 0 },
    ])
      endpoint.onmessage?.(
        new MessageEvent("message", { data: { ...data, query } }),
      );
    expect(replies).toEqual(
      ["A", "B", "A"].map((name, index) => ({
        id: index + 1,
        query,
        results: [{ type: "File", label: name + "/設定.ts" }],
      })),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it("ワーカーの再起動後は未登録の作業先を空の検索結果と誤認させず、一覧を受け取ると再開できる", () => {
  const search = createSearchIndex();
  const request = { id: 1, query: "復旧", slot: 0 };
  expect(() => search(request)).toThrow(
    errorWithMessage("Missing file search index"),
  );
  expect(search({ ...request, id: 2, files: ["復旧.md"] }).results).toEqual([
    { type: "File", label: "復旧.md" },
  ]);
});

it("ファイル限定の検索は作業ツリー内の全パスを照合してから上位60件を返す", () => {
  const search = createSearchIndex();
  const query = "first/invoice-";
  const matchingPaths = Array.from(
    { length: 61 },
    (_, index) => "first/invoice-" + String(index).padStart(2, "0") + ".txt",
  );
  const workspaceEntries = [
    { type: "Session", label: query, id: "first" },
    { type: "Command", label: query },
    { type: "Branch", label: query },
    { type: "Worktree", label: query },
    { type: "Plugin", label: query, id: "plugin" },
  ];
  const historyEntries = [
    { type: "History", label: query, id: "first", seq: 42 },
  ];
  search({
    id: 1,
    query: "",
    slot: 0,
    files: [
      ...Array.from({ length: 61 }, (_, index) => "other/file-" + index),
      ...matchingPaths,
    ],
    workspaceEntries,
    historyEntries,
  });
  search({ id: 2, query: "", slot: 1, files: ["first/invoice-other.txt"] });
  expect(search({ id: 3, query, slot: 0, filesOnly: true }).results).toEqual(
    matchingPaths.slice(0, 60).map((label) => ({ type: "File", label })),
  );
  expect(search({ id: 4, query, slot: 0 }).results).toEqual(
    expect.arrayContaining([...workspaceEntries, ...historyEntries]),
  );
});

it("同名のディレクトリ配下で候補が埋まっても、ファイル名と相対パスの完全一致を先頭に出す", () => {
  const search = createSearchIndex();
  const files = [
    ...Array.from(
      { length: 60 },
      (_, i) => "invoice.ts/generated-" + i + ".txt",
    ),
    "src/invoice.ts",
    "reports/Invoice.ts",
  ];
  const request = { slot: 0, query: "invoice.ts" };
  const all = search({ ...request, id: 1, files }).results;
  const matches = search({ ...request, id: 2, filesOnly: true }).results;
  expect(matches.slice(0, 2).map((row) => row.label)).toEqual([
    "src/invoice.ts",
    "reports/Invoice.ts",
  ]);
  expect(matches).toHaveLength(60);
  expect(new Set(matches.map((row) => row.label)).size).toBe(60);
  expect(search({ ...request, id: 3 }).results).toEqual(all);
  expect(
    search({
      ...request,
      id: 4,
      filesOnly: true,
      files: [...files, "invoice.ts"],
    }).results[0].label,
  ).toBe("invoice.ts");
});
