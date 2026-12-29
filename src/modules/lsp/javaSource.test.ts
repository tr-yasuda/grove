import { expect, it } from "vitest";
import { LANGUAGE_SERVER_BUFFER_BYTES } from "./contracts.ts";
import {
  classSource,
  classSourceMethod,
  jdtContentsLabel,
} from "./javaSource.ts";

const range = {
  start: { line: 1, character: 0 },
  end: { line: 1, character: 6 },
};

it("JDT LS の URI からクラスの表示名だけを取り出す", () => {
  expect(
    jdtContentsLabel(
      "jdt://contents/依存%20library.jar/library/Outer%24Inner.class?=app/%5CLibrary.class",
    ),
  ).toBe("依存 library.jar/library/Outer$Inner.class");
  expect(jdtContentsLabel("jdt://contents/lib.jar/Library.java?=app")).toBe(
    "lib.jar/Library.java",
  );
});

it.each([
  "https://contents/library.jar/Library.java?=app",
  "jdt://other/library.jar/Library.java?=app",
  "jdt://user@contents/library.jar/Library.java?=app",
  "jdt://contents/library.jar/Library.java",
  "jdt://contents/library.jar/Library.java?",
  "jdt://contents/library.jar/Library.java?=app#invalid",
  "jdt://contents/library.jar/Library.java?=app\n",
  "jdt://contents/library.jar//Library.java?=app",
  "jdt://contents/library.jar/./Library.java?=app",
  "jdt://contents/library.jar/%2E%2E/Library.java?=app",
  "jdt://contents/library.jar/%2FLibrary.java?=app",
  "jdt://contents/library.jar/%5CLibrary.java?=app",
  "jdt://contents/library.jar/%00Library.java?=app",
  "jdt://contents/library.jar/%XXLibrary.java?=app",
])("Java のクラスの場所として不正な URI を除く (%s)", (uri) => {
  expect(jdtContentsLabel(uri)).toBeUndefined();
});

it("jdt を広告するサーバーに標準の本文要求を使う", () => {
  const server = (schemes: string[]) => ({
    capabilities: { workspace: { textDocumentContent: { schemes } } },
  });
  expect(classSourceMethod(server(["other", "jdt"]))).toBe(
    "workspace/textDocumentContent",
  );
  expect(classSourceMethod(server(["other"]))).toBe("java/classFileContents");
  expect(classSourceMethod({ capabilities: {} })).toBe(
    "java/classFileContents",
  );
});

it("新旧の応答から同じソースと位置を読み取る", () => {
  const text = "package lib;\r\npublic class Library {}\n";
  expect(classSource("workspace/textDocumentContent", { text }, range)).toEqual(
    {
      kind: "source",
      text,
      range,
    },
  );
  expect(classSource("java/classFileContents", text, range)).toEqual({
    kind: "source",
    text,
    range,
  });
});

it.each([undefined, null, "", "   ", "class WithNull {}\0", "\uD800"])(
  "Java の本文が取得できない応答を失敗として返す",
  (reply) => {
    expect(classSource("java/classFileContents", reply, range)).toEqual({
      kind: "failed",
    });
  },
);

it("宣言位置の行と UTF-16 の境界を本文と照合する", () => {
  expect(
    classSource("workspace/textDocumentContent", { text: 12 }, range),
  ).toEqual({ kind: "failed" });
  expect(classSource("java/classFileContents", "line 0", range)).toEqual({
    kind: "failed",
  });
  expect(
    classSource("java/classFileContents", "line 0\npublic", {
      start: { line: 1, character: 0 },
      end: { line: 1, character: 7 },
    }),
  ).toEqual({ kind: "source", text: "line 0\npublic", range });
  expect(
    classSource("java/classFileContents", "line 0\n𠮷定義です", {
      start: { line: 1, character: 1 },
      end: { line: 1, character: 6 },
    }),
  ).toEqual({ kind: "failed" });
});

it("取得した本文の上限を UTF-8 バイト数で適用する", () => {
  const prefix = "package lib;\npublic class Library {}\n//";
  const filler = "あ".repeat(
    Math.floor((LANGUAGE_SERVER_BUFFER_BYTES - prefix.length) / 3),
  );
  const text = (prefix + filler).padEnd(
    LANGUAGE_SERVER_BUFFER_BYTES - 2 * filler.length,
    ".",
  );
  expect(classSource("java/classFileContents", text, range)).toEqual({
    kind: "source",
    text,
    range,
  });
  expect(classSource("java/classFileContents", text + "あ", range)).toEqual({
    kind: "limit",
  });
});
