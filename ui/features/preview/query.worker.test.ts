import { afterEach, expect, it, vi } from "vitest";
import type { QueryResponse } from "./queryResult.ts";

type Query = { source: string; english: boolean };

async function openQueryWorker() {
  const scope = {
    onmessage: undefined as
      | ((event: MessageEvent<Query>) => Promise<void>)
      | undefined,
    postMessage: vi.fn<(response: QueryResponse) => void>(),
  };
  vi.stubGlobal("self", scope);
  vi.resetModules();
  await import("./query.worker.ts");
  return async (source: string, english = false) => {
    const message = scope.onmessage;
    if (!message) throw Error("SQL ワーカーから応答を取得できません。");
    scope.postMessage.mockClear();
    await message(new MessageEvent("message", { data: { source, english } }));
    expect(scope.postMessage).toHaveBeenCalledOnce();
    return scope.postMessage.mock.calls[0][0];
  };
}

afterEach(() => vi.unstubAllGlobals());

it("1回の実行内で作成した表は後続の文から読めるが、次の実行へ持ち越さない", async () => {
  const run = await openQueryWorker();
  const first = await run(`
    CREATE TABLE samples (id INTEGER, note TEXT, attachment BLOB);
    INSERT INTO samples VALUES (1, NULL, x'0102'), (2, '注文 🚀', NULL);
    SELECT id, note, attachment FROM samples ORDER BY id DESC;
    SELECT count(*) AS total FROM samples;
  `);
  expect(first).toEqual({
    tables: [
      {
        columns: ["id", "note", "attachment"],
        rows: [
          [2n, "注文 🚀", null],
          [1n, null, { kind: "blob" }],
        ],
      },
      { columns: ["total"], rows: [[2n]] },
    ],
  });
  expect(await run("SELECT * FROM samples")).toEqual({
    error: expect.stringContaining("no such table: samples"),
  });
});

it.each([
  [
    "行数",
    "WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM nums WHERE n < 201) SELECT n FROM nums;",
    /結果は200行まで/,
    /at most 200 rows/,
  ],
  [
    "表の数",
    "SELECT 1;".repeat(11),
    /結果は10テーブルまで/,
    /at most 10 tables/,
  ],
  [
    "セル数",
    "WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM nums WHERE n < 100) SELECT " +
      Array.from({ length: 50 }, (_, index) => "0 AS c" + index).join(",") +
      " FROM nums;",
    /結果が大きすぎます/,
    /Result too large/,
  ],
  [
    "結果の文字数",
    "WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM nums WHERE n < 123) SELECT hex(zeroblob(1024)) AS a, hex(zeroblob(1024)) AS b FROM nums;",
    /結果が大きすぎます/,
    /Result too large/,
  ],
] as const)(
  "SQL の%sが上限を越えた場合に部分的な表を返さず、言語設定に応じて理由を表示する",
  async (_limit, statement, japanese, english) => {
    const run = await openQueryWorker();
    expect(await run(statement)).toEqual({
      error: expect.stringMatching(japanese),
    });
    expect(await run(statement, true)).toEqual({
      error: expect.stringMatching(english),
    });
  },
);

it("長い単一のセルを切り詰め、残りの列を表示する", async () => {
  const run = await openQueryWorker();
  expect(
    await run("SELECT hex(zeroblob(2000)) AS long_value, '一覧' AS label"),
  ).toEqual({
    tables: [
      {
        columns: ["long_value", "label"],
        rows: [[{ kind: "truncated", text: "0".repeat(2048) }, "一覧"]],
      },
    ],
  });
});

it("数値、NULL、同じ表示の文字列、BLOB と省略した文字列を区別する", async () => {
  const run = await openQueryWorker();
  expect(
    await run(`
    SELECT 9007199254740993, -9223372036854775808, 0.5, 1e999, NULL,
           'NULL', x'0102', '[BLOB]', '9007199254740993',
           substr(hex(zeroblob(1025)), 1, 2049);
  `),
  ).toMatchObject({
    tables: [
      {
        rows: [
          [
            9007199254740993n,
            -9223372036854775808n,
            0.5,
            Infinity,
            null,
            "NULL",
            { kind: "blob" },
            "[BLOB]",
            "9007199254740993",
            { kind: "truncated", text: "0".repeat(2048) },
          ],
        ],
      },
    ],
  });
});

it("UTF-16 の上限をまたぐ絵文字は省き、境界内に収まる絵文字と埋め込み NUL は保つ", async () => {
  const run = await openQueryWorker();
  expect(
    await run(`
    SELECT printf('%.*c', 2047, 'A') || '🚀Z' AS crosses_limit,
           printf('%.*c', 2046, 'A') || '🚀Z' AS fits_limit,
           char(65, 0, 66) AS includes_nul;
  `),
  ).toEqual({
    tables: [
      {
        columns: ["crosses_limit", "fits_limit", "includes_nul"],
        rows: [
          [
            { kind: "truncated", text: "A".repeat(2047) },
            { kind: "truncated", text: "A".repeat(2046) + "🚀" },
            "A\u0000B",
          ],
        ],
      },
    ],
  });
});
