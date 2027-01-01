import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { compareThreeTexts } from "./threeTextDiff.ts";

const content = fc.constantFrom("", "a", "b", " ", "Ω", "日本語", "🙂");
const terminatedLines = fc
  .array(content, { maxLength: 35 })
  .map((lines) => lines.map((line) => line + "\n"));
const textLines = fc
  .tuple(terminatedLines, fc.constantFrom("", "末尾", " "))
  .map(([lines, tail]) => (tail ? [...lines, tail] : lines));

const numberedLines = Array.from({ length: 1100 }, (_, index) => index + "\n");

test.prop([fc.tuple(textLines, textLines, textLines)], propertySettings(250))(
  "変更範囲が順序と内容を保ち、未変更部分と変更範囲から各候補を復元できる",
  (expected) => {
    expectCompleteComparison(expected);
  },
);

test.prop(
  [fc.tuple(terminatedLines, terminatedLines, terminatedLines)],
  propertySettings(30),
)(
  "長い共通部分の前後で行がずれても未変更部分と変更範囲から候補を復元できる",
  (sections) => {
    expectCompleteComparison([
      ["基準\n", ...sections[0], ...numberedLines, ...sections[1], "基準末尾"],
      [
        "候補A\n",
        ...sections[1],
        ...numberedLines,
        ...sections[2],
        "候補A末尾",
      ],
      [
        "候補B\n",
        ...sections[2],
        ...numberedLines,
        ...sections[0],
        "候補B末尾",
      ],
    ]);
  },
);

const smallAdditions = fc
  .array(content, { minLength: 1, maxLength: 4 })
  .map((lines) => lines.map((line) => "追加:" + line + "\n"));

test.prop(
  [fc.tuple(smallAdditions, smallAdditions, smallAdditions, smallAdditions)],
  propertySettings(40),
)(
  "長い反復部分の前後に少数の行を足しても追加した範囲だけを返す",
  (additions) => {
    const [beforeA, afterA, beforeB, afterB] = additions;
    const repeated = Array.from({ length: 1000 }, () => "共通\n");
    const result = expectCompleteComparison([
      repeated,
      [...beforeA, ...repeated, ...afterA],
      [...beforeB, ...repeated, ...afterB],
    ]);
    expect(result.changes.map(({ ranges }) => ranges[0])).toEqual([
      { start: 0, end: 0 },
      { start: repeated.length, end: repeated.length },
    ]);
  },
);

function expectCompleteComparison(expected: [string[], string[], string[]]) {
  const texts = expected.map((lines) => lines.join(""));
  const result = compareThreeTexts([texts[0], texts[1], texts[2]]);
  expect(result.lines).toEqual(expected);

  for (const candidate of [1, 2] as const) {
    const restored: string[] = [];
    let baseEnd = 0;
    let candidateEnd = 0;

    for (const { ranges } of result.changes) {
      const base = ranges[0];
      const variant = ranges[candidate];
      expect(base.start).toBeGreaterThanOrEqual(baseEnd);
      expect(variant.start).toBeGreaterThanOrEqual(candidateEnd);
      expect(base.end).toBeGreaterThanOrEqual(base.start);
      expect(variant.end).toBeGreaterThanOrEqual(variant.start);
      expect(base.end).toBeLessThanOrEqual(expected[0].length);
      expect(variant.end).toBeLessThanOrEqual(expected[candidate].length);
      const unchanged = expected[0].slice(baseEnd, base.start);
      expect(unchanged).toEqual(
        expected[candidate].slice(candidateEnd, variant.start),
      );
      restored.push(
        ...unchanged,
        ...expected[candidate].slice(variant.start, variant.end),
      );
      baseEnd = base.end;
      candidateEnd = variant.end;
    }
    restored.push(...expected[0].slice(baseEnd));
    expect(restored).toEqual(expected[candidate]);
  }

  for (const { ranges } of result.changes) {
    const slices = result.lines.map((lines, index) => {
      const { start, end } = ranges[index];
      return lines.slice(start, end).join("");
    });
    expect(new Set(slices).size).toBeGreaterThan(1);
  }
  return result;
}
