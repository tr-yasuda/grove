import { expect, test } from "vitest";
import { readJavaCodePattern } from "./javaCodePatternContract.ts";

const text = "start() + next()";
const query = { text, pattern: "$value$" };
const replace = {
  ...query,
  replace: {
    expression: "call()",
    ranges: [
      { start: 10, end: 16 },
      { start: 0, end: 7 },
    ],
  },
};
const first = "0\t7\taW5mb3JtKCk=";
const second = "10\t16\tdXBkYXRlKCk=";

test("検索結果は UTF-16 範囲だけを受理し、上限の有無を伝える", () => {
  expect(readJavaCodePattern("limited\r\n0\t7\r\n", query)).toEqual({
    kind: "matches",
    limited: true,
    matches: [{ start: 0, end: 7 }],
  });
  expect(readJavaCodePattern("matches\n", query)).toEqual({
    kind: "matches",
    limited: false,
    matches: [],
  });
  expect(readJavaCodePattern("source-syntax\n", query)).toEqual({
    kind: "source-syntax",
  });
  for (const invalid of [
    "source-syntax\nbody",
    "unknown",
    "matches\n0\t0",
    "matches\n0\t17",
    "matches\na\t7",
    `matches\n${"0\t7\n".repeat(101)}`,
    "preview\n",
  ]) {
    expect(() => readJavaCodePattern(invalid, query)).toThrow(/読み取れません/);
  }
});

test("差分の範囲が送信した選択と一致する場合だけ本文へ渡す", () => {
  expect(
    readJavaCodePattern(`preview\n${first}\n${second}\n`, replace),
  ).toEqual({
    kind: "preview",
    edits: [
      { start: 0, end: 7, text: "inform()" },
      { start: 10, end: 16, text: "update()" },
    ],
  });
  for (const invalid of [
    "matches\n0\t7",
    "preview\n",
    `preview\n${second}\n${first}`,
    `preview\n0\t8\taW5mb3JtKCk=\n${second}`,
    `preview\n0\t7\t*\n${second}`,
    `preview\n0\t7\tQ\n${second}`,
    `preview\n${first}\n0\t7\taW5mb3JtKCk=`,
  ])
    expect(() => readJavaCodePattern(invalid, replace)).toThrow(
      /読み取れません/,
    );
});
