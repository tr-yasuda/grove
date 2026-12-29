import { expect, test } from "vitest";
import { readProfile } from "./profile.ts";

test("再帰したメソッドを経路内で1回と数え、スタックなしも分母とスレッドに含める", () => {
  const main = { name: "app.Task.run", descriptor: "()V" };
  const leaf = { name: "app.Task.work", descriptor: "(I)V" };
  const result = readProfile(
    [
      "GroveJfr/3",
      "M\tapp.Task.run\t()V",
      "M\tapp.Task.work\t(I)V",
      "F\t1,1,0",
      "F\t1,0",
      "S\t7\t0\t0\t100\t",
      "S\t7\t0\t0\t100\t",
      "S\t8\t1\t1\t100\t",
      "S\t7\t0\t\t\t",
      "S\t\t1\t\t\t",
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

test("採取行の件数をクラスIDごとに保持して行0を数え、同じ経路やスレッドを分割しない", () => {
  const result = readProfile(
    [
      "GroveJfr/3",
      "M\tCaller.run\t()V",
      "M\tTask.work\t(I)V",
      "F\t1,0",
      "F\t0,1",
      "S\t7\t0\t0\t100\t17",
      "S\t7\t0\t0\t100\t17",
      "S\t7\t0\t0\t9007199254740993\t17",
      "S\t7\t0\t0\t100\t",
      "S\t7\t1\t0\t100\t18",
      "S\t8\t0\t0\t100\t18",
      "S\t7\t0\t1\t100\t0",
      "E\t0",
      "",
    ].join("\n"),
  );
  expect(result).toMatchObject({
    samples: 7,
    methodCount: 2,
    pathCount: 4,
    threadCount: 2,
    truncatedStacks: 1,
    paths: [
      { samples: 4, thread: "7", truncated: false },
      { samples: 1, thread: "7", truncated: true },
      { samples: 1, thread: "8", truncated: false },
      { samples: 1, thread: "7", truncated: false },
    ],
    threads: [
      { samples: 6, thread: "7" },
      { samples: 1, thread: "8" },
    ],
    methods: [
      {
        name: "Task.work",
        self: 6,
        inclusive: 7,
        lines: [
          { classId: "100", line: 17, samples: 2 },
          { classId: "100", line: 18, samples: 2 },
          { classId: "9007199254740993", line: 17, samples: 1 },
          { classId: "100", line: null, samples: 1 },
        ],
      },
      {
        name: "Caller.run",
        self: 1,
        inclusive: 7,
        lines: [{ classId: "100", line: 0, samples: 1 }],
      },
    ],
  });
});

test.each([
  ["クラス ID がない", "0\t\t17"],
  ["クラス ID が数字でない", "0\tclass\t17"],
  ["スタックのないサンプルにクラス ID がある", "\t100\t"],
  ["スタックのないサンプルに行番号がある", "\t\t17"],
  ["行番号が負数", "0\t100\t-1"],
  ["行番号が Java の int の範囲を超える", "0\t100\t2147483648"],
])("%s 場合は集計を公開しない", (_condition, fields) => {
  expect(
    readProfile(`GroveJfr/3\nM\twork\t()V\nF\t0\nS\t7\t0\t${fields}\nE\t0\n`),
  ).toBe("invalid");
});

test("完了マーカーのない出力や未定義のスタック参照を成功扱いしない", () => {
  expect(readProfile("GroveJfr/3\nS\t7\t0\t\t\t\n")).toBe("invalid");
  expect(readProfile("GroveJfr/3\nS\t7\t0\t0\t100\t\nE\t0\n")).toBe("invalid");
  expect(readProfile("GroveJfr/3\nE\t0\nE\t0\n")).toBe("invalid");
});

test.each([
  ["形式の識別子がない", "E\t0\n"],
  ["末尾が改行で終わらない", "GroveJfr/3\nE\t0"],
  ["メソッド宣言に記述子がない", "GroveJfr/3\nM\trun\nE\t0\n"],
  ["メソッド名が空", "GroveJfr/3\nM\t\t()V\nE\t0\n"],
  [
    "メソッド名に改行と同じ意味の文字がある",
    "GroveJfr/3\nM\ta\u2028b\t()V\nE\t0\n",
  ],
  ["記述子が512文字を超える", `GroveJfr/3\nM\trun\t${"x".repeat(513)}\nE\t0\n`],
  ["スレッドのIDが数値でない", "GroveJfr/3\nS\tworker\t0\t\t\t\nE\t0\n"],
  [
    "スタック欠落フラグが0と1のどちらでもない",
    "GroveJfr/3\nS\t1\t2\t\t\t\nE\t0\n",
  ],
  ["サンプルにスタック欄がない", "GroveJfr/3\nS\t1\t0\nE\t0\n"],
  ["スタックに空のフレームIDがある", "GroveJfr/3\nM\trun\t()V\nF\t0,\nE\t0\n"],
  [
    "スタックが未定義のメソッドを含む",
    "GroveJfr/3\nM\trun\t()V\nF\t0,1\nE\t0\n",
  ],
  [
    "同じフレーム列を複数回宣言する",
    "GroveJfr/3\nM\trun\t()V\nF\t0\nF\t0\nE\t0\n",
  ],
  [
    "スタック参照にフレーム列が入る",
    "GroveJfr/3\nM\trun\t()V\nF\t0\nS\t1\t0\t0,0\t100\t12\nE\t0\n",
  ],
  ["データ欠落件数に余分な列がある", "GroveJfr/3\nE\t0\t10\n"],
  ["データ欠落件数が負数", "GroveJfr/3\nE\t-1\n"],
  ["定義されていない行種別がある", "GroveJfr/3\nX\t0\nE\t0\n"],
])("%s出力は集計を公開しない", (_condition, output) => {
  expect(readProfile(output)).toBe("invalid");
});

test("64フレームを含むスタックを読み、65フレーム目のある記録を拒否する", () => {
  const stack = Array.from({ length: 64 }, () => "0").join(",");
  const input = "GroveJfr/3\nM\trun\t()V\nF\t";
  expect(
    readProfile(`${input}${stack}\nS\t7\t0\t0\t100\t\nE\t0\n`),
  ).toMatchObject({
    methods: [{ name: "run", descriptor: "()V", self: 1, inclusive: 1 }],
    paths: [
      {
        frames: Array.from({ length: 64 }, () =>
          expect.objectContaining({ name: "run", descriptor: "()V" }),
        ),
      },
    ],
  });
  expect(readProfile(`${input}${stack},0\nE\t0\n`)).toBe("invalid");
});

test("検索に使う全メソッドを返し、同率の先頭回数は経路内の件数で並べる", () => {
  const methods = Array.from(
    { length: 31 },
    (_value, id) => `M\twork${id}\t()V`,
  );
  const stacks = methods.map((_value, id) => `F\t${id},30`);
  const samples = [
    ...methods.map((_value, id) => `S\t${id}\t0\t${id}\t100\t`),
    "S\t30\t0\t30\t100\t",
  ];
  const profile = readProfile(
    ["GroveJfr/3", ...methods, ...stacks, ...samples, "E\t0", ""].join("\n"),
  );
  expect(profile).toMatchObject({
    samples: 32,
    methodCount: 31,
    pathCount: 31,
    threadCount: 31,
  });
  if (typeof profile === "string") throw Error(profile);
  expect(profile.methods.map((method) => method.name)).toEqual([
    "work30",
    ...Array.from({ length: 30 }, (_value, id) => `work${id}`),
  ]);
  expect(profile.methods[0]).toEqual({
    name: "work30",
    descriptor: "()V",
    self: 2,
    inclusive: 32,
    lines: [{ classId: "100", line: null, samples: 2 }],
  });
  expect(profile.paths).toHaveLength(30);
  expect(profile.paths[0]).toMatchObject({ thread: "30", samples: 2 });
  expect(profile.threads).toHaveLength(30);
  expect(profile.threads[0]).toEqual({ thread: "30", samples: 2 });

  expect(
    readProfile(
      "GroveJfr/3\nM\ta\t()V\nM\tb\t()V\nF\t0,1\nF\t1\nS\t0\t0\t0\t100\t\nS\t0\t0\t1\t100\t\nE\t0\n",
    ),
  ).toMatchObject({
    methods: [
      { name: "b", self: 1, inclusive: 2 },
      { name: "a", self: 1, inclusive: 1 },
    ],
  });
});

test.each([
  {
    name: "20,000種類のメソッド",
    max: 20_000,
    entries: (count: number) =>
      Array.from({ length: count }, (_value, id) => `M\twork${id}\t()V\n`).join(
        "",
      ),
    expected: { methodCount: 20_000 },
  },
  {
    name: "20,000種類のスタック",
    max: 20_000,
    entries: (count: number) =>
      "M\ta\t()V\nM\tb\t()V\n" +
      Array.from(
        { length: count },
        (_value, id) => `F\t${[...id.toString(2)].join(",")}\n`,
      ).join(""),
    expected: { methodCount: 2 },
  },
  {
    name: "20,000種類の呼び出し経路",
    max: 20_000,
    entries: (count: number) =>
      "M\twork\t()V\nF\t0\n" +
      Array.from(
        { length: count },
        (_value, id) => `S\t${id}\t0\t0\t100\t\n`,
      ).join(""),
    expected: { pathCount: 20_000 },
  },
  {
    name: "100,000件のサンプル",
    max: 100_000,
    entries: (count: number) => "S\t\t0\t\t\t\n".repeat(count),
    expected: { samples: 100_000, missingStacks: 100_000 },
  },
])(
  "$name を読み取れるが上限を超えた記録の途中結果は公開しない",
  ({ max, entries, expected }) => {
    expect(readProfile(`GroveJfr/3\n${entries(max)}E\t0\n`)).toMatchObject(
      expected,
    );
    expect(readProfile(`GroveJfr/3\n${entries(max + 1)}E\t0\n`)).toBe("limit");
  },
);
