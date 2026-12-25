import { Store } from "../src/store.ts";
import { createSearchIndex } from "../ui/features/search/searchIndex.ts";
import { logger } from "../src/platform/logger.ts";
import { test } from "vitest";
import assert from "node:assert/strict";
import { rank } from "../ui/features/search/search.ts";
test("ファジー検索は元の項目をそのまま返し、ファイル名が完全一致する項目を優先する", () => {
  const rows = [
    "src/shared/maps.ts",
    "src/Maps.ts",
    "Maps.ts",
    "máp.ts",
    "src/地図.ts",
  ].map((label) => ({ label, type: "File" }));
  assert.equal(rank(rows, "maps.ts")[0], rows[2]);
  assert.equal(rank(rows, "地図")[0], rows[4]);
  assert.deepEqual(rank(rows, "zzzy"), []);
});
test("10万件のパスを検索しても結果の件数が上限を超えない", () => {
  const paths = Array.from({ length: 100000 }, (_, i) => ({
    label: `packages/module-${i}/index.ts`,
    type: "File",
  }));
  const t = performance.now();
  assert.equal(rank(paths, "idx").length, 60);
  logger.info(
    "10万件のパスに対するファジー検索の所要時間（ミリ秒）",
    Math.round(performance.now() - t),
  );
  assert.equal(rank(paths, "99999idx")[0], paths[99999]);
});

test("SQLiteの取得範囲と検索ワーカーの差分更新後の索引には直近1万件のメッセージが残る", () => {
  const store = new Store(":memory:");
  try {
    const sid = "batch";
    store.add({
      id: sid,
      repo: "repo",
      cwd: "tree",
      name: "Search",
      base: "base",
      state: "ready",
      archived: 0,
    });
    store.atomic(() => {
      store.log(sid, "user", "先頭の発言");
      for (let i = 1; i < 10000; i++)
        store.log(sid, "assistant", "response " + i);
    });
    const entries = (after = 0) =>
      store.history(after).map(({ seq, text, sid }) => ({
        seq,
        label: text,
        id: sid,
        type: "History",
      }));
    const historyEntries = entries();
    assert.equal(historyEntries.length, 10000);
    const search = createSearchIndex();
    const options = { query: "先発", slot: 0 };
    assert.deepEqual(
      search({ ...options, id: 1, files: [], historyEntries }).results,
      [historyEntries.at(-1)],
    );
    store.log(sid, "user", "最新の発言");
    const delta = entries(historyEntries[0].seq);
    assert.equal(delta.length, 1);
    assert.equal(entries().at(-1)?.label, "response 1");
    assert.deepEqual(
      search({ ...options, id: 2, historyEntries: delta }).results,
      [],
    );
    assert.deepEqual(
      search({ ...options, id: 3, query: "新発" }).results,
      delta,
    );
  } finally {
    store.db.close();
  }
});
