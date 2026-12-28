import { expect, it } from "vitest";
import { MAX_JAVA_TRACE_CODE_UNITS, parseJavaTrace } from "./parseJavaTrace.ts";

it("クラスローダーとモジュール付きフレームのソース位置を保持する", () => {
  const trace = [
    "java.lang.IllegalStateException: invoice",
    "\tat app.loader/billing.core@1.2/example.Invoice$Reader.read(Invoice.java:14)",
    "\tSuppressed: java.lang.IllegalStateException: close",
    "\t\tat app.loader//example.Invoice$Reader.close(Invoice.java:17)",
    "\t\t... 1 more",
    "Caused by: java.lang.IllegalArgumentException: data",
    "\tat billing.core/example.行.<init>(Reader.java:8)",
  ];
  const input = trace.join("\r\n");
  const { frames } = parseJavaTrace(input);
  expect(frames.map(({ start, end }) => input.slice(start, end))).toEqual([
    "app.loader/billing.core@1.2/example.Invoice$Reader.read(Invoice.java:14)",
    "app.loader//example.Invoice$Reader.close(Invoice.java:17)",
    "billing.core/example.行.<init>(Reader.java:8)",
  ]);
  expect(frames.map(({ location }) => location)).toEqual([
    { sourceTail: "example/Invoice.java", line: 14, module: "billing.core" },
    { sourceTail: "example/Invoice.java", line: 17 },
    { sourceTail: "example/Reader.java", line: 8, module: "billing.core" },
  ]);
});

it("ファイル・行を持たないフレームや Java 以外の位置をリンクにしない", () => {
  const trace = [
    "\tat java.base/runtime.Native.read(Native Method)",
    "\tat runtime.External.load(Unknown Source)",
    "\tat example.Invoice.main(Invoice.java)",
    "\tat example.Invoice.main(Invoice.java:-1)",
    "\tat example.Invoice.main(Invoice.java:0)",
    "\tat example.Invoice.main(Invoice.java:9007199254740992)",
    "\tat example.Invoice.main(../Invoice.java:10)",
    "\tat example.Invoice.main(Invoice.kt:10)",
    "\tat example.Invoice.main(Invoice\0.java:10)",
    "\tat loader/extra/module/example.Invoice.main(Invoice.java:10)",
    "\tat main(Invoice.java:10)",
    "\tat example.7Invoice.main(Invoice.java:10)",
  ];
  expect(parseJavaTrace(trace.join("\n")).frames).toEqual([]);
});

it("長い例外のリンク数を制限する", () => {
  const trace = "\tat example.Invoice.main(Invoice.java:4)\n".repeat(300);
  const { text, frames, linksLimited } = parseJavaTrace(trace);
  expect(frames).toHaveLength(256);
  expect(text).toBe(trace);
  expect(linksLimited).toBe(true);
  const longText = "x".repeat(MAX_JAVA_TRACE_CODE_UNITS) + "\n" + trace;
  const truncated = parseJavaTrace(longText);
  expect(truncated.text.length).toBe(MAX_JAVA_TRACE_CODE_UNITS);
  expect(truncated.frames).toEqual([]);
  expect(truncated.textLimited).toBe(true);
});

it("表示上限をまたぐフレームは、残りの字面が完全でもリンクにしない", () => {
  const first = "\tat example.Invoice.main(Invoice.java:4)\n";
  const last = "\tat example.Invoice.main(Invoice.java:18)";
  const padding = "x".repeat(
    MAX_JAVA_TRACE_CODE_UNITS - first.length - last.length - 1,
  );
  const input = `${first}${padding}\r${last} trailing text`;
  const result = parseJavaTrace(input);
  expect(result.text).toBe(`${first}${padding}\r${last}`);
  expect(result.textLimited).toBe(true);
  expect(result.linksLimited).toBe(false);
  expect(result.frames.map(({ location }) => location)).toEqual([
    { sourceTail: "example/Invoice.java", line: 4 },
  ]);
});
