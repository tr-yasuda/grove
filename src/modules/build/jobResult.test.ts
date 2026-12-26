import { expect, it } from "vitest";
import { decodeJobResult, JobDiagnostics } from "./jobResult.ts";
const revision = "a".repeat(40);
it("標準出力と標準エラーを分け、分割された診断を組み立てて同じ行をまとめる", () => {
  const diagnostics = new JobDiagnostics("/work");
  const output = diagnostics.stream(),
    error = diagnostics.stream();
  output("❯ /work/src/テスト.");
  error("ts:20:4\n  at test (file:///work/src/a.ts:7:11)\n");
  output("ts:10:4\n❯ /work/src/テスト.ts:10:7\n");
  error("/work/src/file.ts(9,1): error TS1005\n--> /work/src/lib.rs:3:12\n");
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
    "/work/.git/config.ts",
    "C:\\a.ts",
    "/a.ts",
    "/work/x\u0000y.ts",
  ])
    output(invalid + ":1:2\n");
  output("/work/file.ts:0:1\n/work/file.ts:999999999999999999999:3\n");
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
  for (let line = 1; line <= 100; line++) output("/work/x.ts:" + line + ":1\n");
  expect(diagnostics.evidence("make test", revision).locations).toHaveLength(
    12,
  );
});

it("Rust の panic の位置を抽出し後続の成功で失敗集計を隠さない", () => {
  const diagnostics = new JobDiagnostics("/work");
  const output = diagnostics.stream();
  output("thread 'abc' panicked at /work/src/lib.rs:13:2:\n");
  output("thread 'def' (123) panicked at /work/src/lib.rs:14:8:\n");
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

it("スタックの file URL だけを一度復号して作業先内の実際のパスに対応させる", () => {
  const diagnostics = new JobDiagnostics("/my work");
  const output = diagnostics.stream();
  output("    at run (file:///my%20work/failure%20case.mjs:1:7)\n");
  output("file:///my%20work/%E4%BE%8B%2520.ts:2:8\n");
  output("/my work/literal%20space.ts:3:7\n");
  output(
    "file:///my%20work/%2E%2E/outside.ts:4:8\nfile:///my%20work/%2Fbad.ts:5:8\nfile:///my%20work/%zz.ts:6:8\nfile://host/my%20work/file.ts:7:8\n",
  );
  expect(diagnostics.evidence("npm run test", revision).locations).toEqual([
    { path: "failure case.mjs", line: 1 },
    { path: "例%20.ts", line: 2 },
    { path: "literal%20space.ts", line: 3 },
  ]);
});
it("go test のパッケージ内のファイル名をルートの同名ファイルと取り違えない", () => {
  const diagnostics = new JobDiagnostics("/work");
  diagnostics.stream()(
    "    calc_test.go:17: got 1\n    ./calc_test.go:18: got 2\n    /work/calc_test.go:19: got 3\n    /work/pkg/calc_test.go:20:2: other\n",
  );
  expect(diagnostics.evidence("go test ./...", revision).locations).toEqual([
    { path: "calc_test.go", line: 19 },
    { path: "pkg/calc_test.go", line: 20 },
  ]);
});

it("括弧で終わる診断文でも先頭のファイル位置を保持する", () => {
  const diagnostics = new JobDiagnostics("/work");
  diagnostics.stream()(
    "/work/pkg/file.go:4:2: invalid operation: x + y (mismatched types int and string)\n" +
      "/work/src/main.ts:8:5: failed (src/other.ts:7:2)\n",
  );
  expect(diagnostics.evidence("make test", revision).locations).toEqual([
    { path: "pkg/file.go", line: 4 },
    { path: "src/main.ts", line: 8 },
  ]);
});

it("匿名の非同期フレームを抽出し、子プロセスの相対パスは推測しない", () => {
  const diagnostics = new JobDiagnostics("/work");
  diagnostics.stream()(
    "at async /work/src/failure.ts:7:11\nat async file:///work/src/a%20b.ts:8:11\n" +
      "src/main.ts:8:1\n./src/main.ts:9:1\nat async src/main.ts:10:1\n",
  );
  expect(diagnostics.evidence("npm run test", revision).locations).toEqual([
    { path: "src/failure.ts", line: 7 },
    { path: "src/a b.ts", line: 8 },
  ]);
});
