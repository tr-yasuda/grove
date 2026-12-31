// @vitest-environment jsdom
import { expect, it } from "vitest";
import katex from "katex";
import { readMathMarkup } from "./mathMarkup.ts";

function formula(source: string) {
  return katex
    .renderToString(source, {
      output: "mathml",
      displayMode: true,
      trust: false,
    })
    .replace(/^<span class="katex">|<\/span>$/g, "");
}

it("日本語を含む数式の分数と平方根を表示し、TeX 注釈が本文に重複しない", () => {
  const tex = String.raw`\text{長さ}=\frac{\sqrt{2}}{2}`;
  const math = readMathMarkup(formula(tex));
  expect(math?.namespaceURI).toBe("http://www.w3.org/1998/Math/MathML");
  expect(math?.querySelector("mfrac msqrt")?.textContent).toBe("2");
  expect(math?.querySelector("mtext")?.textContent).toBe("長さ");
  expect(math?.getAttribute("display")).toBe("block");
  expect(math?.textContent).not.toContain(tex);
});

it.each([String.raw`\cancel{x}`, String.raw`\boxed{1}`])(
  "Chromium で意味が欠ける %s は原文を残す",
  (tex) => {
    expect(readMathMarkup(formula(tex))).toBeUndefined();
  },
);

it.each([
  '<mi onclick="anything()">x</mi>',
  '<a href="https://example.invalid">a</a>',
  '<mi style="display:none">x</mi>',
  "<annotation-xml><div>text</div></annotation-xml>",
  '<mi xmlns="http://www.w3.org/1999/xhtml">x</mi>',
  "<mi>",
])("数式の外の要素や未許可の属性を含む断片を挿入しない（%s）", (part) => {
  expect(
    readMathMarkup(formula("x").replace("<mi>x</mi>", part)),
  ).toBeUndefined();
});

it.each([String.raw`\mathbb{R}`, String.raw`\mathbf{v}`])(
  "数学用の文字種を通常の変数に変えず原文を残す（%s）",
  (source) => {
    expect(readMathMarkup(formula(source))).toBeUndefined();
  },
);

it.each([
  "<span/>",
  '<math xmlns="http://www.w3.org/1998/Math/MathML"><!-- X --></math>',
  '<math xmlns="http://www.w3.org/1998/Math/MathML"><?x y?></math>',
])("MathML 以外の構文を含む出力は使わない（%s）", (source) => {
  expect(readMathMarkup(source)).toBeUndefined();
});
