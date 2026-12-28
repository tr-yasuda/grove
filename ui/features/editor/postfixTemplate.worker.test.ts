import { afterEach, expect, it, vi } from "vitest";
import type { PostfixRequest } from "./postfixTemplate.worker.ts";

afterEach(() => vi.unstubAllGlobals());

it("Worker が編集中の式文に使う編集範囲とカーソル位置を返す", async () => {
  const scope = {
    onmessage: undefined as
      | ((event: MessageEvent<PostfixRequest>) => void)
      | undefined,
    postMessage: vi.fn(),
  };
  vi.stubGlobal("self", scope);
  await import("./postfixTemplate.worker.ts");

  const data = {
    path: "file.ts",
    text: "ready().if",
    offset: 10,
    indentUnit: "  ",
    eol: "\n",
  };
  scope.onmessage?.(new MessageEvent("message", { data }));
  scope.onmessage?.(
    new MessageEvent("message", { data: { ...data, text: '"ready().if"' } }),
  );
  expect(scope.postMessage).toHaveBeenNthCalledWith(1, {
    start: 0,
    end: 10,
    text: "if (ready()) {\n  \n}",
    caret: 17,
  });
  expect(scope.postMessage).toHaveBeenNthCalledWith(2, null);
});
