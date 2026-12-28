import { expect, it, vi } from "vitest";

const { postMessage } = vi.hoisted(() => ({ postMessage: vi.fn() }));
vi.mock("node:worker_threads", () => ({
  parentPort: { postMessage },
  workerData: {
    before: new Uint8Array(),
    after: new TextEncoder().encode(
      "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: settings}\ndata: {token: test-only-value}\n",
    ),
  },
}));

it("ワーカーは転送されたバイト列を解釈し、生成 YAML を親へ送り直さない", async () => {
  await import("./manifestWorker.ts");
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({
    kind: "compared",
    changes: [
      {
        apiVersion: "v1",
        kind: "ConfigMap",
        name: "settings",
        namespace: "",
        status: "added",
        fields: [],
      },
    ],
  });
});
