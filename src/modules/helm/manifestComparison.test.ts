import { Worker } from "node:worker_threads";
import { afterEach, expect, it, vi } from "vitest";
import { compareHelmManifests } from "./manifestComparison.ts";

const manifest = (value: string) =>
  Buffer.from(`
apiVersion: v1
kind: ConfigMap
metadata: {name: shared}
data: {key: ${value}}
`);
const same = manifest("same");
const changed = manifest("changed");
const invalid = Buffer.from("malformed: [");
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each([
  {
    name: "基準版の初回描画が壊れた",
    base: [invalid, same],
    workspace: [same, same],
    result: { kind: "invalidManifest", side: "base" },
  },
  {
    name: "基準版の再描画に異なる値が出た",
    base: [same, changed],
    workspace: [same, same],
    result: { kind: "unstable", side: "base" },
  },
  {
    name: "作業ツリーの再描画だけが壊れた",
    base: [same, same],
    workspace: [same, invalid],
    result: { kind: "invalidManifest", side: "workspace" },
  },
])("$name 場合の結果を返す", async ({ base, workspace, result }) => {
  expect(
    await compareHelmManifests(
      { base, workspace },
      false,
      new AbortController().signal,
    ),
  ).toEqual(result);
});

it("両方の版の入力が等しい場合は異なる描画を差分として返さない", async () => {
  expect(
    await compareHelmManifests(
      { base: [same, same], workspace: [changed, changed] },
      true,
      new AbortController().signal,
    ),
  ).toEqual({ kind: "unstable", side: "workspace" });
});

it("中止済みの要求では解析を始めない", async () => {
  expect(
    await compareHelmManifests(
      { base: [same, same], workspace: [same, same] },
      true,
      AbortSignal.abort(),
    ),
  ).toEqual({ kind: "cancelled" });
});

it("解析が期限を超えたらワーカーの終了を待って上限を返す", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const pending = compareHelmManifests(
    { base: [same, same], workspace: [same, same] },
    false,
    new AbortController().signal,
  );
  vi.advanceTimersByTime(8_001);
  expect(await pending).toEqual({ kind: "limited" });
});

it.each([
  { code: "ERR_WORKER_OUT_OF_MEMORY", kind: "limited" },
  { code: "FIXTURE_WORKER_FAILURE", kind: "unavailable" },
])("ワーカーの失敗 ($code) を診断本文なしで返す", async ({ code, kind }) => {
  const emit = Worker.prototype.emit;
  vi.spyOn(Worker.prototype, "emit").mockImplementation(function (
    this: Worker,
    event,
    ...args
  ) {
    if (event === "online") {
      const error = Object.assign(new Error("private-fixture-diagnostic"), {
        code,
      });
      emit.call(this, "error", error);
      void this.terminate();
    }
    return emit.call(this, event, ...args);
  });
  expect(
    await compareHelmManifests(
      { base: [same, same], workspace: [same, same] },
      false,
      new AbortController().signal,
    ),
  ).toEqual({ kind });
});

function resourcesForSize(count: number, long: boolean) {
  return Buffer.from(
    Array.from({ length: count }, (_, index) => {
      const api = long ? `${"g".repeat(220)}.example/v1` : "v1";
      const kind = long ? "K".repeat(63) : "ConfigMap";
      const namespace = long ? "n".repeat(63) : "default";
      const name = `entry-${index}${long ? "x".repeat(235) : ""}`;
      return `apiVersion: ${api}
kind: ${kind}
metadata: {name: ${name}, namespace: ${namespace}}
---
`;
    }).join(""),
  );
}

it.each([
  { reason: "件数", count: 301, long: false },
  { reason: "JSON のバイト数", count: 250, long: true },
])(
  "描画できても比較結果の $reason が上限を超えた場合は一部だけ返さない",
  async ({ count, long }) => {
    const before = resourcesForSize(0, false);
    const after = resourcesForSize(count, long);
    expect(
      (
        await compareHelmManifests(
          { base: [before, before], workspace: [after, after] },
          false,
          new AbortController().signal,
        )
      ).kind,
    ).toBe("limited");
  },
);

it("返信上限の300件を超えない短いレコードは全件返す", async () => {
  const before = resourcesForSize(0, false);
  const after = resourcesForSize(300, false);
  const result = await compareHelmManifests(
    { base: [before, before], workspace: [after, after] },
    false,
    new AbortController().signal,
  );
  expect(result.kind === "compared" && result.resources.length).toBe(300);
});
