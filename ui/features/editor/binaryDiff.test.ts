import { Worker } from "node:worker_threads";
import { expect, test, vi } from "vitest";
import { indexBytes, indexInWorker } from "./binaryDiff.ts";

vi.mock("./binaryDiff.worker.ts?worker", () => ({
  default: class {
    private readonly thread = new Worker(
      `
        const { parentPort, workerData } = require("node:worker_threads");
        globalThis.self = { postMessage: result => parentPort.postMessage(result) };
        import(workerData).then(() => {
          parentPort.on("message", data => self.onmessage({ data }));
        });
      `,
      {
        eval: true,
        workerData: new URL("./binaryDiff.worker.ts", import.meta.url).href,
      },
    );
    onmessage?: (event: { data: unknown }) => void;
    onerror?: () => void;
    onmessageerror?: () => void;

    constructor() {
      this.thread.on("message", (data) => this.onmessage?.({ data }));
      this.thread.on("error", () => this.onerror?.());
      this.thread.on("messageerror", () => this.onmessageerror?.());
    }

    postMessage(data: unknown, transfer?: ArrayBuffer[]) {
      this.thread.postMessage(data, transfer);
    }

    terminate() {
      void this.thread.terminate();
    }
  },
}));

test("比較 Worker が同じオフセットの差と片側の末尾を返し、表示用のバイトを保つ", async () => {
  const left = new Uint8Array(385);
  const right = new Uint8Array(384);
  right[127] = 12;
  right[128] = 19;
  right[129] = 23;

  await expect(
    indexInWorker(left, right, new AbortController().signal),
  ).resolves.toEqual({
    differentBytes: 4,
    firstDifference: 127,
    changedPages: Uint32Array.of(0, 1, 3),
  });
  expect(left.byteLength).toBe(385);
  expect(right[129]).toBe(23);
});

test("空の比較に差はなく、片側だけの 0 バイトは差として扱う", () => {
  const empty = new Uint8Array();
  const zeros = new Uint8Array(129);

  expect(indexBytes(empty, empty)).toEqual({
    differentBytes: 0,
    firstDifference: null,
    changedPages: new Uint32Array(),
  });
  for (const [left, right] of [
    [zeros, empty],
    [empty, zeros],
  ]) {
    expect(indexBytes(left, right)).toEqual({
      differentBytes: 129,
      firstDifference: 0,
      changedPages: Uint32Array.of(0, 1),
    });
  }
});

test("元の配列の一部だけを比較する場合は渡された範囲から数える", () => {
  const original = Uint8Array.of(100, 10, 20, 30, 200);
  const revision = Uint8Array.of(40, 10, 21, 30, 50);

  expect(indexBytes(original.subarray(1, 4), revision.subarray(1, 4))).toEqual({
    differentBytes: 1,
    firstDifference: 1,
    changedPages: Uint32Array.of(0),
  });
});
