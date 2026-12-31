import { afterEach, expect, it, vi } from "vitest";
import type { HeadingRequest } from "./markdownHeadingLevel.worker.ts";

function testWorker() {
  const worker: {
    postMessage: ReturnType<typeof vi.fn>;
    onmessage?: (event: { data: HeadingRequest }) => void;
  } = { postMessage: vi.fn() };
  vi.stubGlobal("self", worker);
  return worker;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("指定した行を見出し3にする編集範囲と置換内容を返す", async () => {
  const worker = testWorker();
  await import("./markdownHeadingLevel.worker.ts");

  worker.onmessage?.({
    data: { text: "前の段落\n\n本文\n\n次の段落", first: 3, last: 3, level: 3 },
  });

  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
    plan: {
      first: 3,
      last: 3,
      before: "本文",
      after: "### 本文",
      previousLevel: 0,
    },
  });
});

it("本文にするとリストになる見出しは構造エラーを返す", async () => {
  const worker = testWorker();
  await import("./markdownHeadingLevel.worker.ts");

  worker.onmessage?.({
    data: { text: "## - 項目", first: 1, last: 1, level: 0 },
  });

  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
    issue: "structure",
  });
});

it("原稿内の表が解析上限を超えたら表の上限エラーを返す", async () => {
  const worker = testWorker();
  await import("./markdownHeadingLevel.worker.ts");
  const table = [
    "a|".repeat(101),
    "-|".repeat(101),
    ...Array<string>(100).fill("b|"),
  ].join("\n");

  worker.onmessage?.({
    data: { text: "本文\n\n" + table, first: 1, last: 1, level: 3 },
  });

  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
    issue: "table",
  });
});
