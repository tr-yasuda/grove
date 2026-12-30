import { expect, test } from "vitest";
import { inspectJavaValueFlow } from "../src/modules/java/java.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const compiler = jdkCompilerAvailable();
const options = { skip: !compiler, timeout: 35_000 };

test(
  "代入やキャストで包んだ短絡条件は、右辺を通った経路だけ真の分岐へ進む",
  options,
  async () => {
    for (const condition of [
      "captured = flag && ((amount = 2) > 0)",
      "(boolean) (flag && ((amount = 2) > 0))",
    ]) {
      const text = `class Example { int compute(boolean flag) {
      int amount = 1;
      boolean captured;
      if (${condition}) return amount;
      return 0;
    } }`;
      const offset = text.indexOf("return amount") + "return ".length;
      const result = await inspectJavaValueFlow("Example.java", {
        text,
        offset,
      });
      expect(result.kind).toBe("flow");
      if (result.kind !== "flow") throw Error(result.kind);
      const values = result.origins
        .filter((point) => point.kind === "literal")
        .map(({ start, end }) => text.slice(start, end));
      expect(values).toEqual(["2"]);
    }
  },
);

test(
  "Java の数値昇格による定数比較で、進まない分岐の代入を除く",
  options,
  async () => {
    const text = `class Example { int compute() {
    final long large = 9007199254740993L;
    int amount = 1;
    if (1 < 2) amount = 3;
    if (large > 9007199254740992.0) amount = 4;
    return amount;
  } }`;
    const offset = text.indexOf("return amount") + "return ".length;
    const result = await inspectJavaValueFlow("Example.java", { text, offset });
    expect(result.kind).toBe("flow");
    if (result.kind !== "flow") throw Error(result.kind);
    const values = result.origins
      .filter((point) => point.kind === "literal")
      .map(({ start, end }) => text.slice(start, end));
    expect(values).toEqual(["3"]);
  },
);

test(
  "条件内の一つの変数への代入から、到達できる両方の分岐の読み取りをたどる",
  options,
  async () => {
    const text = `class Example { void compute(boolean flag) {
    boolean captured;
    if (captured = flag) System.out.println(captured);
    else System.out.print(captured);
  } }`;
    const offset = text.indexOf("captured = flag");
    const result = await inspectJavaValueFlow("Example.java", { text, offset });
    expect(result.kind).toBe("flow");
    if (result.kind !== "flow") throw Error(result.kind);
    expect(result.uses.filter((point) => point.kind === "argument")).toEqual([
      {
        kind: "argument",
        start: text.indexOf("println(captured)") + "println(".length,
        end: text.indexOf("println(captured)") + "println(captured".length,
      },
      {
        kind: "argument",
        start: text.indexOf("print(captured)") + "print(".length,
        end: text.indexOf("print(captured)") + "print(captured".length,
      },
    ]);
  },
);

test(
  "条件内で false を代入したときは、その分岐で代入した値をたどる",
  options,
  async () => {
    const text = `class Example { void compute() {
    boolean captured;
    if (captured = false) return;
    System.out.println(captured);
  } }`;
    const result = await inspectJavaValueFlow("Example.java", {
      text,
      offset: text.indexOf("captured = false"),
    });
    expect(result.kind).toBe("flow");
    if (result.kind !== "flow") throw Error(result.kind);
    expect(
      result.uses
        .filter((point) => point.kind === "argument")
        .map(({ start, end }) => text.slice(start, end)),
    ).toEqual(["captured"]);
  },
);

test(
  "JDK の診断上限に達して対象の型エラーが分からないときは解析結果を返さない",
  options,
  async () => {
    const errors = Array.from(
      { length: 120 },
      (_, index) => `int invalid${index} = missing${index};`,
    ).join("\n");
    const text = `class Example {
    void earlier() { ${errors} }
    int compute() { int value = missing; return value; }
  }`;
    expect(
      await inspectJavaValueFlow("Example.java", {
        text,
        offset: text.indexOf("return value") + "return ".length,
      }),
    ).toEqual({ kind: "unresolved" });
  },
);

test(
  "条件内の三項演算子の結果に、反対の分岐のリテラルを含めない",
  options,
  async () => {
    const text = `class Example { boolean compute(boolean flag) {
    boolean captured;
    if (captured = flag ? true : false) return captured;
    return false;
  } }`;
    const result = await inspectJavaValueFlow("Example.java", {
      text,
      offset: text.indexOf("return captured") + 7,
    });
    expect(result.kind).toBe("flow");
    if (result.kind !== "flow") throw Error(result.kind);
    expect(
      result.origins
        .filter((point) => point.kind === "literal")
        .map(({ start, end }) => text.slice(start, end)),
    ).toEqual(["true"]);
  },
);

test(
  "boolean 定数との等値・不等値比較でも短絡条件で通った経路を保持する",
  options,
  async () => {
    for (const condition of [
      "(flag && ((amount = 2) > 0)) == true",
      "false != (flag && ((amount = 2) > 0))",
      "(flag && ((amount = 2) > 0)) == enabled",
      "Example.DISABLED != (flag && ((amount = 2) > 0))",
    ]) {
      const text = `class Example {
      static final boolean DISABLED = false;
      int compute(boolean flag) {
      final boolean enabled = true;
      int amount = 1;
      if (${condition}) return amount;
      return 0;
    } }`;
      const result = await inspectJavaValueFlow("Example.java", {
        text,
        offset: text.indexOf("return amount") + 7,
      });
      expect(result.kind).toBe("flow");
      if (result.kind !== "flow") throw Error(result.kind);
      expect(
        result.origins
          .filter((point) => point.kind === "literal")
          .map(({ start, end }) => text.slice(start, end)),
      ).toEqual(["2"]);
    }
  },
);
