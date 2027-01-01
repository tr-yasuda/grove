import { expect, it } from "vitest";
import { markdownFillParagraph } from "./markdownFillParagraph.ts";

it("見出しを本文の段落として折り返さない", () => {
  expect(() =>
    markdownFillParagraph("短い本文\n\n# A long heading to preserve\n", 3, 10),
  ).toThrow("structure");
});

it("カーソルがある本文段落だけを CRLF 文書で折り返す", () => {
  expect(
    markdownFillParagraph(
      "最初の段落\r\n\r\none two three\r\nfour five six\r\n\r\n最後の段落\r\n",
      4,
      10,
    ),
  ).toEqual({
    first: 3,
    last: 4,
    before: "one two three\nfour five six",
    after: "one two\nthree four\nfive six",
  });
});

it("折り返し位置で本文が GFM の表になる場合は編集を返さない", () => {
  expect(() => markdownFillParagraph("aaaa | bbb :--|---", 1, 10)).toThrow(
    "structure",
  );
});

it("行頭の字下げ、行内の参照リンクとコード、明示改行を保つ", () => {
  const paragraph =
    "  First words [linked words][ref] and `inline code phrase` here.  \n" +
    " Then there are other words.";
  const { after } = markdownFillParagraph(
    `${paragraph}\n\n[ref]: /guide "Title Here"\n`,
    1,
    18,
  );
  expect(after.startsWith("  First")).toBe(true);
  expect(after).toContain("[linked words][ref]");
  expect(after).toContain("`inline code phrase`");
  expect(after).toContain("here.  \n Then");
  expect(after).not.toBe(paragraph);
});

it("TOML の直後でも本文だけを折り返す", () => {
  const source =
    '+++\ntitle = "The title of the document"\n+++\nBody text to wrap';
  expect(markdownFillParagraph(source, 4, 10)).toEqual({
    first: 4,
    last: 4,
    before: "Body text to wrap",
    after: "Body text\nto wrap",
  });
});

it("水平線に挟まれた本文を文書の設定欄と誤認しない", () => {
  expect(
    markdownFillParagraph("---\n\none two three\n\n---", 3, 10).after,
  ).toBe("one two\nthree");
});
it.each(["\n", "\r\n"])("設定内の文字列を段落として編集しない（%#）", (eol) => {
  expect(() =>
    markdownFillParagraph(
      ["---", "title: one two three", "---", "本文"].join(eol),
      2,
      10,
    ),
  ).toThrow("structure");
});
it("タグを含む段落に新しい改行を入れない", () => {
  expect(() =>
    markdownFillParagraph("before <span>one two three</span>", 1, 10),
  ).toThrow("structure");
});

it.each(["#129", "[draft]", "=value"])(
  "本文中の %s を次行に送って戻せる",
  (word) => {
    const text = "longtext " + word;
    const wrapped = "longtext\n" + word;
    expect(markdownFillParagraph(text, 1, 10).after).toBe(wrapped);
    expect(markdownFillParagraph(wrapped, 2, 240).after).toBe(text);
  },
);
it("本文が YAML の設定欄に変わる改行の結合を拒否する", () => {
  const source =
    "---\n\nA longer\nterm: This is a definition.\n\n---\n\n# Heading";
  expect(() => markdownFillParagraph(source, 3, 80)).toThrow("structure");
});
it.each(["**gamma**", "__gamma__", "***word***"])(
  "本文中の %s の直前では改行し、装飾は分割しない",
  (word) => {
    expect(markdownFillParagraph("alpha beta " + word, 1, 10).after).toBe(
      "alpha beta\n" + word,
    );
    expect(markdownFillParagraph("alpha beta\n" + word, 2, 40).after).toBe(
      "alpha beta " + word,
    );
  },
);
it.each(["***", "___", "---"])(
  "水平線になる %s の直前には改行を加えない",
  (rule) => {
    expect(markdownFillParagraph("alpha beta " + rule, 1, 10).after).toBe(
      "alpha\nbeta " + rule,
    );
  },
);
