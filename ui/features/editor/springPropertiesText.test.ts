import { expect, test } from "vitest";
import {
  springPropertyContext,
  springPropertyValue,
} from "./springPropertiesText.ts";

test("キーの途中でも値と区切りは編集対象に含めない", () => {
  expect(
    springPropertyContext(() => "  demo.mistyped : reliable", 1, 9),
  ).toEqual({
    kind: "key",
    prefix: "demo.m",
    appendSeparator: false,
    range: {
      startColumn: 3,
      endColumn: 16,
      startLineNumber: 1,
      endLineNumber: 1,
    },
  });
});

test("値の候補は既存の区切りと空白を維持して値だけ置き換える", () => {
  expect(springPropertyContext(() => "\t demo.mode =  reli", 1, 20)).toEqual({
    kind: "value",
    key: "demo.mode",
    range: {
      startColumn: 16,
      endColumn: 20,
      startLineNumber: 1,
      endLineNumber: 1,
    },
  });
});

test.each([
  ["# demo.mode=fast", 1, 5],
  ["! demo.mode=fast", 1, 5],
  ["demo\\.mode=fast", 1, 3],
  ["demo.mode=${DEMO_MODE}", 1, 13],
  ["demo.mode=complete\\\n  second", 2, 8],
  ["demo.mode=complete\\\n  # second\\\n  third", 3, 7],
])(
  "コメント、エスケープ、展開、継続行では補完の置換位置を返さない (%s)",
  (text, line, column) => {
    const lines = text.split("\n");
    expect(
      springPropertyContext((number) => lines[number - 1], line, column),
    ).toBeUndefined();
  },
);

test("末尾にバックスラッシュがあるコメントの次の行は補完できる", () => {
  const lines = ["# notice\\", "demo"];
  expect(
    springPropertyContext((number) => lines[number - 1], 2, 5),
  ).toMatchObject({
    kind: "key",
    prefix: "demo",
    appendSeparator: true,
  });
});

test("値の改行や先頭の空白を properties のエスケープで保つ", () => {
  expect(springPropertyValue(" one\ntwo\\")).toBe("\\ one\\ntwo\\\\");
  expect(springPropertyValue(["8", "16", "32"])).toBe("8,16,32");
  expect(springPropertyValue(["a,b", "c"])).toBeUndefined();
});

test("Spring Boot が日本語と補助文字を読み戻せるように ASCII の値を挿入する", () => {
  expect(springPropertyValue("接続🌱")).toBe("\\u63a5\\u7d9a\\ud83c\\udf31");
});

test("以前に挿入した Unicode エスケープの値も補完で置き換えられる", () => {
  expect(springPropertyContext(() => "demo.mode=\\u63a5", 1, 17)).toEqual({
    kind: "value",
    key: "demo.mode",
    range: {
      startColumn: 11,
      endColumn: 17,
      startLineNumber: 1,
      endLineNumber: 1,
    },
  });
});

test("空文字列を含む配列を空の要素が消える表記に変えない", () => {
  expect(springPropertyValue([""])).toBeUndefined();
});

test.each([
  [":literal", "\\:literal"],
  ["=literal", "\\=literal"],
])("空白区切りで値 %s の先頭文字が区切り文字に変わらない", (hint, escaped) => {
  expect(springPropertyValue(hint)).toBe(escaped);
});

test("実行時設定を参照するヒントを挿入しない", () => {
  expect(springPropertyValue("${demo.other:fallback}")).toBeUndefined();
  expect(springPropertyValue("#{systemProperties['example']}")).toBeUndefined();
  expect(springPropertyValue(["reliable", "${demo.secret}"])).toBeUndefined();
});

test("Unicode エスケープで始まる変数参照は上書きしない", () => {
  const line = "demo.mode=\\u0024{demo.other:fallback}";
  expect(springPropertyContext(() => line, 1, line.length + 1)).toBeUndefined();
});

test.each(["Headline #123", "Important !"])(
  "値の途中に記号のある %s を置き換えられる",
  (value) => {
    const line = "demo.mode=" + value;
    expect(springPropertyContext(() => line, 1, line.length + 1)).toMatchObject(
      {
        kind: "value",
        key: "demo.mode",
      },
    );
  },
);

test("値の途中に多数のバックスラッシュがあっても末尾だけで行継続を判定する", () => {
  const line = "demo.mode=" + "\\".repeat(40_000) + "x";
  for (const count of [0, 1, 2, 3]) {
    const context = springPropertyContext(
      () => line + "\\".repeat(count),
      1,
      11,
    );
    expect(context?.kind).toBe(count % 2 === 0 ? "value" : undefined);
  }
});
