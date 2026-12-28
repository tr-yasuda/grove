import { afterEach, expect, it, vi } from "vitest";
import type { PnpmPathsReply, PnpmPathsRequest } from "./pnpmPathsProtocol.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function startWorker() {
  const worker = {
    onmessage: undefined as
      | ((event: MessageEvent<PnpmPathsRequest>) => void)
      | undefined,
    postMessage: vi.fn<(reply: PnpmPathsReply) => void>(),
  };
  vi.stubGlobal("self", worker);
  await import("./pnpmPaths.worker.ts");
  return (data: PnpmPathsRequest) => {
    worker.postMessage.mockClear();
    worker.onmessage?.(new MessageEvent("message", { data }));
    expect(worker.postMessage).toHaveBeenCalledOnce();
    return worker.postMessage.mock.lastCall?.[0];
  };
}

const lockfile = `lockfileVersion: '9.0'
importers:
  apps/checkouts:
    dependencies:
      rates:
        version: 1.0.0
snapshots:
  rates@1.0.0: {}
`;

it("Worker は読み込んだロックファイルと指定されたワークスペースから依存経路を返す", async () => {
  const send = await startWorker();
  expect(
    send({ type: "search", project: "apps/checkouts", packageName: "rates" }),
  ).toEqual({
    type: "error",
    error: "format",
  });
  expect(send({ type: "load", text: lockfile })).toEqual({
    type: "projects",
    projects: ["apps/checkouts"],
  });
  expect(
    send({ type: "search", project: "apps/other", packageName: "rates" }),
  ).toEqual({
    type: "error",
    error: "format",
  });
  expect(
    send({ type: "search", project: "apps/checkouts", packageName: "rates" }),
  ).toEqual({
    type: "paths",
    result: {
      paths: [[{ resolved: "rates@1.0.0", kind: "runtime" }]],
      unresolved: 0,
      limited: false,
      excludedLinks: false,
      legacyPlatformVariants: false,
    },
  });
  expect(send({ type: "load", text: "importers: [\n" })).toEqual({
    type: "error",
    error: "yaml",
  });
  expect(
    send({ type: "search", project: "apps/checkouts", packageName: "rates" }),
  ).toEqual({
    type: "error",
    error: "format",
  });
});
