import { expect, it, vi } from "vitest";
import type { FormatRequest } from "./markdownInline.worker.ts";
it("ワーカーは編集範囲と変更後の選択範囲を区別し、構造が崩れる場合は変更を返さない", async () => {
  const worker: {
    postMessage: ReturnType<typeof vi.fn>;
    onmessage?: (event: { data: FormatRequest }) => void;
  } = { postMessage: vi.fn() };
  vi.stubGlobal("self", worker);
  try {
    await import("./markdownInline.worker.ts");
    worker.onmessage?.({
      data: { source: "本文", start: 0, end: 2, format: "bold" },
    });
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      edit: { from: 0, to: 2, text: "**本文**", start: 2, end: 4 },
    });
    worker.onmessage?.({
      data: { source: "[資料](guide.md)", start: 5, end: 10, format: "bold" },
    });
    expect(worker.postMessage).toHaveBeenLastCalledWith({ issue: "structure" });
    worker.onmessage?.({
      data: {
        source: "",
        start: 0,
        end: 0,
        format: "link",
        label: "本文",
        destination: "a.md",
        title: "",
      },
    });
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      edit: { from: 0, to: 0, text: "[本文](a.md)", start: 10, end: 10 },
    });
    worker.onmessage?.({
      data: {
        source: "",
        start: 0,
        end: 0,
        format: "link",
        label: "本文",
        destination: "",
        title: "",
      },
    });
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      issue: "destination",
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
