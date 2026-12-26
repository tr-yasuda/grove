import { expect, it } from "vitest";
import { rank } from "./search.ts";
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
  expect(searchHistory(3, "修正")).toEqual(rank(historyEntries, "修正"));
  const latest = entry(10001);
  const refreshed = search({
    id: 4,
    slot: 0,
    query: "修正",
    historyEntries: [latest],
  });
  expect(refreshed.results).toEqual(
    rank([latest, ...historyEntries.slice(0, -1)], "修正"),
  );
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
    ).toThrow("Invalid file search slot");
    expect(search({ id: 3, query, slot: 0 }).results).toEqual([original]);
  },
);
