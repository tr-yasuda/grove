import { expect, test } from "vitest";
import { z } from "zod";
import { quintLines } from "../../../specs/quintCli.ts";
import {
  advanceJavaRun,
  javaEvents,
  javaExceptionMatches,
  javaPhases,
  javaRunOptions,
} from "./runContract.ts";

test("実行とデバッグで許可する停止条件を分け、引数の上限をUTF-8のバイト数で検査する", () => {
  const plain = {
    mode: "run",
    args: [],
    breakpoints: [],
    version: "a".repeat(64),
  };
  const largestArgument = "🌱".repeat(8191) + "abc";
  expect(
    javaRunOptions.parse({
      ...plain,
      args: [largestArgument],
      exceptionStop: "off",
    }),
  ).toEqual({ ...plain, args: [largestArgument], exceptionStop: "off" });
  expect(
    javaRunOptions.safeParse({
      ...plain,
      mode: "debug",
      breakpoints: [1, 8_388_608],
      exceptionStop: "all",
    }).success,
  ).toBe(true);
  for (const invalid of [
    { args: [largestArgument, ""] },
    { args: ["nul\0byte"] },
    { args: ["\ud800"] },
    { args: Array.from({ length: 101 }, () => "") },
    { breakpoints: [1] },
    { exceptionStop: "caught" },
    { version: "not-a-saved-version" },
    { mode: "debug", breakpoints: [0] },
    { mode: "debug", breakpoints: [8_388_609] },
  ])
    expect(
      javaRunOptions.safeParse({ ...plain, ...invalid }).success,
      JSON.stringify(invalid),
    ).toBe(false);
});

test("選択した捕捉の有無に合う例外だけで停止する", () => {
  for (const [mode, caught, uncaught] of [
    [undefined, false, false],
    ["off", false, false],
    ["caught", true, false],
    ["uncaught", false, true],
    ["all", true, true],
  ] as const) {
    expect(javaExceptionMatches(mode, true)).toBe(caught);
    expect(javaExceptionMatches(mode, false)).toBe(uncaught);
  }
});

test(
  "起動確認・停止点・停止後の解放がQuintの遷移表と一致する",
  { timeout: 15_000 },
  () => {
    const rows = quintLines("specs/JavaRun.qnt::JavaRun", "transitionMatrix");
    const phase = z
      .int()
      .min(0)
      .max(javaPhases.length - 1);
    const eventIndex = z
      .int()
      .min(0)
      .max(javaEvents.length - 1);
    const flag = z.int().min(0).max(1);
    const matrix = z
      .array(z.tuple([phase, eventIndex, flag, flag, phase]))
      .parse(JSON.parse(rows.join("\n")));
    expect(matrix).toHaveLength(javaPhases.length * javaEvents.length * 4);
    const inputs = new Set(matrix.map((row) => row.slice(0, 4).join(",")));
    expect(inputs.size).toBe(matrix.length);
    for (const [from, event, current, valid, to] of matrix) {
      expect(
        advanceJavaRun(
          javaPhases[from],
          javaEvents[event],
          current === 1,
          valid === 1,
        ),
        JSON.stringify([javaPhases[from], javaEvents[event], current, valid]),
      ).toBe(javaPhases[to]);
    }
  },
);
