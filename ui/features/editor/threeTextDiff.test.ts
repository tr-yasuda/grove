import { expect, it } from "vitest";
import { compareThreeTexts } from "./threeTextDiff.ts";

it("範囲が重なる2つの変更を一箇所で比較できる", () => {
  const result = compareThreeTexts([
    "a\nb\nc\nd\ne\nf",
    "a\nBC\nd\ne\nf",
    "a\nb\nCDE\nf",
  ]);

  expect(result.changes).toEqual([
    {
      ranges: [
        { start: 1, end: 5 },
        { start: 1, end: 4 },
        { start: 1, end: 3 },
      ],
    },
  ]);
});

it("先頭の追加と離れた変更を分けて各本文の行に対応付ける", () => {
  const result = compareThreeTexts([
    "a\nb\nc\nd\ne",
    "HEAD\na\nB\nc\nd\nE",
    "a\nb\nc\nD\ne",
  ]);

  expect(result.changes).toEqual([
    {
      ranges: [
        { start: 0, end: 0 },
        { start: 0, end: 1 },
        { start: 0, end: 0 },
      ],
    },
    {
      ranges: [
        { start: 1, end: 2 },
        { start: 2, end: 3 },
        { start: 1, end: 2 },
      ],
    },
    {
      ranges: [
        { start: 3, end: 5 },
        { start: 4, end: 6 },
        { start: 3, end: 5 },
      ],
    },
  ]);
});

it("空本文、空行、末尾の改行有無を区別する", () => {
  const result = compareThreeTexts(["", "\n", "\n末尾"]);
  expect(result.lines).toEqual([[], ["\n"], ["\n", "末尾"]]);
  expect(result.changes).toEqual([
    {
      ranges: [
        { start: 0, end: 0 },
        { start: 0, end: 1 },
        { start: 0, end: 2 },
      ],
    },
  ]);
  expect(compareThreeTexts(["x", "x\n", "x"]).changes).toEqual([
    {
      ranges: [
        { start: 0, end: 1 },
        { start: 0, end: 1 },
        { start: 0, end: 1 },
      ],
    },
  ]);
});

it("離れた2箇所の差分を含む長い本文は共通行を使って比較できる", () => {
  const lines = Array.from(
    { length: 5000 },
    (_, index) => String(index) + "\n",
  );
  const base = lines.join("");
  const candidate = "first\n" + lines.slice(1, -1).join("") + "last\n";

  expect(compareThreeTexts([base, candidate, base]).changes).toEqual([
    {
      ranges: [
        { start: 0, end: 1 },
        { start: 0, end: 1 },
        { start: 0, end: 1 },
      ],
    },
    {
      ranges: [
        { start: 4999, end: 5000 },
        { start: 4999, end: 5000 },
        { start: 4999, end: 5000 },
      ],
    },
  ]);
});

it("繰り返しの多い本文で移動した一意の行だけを追加・削除として示す", () => {
  const repeated = "common\n".repeat(999);
  const base = repeated + "moved\n";
  const candidate = "moved\n" + repeated;

  expect(compareThreeTexts([base, candidate, base]).changes).toEqual([
    {
      ranges: [
        { start: 0, end: 0 },
        { start: 0, end: 1 },
        { start: 0, end: 0 },
      ],
    },
    {
      ranges: [
        { start: 999, end: 1000 },
        { start: 1000, end: 1000 },
        { start: 999, end: 1000 },
      ],
    },
  ]);
});

it("対応する行の候補が多すぎるときは部分結果を返さない", () => {
  const repeated = "repeat\n".repeat(2500);
  const base = "start\n".repeat(100) + repeated + "end\n".repeat(100);
  const candidate = "first\n".repeat(100) + repeated + "last\n".repeat(100);

  expect(() => compareThreeTexts([base, candidate, base])).toThrow(RangeError);
});

it("共通行がない長い本文を両側の全範囲として比較する", () => {
  const base = "before\n".repeat(100_000);
  const candidate = "after\n".repeat(50_000);

  expect(compareThreeTexts([base, candidate, base]).changes).toEqual([
    {
      ranges: [
        { start: 0, end: 100_000 },
        { start: 0, end: 50_000 },
        { start: 0, end: 100_000 },
      ],
    },
  ]);
});

it("行数上限を超えた入力は拒否する", () => {
  expect(() => compareThreeTexts(["\n".repeat(100_001), "", ""])).toThrow(
    RangeError,
  );
});

it("先行する追加と削除で候補の行番号がずれても次の挿入箇所を対応付ける", () => {
  const { changes } = compareThreeTexts([
    "start\na\nb\nend\n",
    "A\nstart\na\nX\nb\nend\n",
    "a\nX\nb\nend\n",
  ]);
  expect(changes[1].ranges).toEqual([
    { start: 2, end: 2 },
    { start: 3, end: 4 },
    { start: 1, end: 2 },
  ]);
});
