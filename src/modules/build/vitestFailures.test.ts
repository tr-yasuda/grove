import { expect, test } from "vitest";
import { VitestFailures } from "./vitestFailures.ts";

const report = (failed: number, file: string, assertionResults: unknown[]) =>
  JSON.stringify({
    numTotalTestSuites: 1,
    success: failed === 0,
    numFailedTests: failed,
    numTotalTests: assertionResults.length,
    testResults: [{ name: file, assertionResults }],
  });
const assertion = (fullName: string, line: number) => ({
  status: "failed",
  fullName,
  location: { line },
});

test("分割されたJSONから失敗名を読み、パスや行が不明なテストは名前だけを保持する", () => {
  const collector = new VitestFailures("/work");
  const json = JSON.stringify({
    numTotalTestSuites: 2,
    success: false,
    numTotalTests: 5,
    numFailedTests: 4,
    testResults: [
      {
        name: "/work/test/請求.test.ts",
        assertionResults: [
          assertion("日本語の名前", 2),
          { ...assertion("成功", 3), status: "passed" },
          {
            status: "failed",
            fullName: "位置なし",
            failureMessages: ["at /work/other.ts:1:1"],
          },
        ],
      },
      {
        name: "/work-other/test/a.ts",
        assertionResults: [assertion("別の作業先", 2)],
      },
      {
        name: "/work/src/../test.ts",
        assertionResults: [assertion("親を含むパス", 2)],
      },
    ],
  });
  collector.write("\u001b[32m別の出力\u001b[0m\n");
  for (let index = 0; index < json.length; index += 11)
    collector.write(json.slice(index, index + 11));
  collector.write("\r\n");
  expect(collector.evidence()).toEqual({
    total: 4,
    entries: [
      {
        name: "日本語の名前",
        location: { path: "test/請求.test.ts", line: 2 },
      },
      { name: "位置なし" },
      { name: "別の作業先" },
      { name: "親を含むパス" },
    ],
  });
});

test("壊れたレポート、途中終了と取得上限の超過を完全な結果にしない", () => {
  const good = report(1, "/work/ok.test.ts", [assertion("known failure", 1)]);
  const other = report(0, "/work/ok.test.ts", []);
  for (const broken of [
    good,
    good.slice(0, -3) + "\n",
    good + "その他の出力\n",
    report(1, "/work/a.ts", []) + "\n",
    good.slice(0, -1) + ',"extra":"' + "x".repeat(550_000) + '"}\n',
  ]) {
    const collector = new VitestFailures("/work");
    collector.write(broken);
    collector.finish();
    expect(collector.evidence()).toEqual({ incomplete: true, entries: [] });
  }
  const collector = new VitestFailures("/work");
  collector.write(good + "\n" + other + "\n");
  expect(collector.evidence()).toEqual({
    incomplete: true,
    entries: [
      { name: "known failure", location: { path: "ok.test.ts", line: 1 } },
    ],
  });
});

test("同名で同じ行の失敗を数え、履歴に残す件数を制限する", () => {
  const collector = new VitestFailures("/work");
  collector.write(
    report(
      40,
      "/work/dup.test.ts",
      Array.from({ length: 40 }, () => assertion("duplicated", 1)),
    ) + "\n",
  );
  const result = collector.evidence();
  expect(result?.total).toBe(40);
  expect(result?.entries).toHaveLength(32);
  expect(result?.entries).toEqual(
    Array.from({ length: 32 }, () => ({
      name: "duplicated",
      location: { path: "dup.test.ts", line: 1 },
    })),
  );
});

test("通常のログ出力から名前や成功を推測しない", () => {
  const collector = new VitestFailures("/work");
  collector.write(
    '❯ test/example.test.ts > example failed\n{"kind":"JSON log"}\nTests  1 failed\n',
  );
  expect(collector.evidence()).toBeUndefined();
});

test("レポートだけを除き、分割された通常ログと改行なしの末尾を戻す", () => {
  const collector = new VitestFailures("/work");
  const json = report(1, "/work/a.ts", [assertion("known failure", 1)]);
  const chunks = [
    'before\n{"numTotal',
    " misses the header\n",
    json.slice(0, 8),
    json.slice(8) + '\r\nafter\n{"num',
  ];
  const log =
    chunks.map((chunk) => collector.write(chunk)).join("") + collector.finish();
  expect(log).toBe('before\n{"numTotal misses the header\nafter\n{"num');
  expect(collector.evidence()?.entries).toEqual([
    { name: "known failure", location: { path: "a.ts", line: 1 } },
  ]);
});

test("長い失敗名の先頭と末尾を文字の途中で切らずに保持し、宣言位置も残す", () => {
  const start = "先頭" + "a".repeat(117);
  const end = "z".repeat(116) + "末尾!";
  const collector = new VitestFailures("/work");
  collector.write(
    report(1, "/work/invoice.test.ts", [
      assertion(start + "💡省略される文字💡" + end, 5),
    ]) + "\n",
  );
  expect(collector.evidence()).toEqual({
    total: 1,
    entries: [
      {
        name: start,
        nameEnding: end,
        location: { path: "invoice.test.ts", line: 5 },
      },
    ],
  });
});

test("改行なしの通常出力に続くレポートを読み、通常出力を履歴に残す", () => {
  const collector = new VitestFailures("/work");
  const json = report(1, "/work/test.ts", [assertion("failed", 1)]);
  const output = ["setup " + json.slice(0, 10), json.slice(10) + "\nnext\n"]
    .map((chunk) => collector.write(chunk))
    .join("");
  expect(output).toBe("setup \nnext\n");
  expect(collector.evidence()?.entries).toEqual([
    { name: "failed", location: { path: "test.ts", line: 1 } },
  ]);
});

test.each([
  '{"numTotalTestSuites":1}',
  '{"numTotalTestSuites":1,"numTotalTests":1}',
  '{"numTotalTestSuites":1,"testResults":[]}',
  '{"numTotalTestSuites":1,"numTotalTests":1,"testResults":[]}',
])("通常ログ %s を保持し、次の Vitest レポートを読める", (diagnostic) => {
  const collector = new VitestFailures("/work");
  const log = `debug: ${diagnostic}\n`;
  const json = report(1, "/work/test.ts", [assertion("failed", 1)]);
  expect(collector.write(log + json + "\n")).toBe(log);
  expect(collector.evidence()?.total).toBe(1);
});

test("失敗数を含む成功レポートや保留中のテストを完全な結果にしない", () => {
  const conflict = new VitestFailures("/work");
  const failure = assertion("failed", 7);
  const inconsistent = report(1, "/work/test.ts", [failure]).replace(
    '"success":false',
    '"success":true',
  );
  expect(conflict.write(inconsistent + "\n")).toBe("");
  expect(conflict.evidence()).toEqual({ incomplete: true, entries: [] });

  const pending = new VitestFailures("/work");
  const output = report(2, "/work/test.ts", [
    failure,
    assertion(" \t ", 8),
    { status: "pending", fullName: "still running" },
  ]);
  expect(pending.write(output + "\n")).toBe("");
  expect(pending.evidence()).toEqual({
    incomplete: true,
    entries: [{ name: "failed", location: { path: "test.ts", line: 7 } }],
  });
});

test("上限超過が確定した後にチャンクが続いても通常出力を再開できる", () => {
  const collector = new VitestFailures("/work");
  const jsonStart = '{"numTotalTestSuites":1,"extra":"';
  expect(collector.write("before " + jsonStart + "x".repeat(512 * 1024))).toBe(
    "before ",
  );
  expect(collector.write('continues"}\nafter\n')).toBe("\nafter\n");
  expect(collector.finish()).toBe("");
  expect(collector.evidence()).toEqual({ incomplete: true, entries: [] });
});

test("末尾まで上限を超えたレポートを出力として戻さない", () => {
  const collector = new VitestFailures("/work");
  expect(
    collector.write('{"numTotalTestSuites":' + "9".repeat(512 * 1024)),
  ).toBe("");
  expect(collector.finish()).toBe("");
  expect(collector.evidence()).toEqual({ incomplete: true, entries: [] });
});
