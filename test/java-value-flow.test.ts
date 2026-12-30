import { expect, test } from "vitest";
import { JavaValueFlowChecks } from "../src/modules/java/javaValueFlowChecks.ts";
import { inspectJavaValueFlow } from "../src/modules/java/java.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const compiler = jdkCompilerAvailable();
const options = { skip: !compiler, timeout: 35_000 };

async function trace(text: string, marked: string, nameOffset = 0) {
  const offset = text.indexOf(marked) + nameOffset;
  expect(text).toContain(marked);
  const result = await inspectJavaValueFlow("Example.java", { text, offset });
  if (result.kind !== "flow") throw Error(result.kind);
  const rows = (points: typeof result.origins) =>
    points.map(({ kind, start, end }) => [kind, text.slice(start, end)]);
  return {
    target: text.slice(result.target.start, result.target.end),
    origins: rows(result.origins),
    uses: rows(result.uses),
  };
}

test(
  "分岐で上書きされた初期値と途中で戻る分岐を、後続の使用先に含めない",
  options,
  async () => {
    const text = `class Example {
    int sample(boolean flag, int outside) {
      int amount = outside;
      if (flag) {
        amount = 3;
        return amount;
      } else {
        amount = 5;
      }
      int total = amount + 1;
      return total;
    }
  }`;
    expect(await trace(text, "amount + 1")).toEqual({
      target: "amount",
      origins: [
        ["write", "amount = 5"],
        ["literal", "5"],
      ],
      uses: [
        ["write", "total = amount + 1"],
        ["return", "return total;"],
        ["read", "total"],
      ],
    });
  },
);

test(
  "同名の別宣言を混ぜず、分岐後に到達する二つの代入を返す",
  options,
  async () => {
    const text = `class Example {
    int sample(boolean flag) {
      int total;
      { int amount = 1; total = amount; }
      { int amount = 2; if (flag) total = amount; }
      return total;
    }
  }`;
    expect((await trace(text, "amount = 1")).uses).toEqual([
      ["write", "total = amount"],
      ["read", "amount"],
      ["return", "return total;"],
      ["read", "total"],
    ]);
    expect((await trace(text, "return total", 7)).origins).toEqual([
      ["write", "amount = 1"],
      ["literal", "1"],
      ["write", "total = amount"],
      ["read", "amount"],
      ["write", "amount = 2"],
      ["literal", "2"],
      ["write", "total = amount"],
      ["read", "amount"],
    ]);
  },
);

test(
  "短絡で右辺を通った場合に限り、真の分岐へ代入が到達する",
  options,
  async () => {
    const text = `class Example {
    int sample(boolean flag) {
      int amount = 1;
      if (flag && ((amount = 2) > 0)) return amount;
      return amount + 10;
    }
  }`;
    expect((await trace(text, "return amount;", 7)).origins).toEqual([
      ["write", "amount = 2"],
      ["literal", "2"],
    ]);
    expect((await trace(text, "amount + 10")).origins).toEqual([
      ["write", "amount = 1"],
      ["literal", "1"],
      ["write", "amount = 2"],
      ["literal", "2"],
    ]);
  },
);

test(
  "後置増分を含む式が保持した値と、増分後の読み取りを区別する",
  options,
  async () => {
    const text = `class Example {
    int sample(int input) {
      int amount = input;
      int previous = amount++;
      int current = amount;
      consume(previous);
      return current;
    }
    void consume(int value) {}
  }`;
    const previous = await trace(text, "previous =");
    expect(previous.origins).toEqual([
      ["parameter", "input"],
      ["write", "amount = input"],
      ["read", "input"],
      ["read", "amount"],
    ]);
    expect(previous.uses).toEqual([
      ["argument", "previous"],
      ["read", "previous"],
    ]);
    expect((await trace(text, "current =")).origins).toContainEqual([
      "write",
      "amount++",
    ]);
  },
);

test(
  "ループ内の読み取りへ前の周回と初期値が到達し、break 後に最終値を読める",
  options,
  async () => {
    const text = `class Example {
    int sample(int input, boolean keepGoing) {
      int total = input;
      while (keepGoing) {
        int before = total;
        total += 7;
        if (before > 0) continue;
        break;
      }
      return total;
    }
  }`;
    const result = await trace(text, "before =");
    expect(result.origins).toEqual([
      ["parameter", "input"],
      ["write", "total = input"],
      ["read", "input"],
      ["read", "total"],
      ["read", "total"],
      ["write", "total += 7"],
      ["literal", "7"],
    ]);
    expect(result.uses).toEqual([
      ["condition", "(before > 0)"],
      ["read", "before"],
    ]);
    expect((await trace(text, "total +=")).uses).toContainEqual([
      "return",
      "return total;",
    ]);
  },
);

test(
  "Unicode エスケープの宣言から、CRLF と補助文字を含む元の本文の位置を返す",
  options,
  async () => {
    const escaped = String.raw`\u0061mount`;
    const text = [
      "class Example {",
      "  int sample(int input) {",
      '    String label = "🌱";',
      `    int other = 9, ${escaped} = input;`,
      "    return amount;",
      "  }",
      "}",
    ].join("\r\n");
    expect(await trace(text, escaped, 2)).toEqual({
      target: escaped,
      origins: [
        ["parameter", "input"],
        ["read", "input"],
      ],
      uses: [
        ["return", "return amount;"],
        ["read", "amount"],
      ],
    });
  },
);

test("呼び出しの引数と戻り値を別々の境界として返す", options, async () => {
  const text = `class Example {
    int sample(int input) {
      int amount = transform(input);
      return amount;
    }
    int transform(int value) { return value + 1; }
  }`;
  expect((await trace(text, "input)")).uses).toEqual([
    ["argument", "input"],
    ["read", "input"],
  ]);
  expect((await trace(text, "amount =")).origins).toEqual([
    ["external", "transform(input)"],
  ]);
});

test(
  "対象がない場合と、本文や解析範囲に問題がある場合を区別する",
  options,
  async () => {
    for (const [marked, source, kind] of [
      ["amount", "int amount = 1;", "selection"],
      [
        "amount",
        "int sample() { int amount = ; return amount; }",
        "source-syntax",
      ],
      [
        "amount",
        "int sample() { int amount = unknown(); return amount; }",
        "unresolved",
      ],
      [
        "amount",
        "int sample() { try { int amount = 1; return amount; } finally {} }",
        "unsupported",
      ],
      ["amount", "int sample() { int amount; return 0; }", "uninitialized"],
      [
        "amount",
        "int sample() { if (false) { int amount = 1; return amount; } return 0; }",
        "unreachable",
      ],
    ]) {
      const text = `class Example { ${source} }`;
      expect(
        await inspectJavaValueFlow("Example.java", {
          text,
          offset: text.indexOf(marked) + 1,
        }),
      ).toEqual({ kind });
    }
  },
);

test(
  "再代入で消えた値と実行されない分岐の代入を戻り値に含めない",
  options,
  async () => {
    const text = `class Example {
    int sample() {
      int amount = 1;
      amount = 2;
      if (false) amount = 3;
      return amount;
    }
  }`;
    expect((await trace(text, "return amount", 7)).origins).toEqual([
      ["write", "amount = 2"],
      ["literal", "2"],
    ]);
  },
);

test(
  "実行されない分岐に多数の宣言があっても、戻り値に届く代入を追える",
  options,
  async () => {
    const declarations = Array.from(
      { length: 600 },
      (_, index) => `int unused${index} = 0;`,
    ).join("\n");
    const text = `class Example {
    int sample() {
      int amount = 1;
      if (false) { ${declarations} }
      return amount;
    }
  }`;
    expect((await trace(text, "return amount", 7)).origins).toEqual([
      ["write", "amount = 1"],
      ["literal", "1"],
    ]);
  },
);

test(
  "実行中の値の解析だけを取り消し、終了後は新しい要求を開始しない",
  options,
  async () => {
    const checks = new JavaValueFlowChecks();
    const { javaValueFlow, cancelJavaValueFlow } = checks.api;
    const text = "class Example { int f(int x) { return x; } }";
    const query = { text, offset: text.indexOf("x;") };
    const inspect = (id: string) => javaValueFlow(id, "Example.java", query);
    const first = inspect("first");
    cancelJavaValueFlow("first");
    expect(await first).toEqual({ kind: "cancelled" });
    const next = inspect("next");
    cancelJavaValueFlow("first");
    expect(await inspect("other")).toEqual({ kind: "busy" });
    expect((await next).kind).toBe("flow");
    const last = inspect("last");
    checks.cancelAll();
    await checks.shutdown();
    expect(await last).toEqual({ kind: "cancelled" });
    expect(await inspect("later")).toEqual({ kind: "cancelled" });
  },
);
