import { afterEach, expect, test, vi } from "vitest";
import type { ValidationRequest, ValidationResult } from "./validate.worker.ts";
import { checkDocument } from "./validate.ts";

vi.mock("./validate.ts", { spy: true });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function startWorker() {
  const worker = {
    onmessage: undefined as
      | ((event: MessageEvent<ValidationRequest>) => void)
      | undefined,
    postMessage: vi.fn<(reply: ValidationResult) => void>(),
  };
  vi.stubGlobal("self", worker);
  await import("./validate.worker.ts");
  return (data: ValidationRequest) => {
    worker.postMessage.mockClear();
    worker.onmessage?.(new MessageEvent("message", { data }));
    expect(worker.postMessage).toHaveBeenCalledOnce();
    return worker.postMessage.mock.lastCall?.[0];
  };
}

test("YAML の診断を先頭100件に制限して要求の版と一緒に返す", async () => {
  const send = await startWorker();
  const result = send({
    path: "workflow.yaml",
    text: "step: run\n".repeat(102),
    version: 37,
  });
  expect(result?.version).toBe(37);
  expect(result?.issues).toHaveLength(100);
  expect(result?.issues.map((issue) => issue.line)).toEqual(
    Array.from({ length: 100 }, (_, index) => index + 2),
  );
});

test("解析例外を要求の版の診断に変換し、次の XML を検査できる", async () => {
  const send = await startWorker();
  const path = "web.xml";
  vi.mocked(checkDocument).mockImplementationOnce(() => {
    throw Error("parser failed");
  });
  expect(send({ path, text: "<web-app/>", version: 8 })).toEqual({
    version: 8,
    issues: [{ line: 1, column: 1, message: "Error: parser failed" }],
  });
  expect(send({ path, text: "<web-app></other>", version: 9 })).toMatchObject({
    version: 9,
    issues: [{ line: 1, message: expect.stringContaining("web-app") }],
  });
  expect(send({ path, text: "<web-app/>", version: 10 })).toEqual({
    version: 10,
    issues: [],
  });
});

test("編集中の JSON5 の最初の構文エラーを返し、修正すると消える", async () => {
  const send = await startWorker();
  const path = "設定.JSON5";
  const invalid = "{\n  // 設定\n  title: '店頭',\n  count: @,\n  ratio: @,\n}";
  expect(send({ path, text: invalid, version: 21 })).toEqual({
    version: 21,
    issues: [
      {
        line: 4,
        column: 10,
        endColumn: 11,
        message: expect.stringContaining("JSON5"),
      },
    ],
  });
  expect(
    send({
      path,
      text: invalid
        .replace("count: @", "count: 0x10")
        .replace("ratio: @", "ratio: +.5"),
      version: 22,
    }),
  ).toEqual({ version: 22, issues: [] });
});
