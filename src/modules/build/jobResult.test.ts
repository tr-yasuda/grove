import { expect, it } from "vitest";
import { decodeJobResult, JobDiagnostics } from "./jobResult.ts";
const revision = "a".repeat(40);
it("標準出力と標準エラーを分け、分割された診断を組み立てて同じ行をまとめる", () => {
  const diagnostics = new JobDiagnostics("/work");
  const output = diagnostics.stream(),
    error = diagnostics.stream();
  output("❯ src/テスト.");
  error("ts:20:4\n  at test (file:///work/src/a.ts:7:11)\n");
  output("ts:10:4\n❯ src/テスト.ts:10:7\n");
  error("src/file.ts(9,1): error TS1005\n--> src/lib.rs:3:12\n");
  output("\x1b[31mTests  1 failed | 8 passed (9)\x1b[0m\r\n");
  const evidence = diagnostics.evidence("make test", revision);
  expect(evidence.summary).toBe("Tests  1 failed | 8 passed (9)");
  expect(evidence.locations).toEqual([
    { path: "src/a.ts", line: 7 },
    { path: "src/テスト.ts", line: 10 },
    { path: "src/file.ts", line: 9 },
    { path: "src/lib.rs", line: 3 },
  ]);
});
it("作業先の外、壊れた結果、不正な行、長い行の末尾をリンクにしない", () => {
  const diagnostics = new JobDiagnostics("/work");
  const output = diagnostics.stream();
  output("x".repeat(10000));
  output("a.ts:8:1\n");
  for (const invalid of [
    "../a.ts",
    "/work2/a.ts",
    "/work/../file.ts",
    "./.git/config.ts",
    "C:\\a.ts",
    "/a.ts",
    "x\u0000y.ts",
  ])
    output(invalid + ":1:2\n");
  output("file.ts:0:1\nfile.ts:999999999999999999999:3\n");
  const evidence = diagnostics.evidence("make test", revision);
  expect(evidence.locations).toEqual([]);
  expect(decodeJobResult("{")).toBeUndefined();
  expect(
    decodeJobResult(
      JSON.stringify({
        ...evidence,
        state: "failed",
        locations: [{ path: "../a.ts", line: 1 }],
      }),
    ),
  ).toBeUndefined();
  for (let line = 1; line <= 100; line++) output("x.ts:" + line + ":1\n");
  expect(diagnostics.evidence("make test", revision).locations).toHaveLength(
    12,
  );
});

it("Rust の panic の位置を抽出し後続の成功で失敗集計を隠さない", () => {
  const diagnostics = new JobDiagnostics("/work");
  const output = diagnostics.stream();
  output("thread 'abc' panicked at src/lib.rs:13:2:\n");
  output("thread 'def' (123) panicked at src/lib.rs:14:8:\n");
  output(
    "test result: FAILED. 0 passed; 2 failed\ntest result: ok. 0 passed; 0 failed\n",
  );
  const report = diagnostics.evidence("cargo test", revision);
  expect(report.summary).toBe("test result: FAILED. 0 passed; 2 failed");
  expect(report.locations).toEqual([
    { path: "src/lib.rs", line: 13 },
    { path: "src/lib.rs", line: 14 },
  ]);
});
