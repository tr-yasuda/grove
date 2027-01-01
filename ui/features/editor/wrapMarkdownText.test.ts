import { expect, it } from "vitest";
import { wrapMarkdownText } from "./wrapMarkdownText.ts";

it("段落を指定幅で折り返し、幅を広げると既存のソフト改行を戻す", () => {
  expect(wrapMarkdownText("one two three four five", 10)).toBe(
    "one two\nthree four\nfive",
  );
  expect(wrapMarkdownText("one two\nthree four\nfive", 40)).toBe(
    "one two three four five",
  );
});

it("連続空白と明示改行を保持し、Markdownの構文になる位置に改行を作らない", () => {
  expect(wrapMarkdownText("alpha beta  \ngamma delta\\\nepsilon", 40)).toBe(
    "alpha beta  \ngamma delta\\\nepsilon",
  );
  expect(wrapMarkdownText("alpha beta - gamma", 10)).toBe(
    "alpha\nbeta -\ngamma",
  );
  expect(wrapMarkdownText("alpha  beta gamma", 10)).toBe("alpha  beta\ngamma");
});

it("全角文字を2桁として数え、日本語の空白のない箇所と元の改行を保つ", () => {
  expect(wrapMarkdownText("全角 全角 ok", 10)).toBe("全角 全角\nok");
  expect(wrapMarkdownText("空白のない日本語を改行しない", 10)).toBe(
    "空白のない日本語を改行しない",
  );
  expect(wrapMarkdownText("日本語\nの段落", 80)).toBe("日本語\nの段落");
});

it("折り返せない範囲は中の空白や改行を保ち、指定幅の超過を許す", () => {
  const before = "alpha [two words][r] omega";
  expect(wrapMarkdownText(before, 10, [{ start: 6, end: 20 }])).toBe(
    "alpha\n[two words][r]\nomega",
  );
  expect(
    wrapMarkdownText("alpha `code phrase` omega", 10, [{ start: 6, end: 19 }]),
  ).toBe("alpha\n`code phrase`\nomega");
  expect(
    wrapMarkdownText("alpha `a\nb` omega", 40, [{ start: 6, end: 11 }]),
  ).toBe("alpha `a\nb` omega");
});

it.each([9, 241, 10.5, Number.NaN])("範囲外の幅 %s を拒否する", (width) => {
  expect(() => wrapMarkdownText("a paragraph", width)).toThrow("structure");
});
it("タブはファイルの次のタブ位置まで桁を進める", () => {
  expect(wrapMarkdownText("a\tbcd xyz", 10, [], 4)).toBe("a\tbcd\nxyz");
  expect(wrapMarkdownText("a\tbcd xyz", 10, [], 2)).toBe("a\tbcd xyz");
});
