import { expect, test } from "vitest";
import { tailwindClientReply } from "./tailwindClientReply.ts";
import { TailwindReadiness } from "./tailwindReadiness.ts";

const rootUri = "file:///worktree";
const stylesheet = "styles/app.css";

test("選んだ作業ツリーの Tailwind 設定だけをサーバーに返す", () => {
  expect(
    tailwindClientReply(rootUri, stylesheet, "workspace/configuration", {
      items: [
        { section: "editor" },
        { section: "tailwindCSS", scopeUri: "file:///other/worktree" },
        { section: "tailwindCSS", scopeUri: rootUri },
        { section: "tailwindCSS" },
        {},
      ],
    }),
  ).toEqual({
    result: [
      null,
      null,
      { experimental: { configFile: stylesheet } },
      { experimental: { configFile: stylesheet } },
      null,
    ],
  });
  expect(
    tailwindClientReply(rootUri, stylesheet, "workspace/configuration", {
      items: Array.from({ length: 17 }, () => ({ section: "tailwindCSS" })),
    }),
  ).toBeUndefined();
  expect(
    tailwindClientReply(rootUri, stylesheet, "workspace/configuration", {
      items: [{ scopeUri: 17, section: "tailwindCSS" }],
    }),
  ).toBeUndefined();
});

test("初期化を進める空の登録にだけ応答する", () => {
  expect(
    tailwindClientReply(rootUri, stylesheet, "client/registerCapability", {
      registrations: [],
    }),
  ).toEqual({ result: null });
  expect(
    tailwindClientReply(rootUri, stylesheet, "client/registerCapability", {
      registrations: [
        { id: "watch", method: "workspace/didChangeWatchedFiles" },
      ],
    }),
  ).toBeUndefined();
  expect(
    tailwindClientReply(rootUri, stylesheet, "workspace/applyEdit", {}),
  ).toBeUndefined();
});

test("Tailwind の初期化を待ち、別の CSS や内蔵テーマに変わった接続を使わない", async () => {
  const readiness = new TailwindReadiness("/worktree/app.css");
  const controller = new AbortController();
  const describe = (config: string, isDefaultVersion = false) =>
    readiness.notification("@/tailwindCSS/projectDetails", {
      config,
      tailwind: { version: "4.3.5", isDefaultVersion },
    });
  const waiting = readiness.wait(controller.signal);
  describe("/worktree/other.css");
  describe("/worktree/app.css", true);
  readiness.notification("@/tailwindCSS/projectInitialized", undefined);
  await expect(waiting).resolves.toBeUndefined();

  describe("/worktree/app.css");
  readiness.notification("@/tailwindCSS/projectInitialized", undefined);
  const generation = await readiness.wait(controller.signal);
  expect(generation?.aborted).toBe(false);
  readiness.notification("@/tailwindCSS/projectReloaded", undefined);
  expect(generation?.aborted).toBe(true);
  const reloaded = await readiness.wait(controller.signal);
  expect(reloaded?.aborted).toBe(false);
  readiness.notification("@/tailwindCSS/projectsDestroyed", undefined);
  expect(reloaded?.aborted).toBe(true);

  const cancelled = readiness.wait(controller.signal);
  controller.abort();
  await expect(cancelled).resolves.toBeUndefined();
  readiness.notification("@/tailwindCSS/projectReloaded", undefined);
  await expect(
    readiness.wait(new AbortController().signal),
  ).resolves.toBeUndefined();

  describe("/worktree/app.css");
  readiness.notification("@/tailwindCSS/projectInitialized", undefined);
  readiness.notification("@/tailwindCSS/projectReset", undefined);
  const afterReset = new AbortController();
  const reset = readiness.wait(afterReset.signal);
  readiness.notification("window/logMessage", undefined);
  afterReset.abort();
  await expect(reset).resolves.toBeUndefined();

  readiness.notification("@/tailwindCSS/projectInitialized", undefined);
  await expect(
    readiness.wait(new AbortController().signal),
  ).resolves.toBeInstanceOf(AbortSignal);
});
