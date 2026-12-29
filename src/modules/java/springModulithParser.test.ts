import { expect, test, vi } from "vitest";
import { javaSpringModulithSources } from "./java.ts";
import { readSpringModulithUnit } from "./springModulithParser.ts";

test("Java が見つからなければ境界宣言の解析に JDK が必要だと返す", async () => {
  vi.stubEnv("PATH", "/grove-modulith-jdk-not-installed");
  try {
    expect(
      await javaSpringModulithSources(
        [{ fileName: "package-info.java", content: "package demo;" }],
        new AbortController().signal,
      ),
    ).toEqual({ kind: "jdk" });
  } finally {
    vi.unstubAllEnvs();
  }
});

test("解析子プロセスからの不正な区分や範囲・エンコードを拒否する", () => {
  expect(() => readSpringModulithUnit("bogus\n", 20)).toThrow(
    "Spring Modulith の解析結果を読み込めません。",
  );
  expect(() =>
    readSpringModulithUnit(
      "declarations\n1\t100\t:ZGVtbw==\tnamedInterface\t:eA==\n",
      20,
    ),
  ).toThrow("Spring Modulith の宣言位置を照合できません。");
  expect(() =>
    readSpringModulithUnit(
      "declarations\n1\t3\t:%\tnamedInterface\t:eA==\n",
      20,
    ),
  ).toThrow(/invalid_format/);
  expect(() =>
    readSpringModulithUnit("declarations\n1\t3\t:ZGVtbw==\twrong\t:eA==\n", 20),
  ).toThrow(/invalid_union/);
});
