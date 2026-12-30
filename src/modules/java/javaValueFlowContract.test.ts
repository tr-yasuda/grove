import { expect, test } from "vitest";
import {
  javaValueFlowQuery,
  readJavaValueFlow,
} from "./javaValueFlowContract.ts";

const query = { text: "int 代金 = 5; return 代金;", offset: 5 };
const header = "flow\n4\t6\n";

test("解析位置は本文の先頭から末尾まで指定できる", () => {
  for (const offset of [0, query.text.length])
    expect(javaValueFlowQuery.parse({ ...query, offset }).offset).toBe(offset);
  for (const offset of [-1, 0.5, query.text.length + 1])
    expect(javaValueFlowQuery.safeParse({ ...query, offset }).success).toBe(
      false,
    );
});

test("名前の直後からも出どころと使用先へ移動できる", () => {
  expect(
    readJavaValueFlow(
      "flow\r\n4\t6\r\nfrom\tliteral\t9\t10\r\nto\tread\t19\t21\r\n",
      { ...query, offset: 6 },
    ),
  ).toEqual({
    kind: "flow",
    target: { start: 4, end: 6 },
    origins: [{ kind: "literal", start: 9, end: 10 }],
    uses: [{ kind: "read", start: 19, end: 21 }],
  });
  expect(query.text.slice(19, 21)).toBe("代金");
  expect(readJavaValueFlow("unreachable\n", query)).toEqual({
    kind: "unreachable",
  });
});

test.each([
  "unknown\n",
  "limit\n4\t6",
  "flow",
  "flow\n4",
  "flow\n4\t6\textra",
  "flow\n2\t4",
  "flow\n6\t8",
  "flow\n5\t5",
  "flow\n6\t4",
  header + "to\tread\t1",
  header + "from\tread\t1\t23",
  header + "to\tread\t-1\t3",
  header + "to\tread\t1\t2.5",
  header + "from\tother\t1\t3",
  header + "via\tread\t1\t3",
])("不完全な応答や異なる位置の候補を破棄する（%#）", (output) => {
  expect(() => readJavaValueFlow(output, query)).toThrow(
    "解析結果を読み取れません",
  );
});

test("出どころと使用先の上限はそれぞれ200件で、超過時は部分結果を返さない", () => {
  const text = "x".repeat(400);
  const source = { text, offset: 4 };
  const rows = (direction: string, start: number) =>
    Array.from(
      { length: 200 },
      (_, i) => [direction, "read", start + i, start + i + 1].join("\t") + "\n",
    ).join("");
  const from = rows("from", 0);
  const to = rows("to", 200);
  const result = readJavaValueFlow(header + from + to, source);
  if (result.kind !== "flow") throw Error(result.kind);
  expect(result.uses.at(-1)).toEqual({ kind: "read", start: 399, end: 400 });
  expect(result.origins).toHaveLength(200);
  for (const output of [
    from + "from\tread\t201\t202",
    to + "to\tread\t1\t2",
    from + to + "to\tread\t1\t2",
  ])
    expect(() => readJavaValueFlow(header + output, source)).toThrow(
      "解析結果を読み取れません",
    );
});
