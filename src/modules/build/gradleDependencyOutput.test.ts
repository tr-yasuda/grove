import { expect, it } from "vitest";
import { GradleDependencyCapture } from "./gradleDependencyOutput.ts";

it("長い依存関係の行が分割されても末尾の解決失敗を検出する", () => {
  const query = { configuration: "runtimeClasspath" };
  const capture = new GradleDependencyCapture(query);
  const prefix = "|    +--- demo:dependency:1.0 ";
  const text = "x".repeat(33_000);
  capture.write("stdout", prefix);
  capture.write("stdout", text);
  capture.write("stdout", "\x1b[31m FAILED (c)\x1b[0m");
  capture.finishStdout();
  capture.write("stdout", "\nOther details\n");

  expect(capture.result).toEqual({
    query,
    stdout: (prefix + text).slice(0, 32_768),
    stdoutTruncated: true,
    stderr: "",
    stderrTruncated: false,
    resolutionFailed: true,
  });
});

it("ビルドの終了メッセージと依存関係の解決失敗を区別して、stderr の末尾を保持する", () => {
  const capture = new GradleDependencyCapture({});
  capture.write("stdout", "BUILD FAILED\n");
  capture.write("stdout", "demo:library:1.0 -> 1.1\n");
  const diagnostic = "確認してください。";
  const tail = "z".repeat(8191 - diagnostic.length) + diagnostic;
  capture.write("stderr", "prefix💡" + tail);
  capture.finishStdout();

  expect(capture.result).toEqual({
    query: {},
    stdout: "BUILD FAILED\ndemo:library:1.0 -> 1.1\n",
    stdoutTruncated: false,
    stderr: tail,
    stderrTruncated: true,
    resolutionFailed: false,
  });
});

it("成功した行が改行なしで終わっても標準出力を保持する", () => {
  const capture = new GradleDependencyCapture({
    configuration: "testRuntimeClasspath",
    dependency: "demo:library",
  });
  capture.write("stdout", "demo:library:1.1");
  capture.finishStdout();
  expect(capture.result.stdout).toBe("demo:library:1.1");
  expect(capture.result.resolutionFailed).toBe(false);
});
