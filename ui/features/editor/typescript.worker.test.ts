import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";

const path = "file:///View.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("TypeScript Worker は同期した未保存の本文から宣言と JSX を読み直す", async () => {
  type Reply = { seq: string; res: unknown; err?: { message: string } };
  const worker = globalThis as typeof globalThis & {
    onmessage: (event: MessageEvent) => void;
  };
  vi.stubGlobal("self", worker);
  vi.stubGlobal("onmessage", undefined);
  await import("./typescript.worker.ts");
  const postMessage = vi.fn<(reply: Reply) => void>();
  vi.stubGlobal("postMessage", postMessage);

  worker.onmessage(new MessageEvent("message"));
  worker.onmessage(
    new MessageEvent("message", {
      data: { compilerOptions: { jsx: 1 }, extraLibs: {} },
    }),
  );

  // Monaco 0.58 は言語サービスのメソッドへの要求を $fmr 経由で受け付ける。
  let sequence = 0;
  async function request(method: string, ...args: unknown[]) {
    const req = String(++sequence);
    const reply = deferred<Reply>();
    postMessage.mockImplementationOnce(reply.resolve);
    worker.onmessage(
      new MessageEvent("message", {
        data: { type: 0, vsWorker: 1, req, channel: "default", method, args },
      }),
    );
    const { seq, res, err } = await reply.promise;
    expect(seq).toBe(req);
    expect(err).toBeUndefined();
    return res;
  }

  await request("$initialize", 1);
  const saved = "export function View() { return <Saved />; }";
  await request("$acceptNewModel", {
    url: path,
    lines: [saved],
    EOL: "\n",
    versionId: 1,
  });
  expect(await request("$fmr", "getNavigationTree", [path])).toMatchObject({
    childItems: [{ text: "View", kind: "function" }],
  });
  const tagStart = saved.indexOf("Saved");
  expect(await request("$fmr", "getJsxStructure", [path])).toMatchObject([
    { text: "<Saved>", nameSpan: { start: tagStart, length: "Saved".length } },
  ]);

  await request("$acceptModelChanged", path, {
    changes: [
      {
        range: {
          startLineNumber: 1,
          startColumn: tagStart + 1,
          endLineNumber: 1,
          endColumn: tagStart + "Saved".length + 1,
        },
        text: "Unsaved",
      },
    ],
    eol: "\n",
    versionId: 2,
  });
  expect(await request("$fmr", "getJsxStructure", [path])).toMatchObject([
    {
      text: "<Unsaved>",
      nameSpan: { start: tagStart, length: "Unsaved".length },
    },
  ]);
  await request("$acceptRemovedModel", path);
  expect(await request("$fmr", "getJsxStructure", [path])).toEqual([]);
});
