import { expect, it, vi } from "vitest";
it("ワーカーで原稿を切り替えたら前の文書の定義を参照しない", async () => {
  const worker: {
    onmessage?: (e: { data: string }) => void;
    postMessage: ReturnType<typeof vi.fn>;
  } = { postMessage: vi.fn() };
  vi.stubGlobal("self", worker);
  try {
    await import("./yamlAnchors.worker.ts");
    worker.onmessage?.({ data: "a: &x 1\nb: *x" });
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      kind: "ready",
      anchors: [
        {
          name: "x",
          start: 3,
          end: 5,
          document: 1,
          references: [{ name: "x", start: 11, end: 13, document: 1 }],
        },
      ],
      unresolved: [],
      invalidDocuments: [],
    });
    worker.onmessage?.({ data: "b: *x" });
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      kind: "ready",
      anchors: [],
      unresolved: [{ name: "x", start: 3, end: 5, document: 1 }],
      invalidDocuments: [],
    });
  } finally {
    vi.unstubAllGlobals();
  }
});
