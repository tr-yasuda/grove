import { afterEach, expect, it, vi } from "vitest";
import type { XmlAttributeRequest } from "./xmlAttributeRequest.ts";

afterEach(() => vi.unstubAllGlobals());

it("未保存の XML 本文を受け取り、変更範囲とプレビュー本文を返す", async () => {
  const worker = {
    onmessage: undefined as
      | ((event: MessageEvent<XmlAttributeRequest>) => void)
      | undefined,
    postMessage: vi.fn(),
  };
  vi.stubGlobal("self", worker);
  await import("./xmlAttributes.worker.ts");
  worker.onmessage?.(
    new MessageEvent("message", {
      data: {
        source: "<item/>",
        cursor: 1,
        edit: {
          operation: "add",
          name: "state",
          value: "ready",
          siblings: false,
        },
      },
    }),
  );
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
    kind: "preview",
    replacement: '<item state="ready"/>',
    edits: [{ from: 5, to: 5, text: ' state="ready"' }],
  });
});
