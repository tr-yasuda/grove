import { afterEach, expect, it, vi } from "vitest";
import type { CustomMediaSearch } from "./customMedia.worker.ts";

afterEach(() => vi.unstubAllGlobals());

it("指定されたカーソル位置の名前に対応する宣言だけを Worker が返す", async () => {
  const self = {
    onmessage: undefined as
      | ((event: MessageEvent<CustomMediaSearch>) => void)
      | undefined,
    postMessage: vi.fn(),
  };
  vi.stubGlobal("self", self);
  await import("./customMedia.worker.ts");
  self.onmessage?.(
    new MessageEvent("message", {
      data: {
        source:
          "@custom-media --a true;\n@custom-media --b false;\n@media (--a), (--b) {}",
        cursor: 66,
      },
    }),
  );
  expect(self.postMessage).toHaveBeenCalledExactlyOnceWith({
    declarations: [
      { offset: 38, nameLength: 3, preview: "@custom-media --b false;" },
    ],
    truncated: false,
  });
});
