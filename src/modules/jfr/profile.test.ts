import { expect, test } from "vitest";
import { readProfile } from "./profile.ts";

test("再帰したメソッドを経路内で1回と数え、スタックなしも分母とスレッドに含める", () => {
  const main = { name: "app.Task.run", descriptor: "()V" };
  const leaf = { name: "app.Task.work", descriptor: "(I)V" };
  const result = readProfile(
    [
      "GroveJfr/1",
      "M\tapp.Task.run\t()V",
      "M\tapp.Task.work\t(I)V",
      "S\t7\t0\t1,1,0",
      "S\t7\t0\t1,1,0",
      "S\t8\t1\t1,0",
      "S\t7\t0\t",
      "S\t\t1\t",
      "E\t2",
      "",
    ].join("\n"),
  );
  expect(result).toMatchObject({
    samples: 5,
    missingStacks: 2,
    truncatedStacks: 1,
    dataLossEvents: 2,
    methodCount: 2,
    pathCount: 2,
    threadCount: 3,
    methods: [
      { ...leaf, self: 3, inclusive: 3 },
      { ...main, self: 0, inclusive: 3 },
    ],
    paths: [
      { frames: [main, leaf, leaf], samples: 2, thread: "7", truncated: false },
      { frames: [main, leaf], samples: 1, thread: "8", truncated: true },
    ],
    threads: [
      { thread: "7", samples: 3 },
      { thread: "8", samples: 1 },
      { thread: null, samples: 1 },
    ],
  });
});

test("完了マーカーのない出力や未定義のフレームを成功扱いしない", () => {
  expect(readProfile("GroveJfr/1\nS\t7\t0\t\n")).toBe("invalid");
  expect(readProfile("GroveJfr/1\nS\t7\t0\t0\nE\t0\n")).toBe("invalid");
  expect(readProfile("GroveJfr/1\nE\t0\nE\t0\n")).toBe("invalid");
});
