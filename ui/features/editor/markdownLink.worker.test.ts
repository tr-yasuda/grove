import { afterEach, expect, it, vi } from "vitest";
import type { LinkRequest } from "./markdownLinkSuggestions.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each(["# Getting started", undefined])(
  "別ファイルの読み取り結果が %s のときに補完を完了する",
  async (text) => {
    const worker: {
      onmessage?: (event: {
        data: LinkRequest | string | undefined;
      }) => Promise<void> | void;
      postMessage: ReturnType<typeof vi.fn>;
    } = { postMessage: vi.fn() };
    vi.stubGlobal("self", worker);
    await import("./markdownLink.worker.ts");
    const task = worker.onmessage?.({
      data: {
        source: "[b](b.md#)",
        offset: 9,
        path: "a.md",
        files: ["a.md", "b.md"],
      },
    });
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
      kind: "read",
      path: "b.md",
    });
    await worker.onmessage?.({ data: text });
    await task;
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    expect(worker.postMessage).toHaveBeenLastCalledWith(
      text
        ? {
            kind: "done",
            result: {
              kind: "heading",
              start: 9,
              end: 9,
              prefix: "",
              items: [
                { label: "Getting started", insertText: "getting-started" },
              ],
            },
          }
        : { kind: "done" },
    );
  },
);
