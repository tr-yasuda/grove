import * as groups from "./fixtures/testGroups.ts";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { killTestGroup } from "./fixtures/testGroups.ts";
import { runNativeJourney } from "./fixtures/nativeJourney.ts";
import { confirmProcessGroupExited } from "../src/platform/processGroup.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { closeTestApp, withTestApp } from "./fixtures/closeTestApp.ts";

afterEach(() => vi.useRealTimers());

it("終了要求を無視する試験プロセスを回収し、終了失敗を報告する", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
    stdio: "ignore",
    detached: process.platform !== "win32",
  });
  await once(child, "spawn");
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const task = closeTestApp({
      process: () => child,
      close: () => new Promise<void>(() => {}),
    });
    await Promise.all([
      expect(task).rejects.toThrow(/終了/),
      vi.advanceTimersByTimeAsync(15_000),
    ]);
    expect(child.signalCode).toBe("SIGKILL");
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  }
});

it("正常に終了した試験アプリに追加の停止を要求しない", async () => {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const exited = once(child, "exit");
  await closeTestApp({
    process: () => child,
    close: async () => {
      await exited;
    },
  });
  expect(child.exitCode).toBe(0);
  expect(child.killed).toBe(false);
});

it("成功した試験を最後まで待つ", async () => {
  await expect(
    runNativeJourney("-e", ["process.exit(0)"], 2000),
  ).resolves.toBeUndefined();
});

it.skipIf(process.platform === "win32").each([
  ["fail", /失敗しました（1）/],
  ["same-group", /失敗しました（1）/],
  ["timeout", /以内に終了/],
] as const)(
  "試験が終了処理に到達しない場合も試験の子を回収して失敗する（%s）",
  async (mode, error) => {
    const dir = await mkdtemp(join(tmpdir(), "grove-journey-timeout-"));
    const script = join(import.meta.dirname, "fixtures/stuckJourney.ts");
    const marker = join(dir, "ready");
    try {
      await expect(
        runNativeJourney(script, [marker, mode], 1500),
      ).rejects.toThrow(error);
      const pid = Number(await readFile(marker, "utf8"));
      if (!(await confirmProcessGroupExited(pid))) {
        killTestGroup(pid);
        throw Error("子プロセスが残っています。");
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it("操作と終了が両方失敗した場合は先に失敗した操作も報告する", async () => {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await once(child, "exit");
  const operation = Error("検証失敗");
  const shutdown = Error("終了失敗");
  const app = {
    process: () => child,
    close: async () => {
      throw shutdown;
    },
  };
  await expect(
    withTestApp(app, async () => {
      throw operation;
    }),
  ).rejects.toMatchObject({
    errors: [operation, shutdown],
  });
  await expect(
    withTestApp({ ...app, close: async () => {} }, async () => {
      throw operation;
    }),
  ).rejects.toBe(operation);
  await expect(
    withTestApp({ ...app, close: async () => {} }, async () => 42),
  ).resolves.toBe(42);
});

it("子孫の確認が失敗しても試験アプリの停止を待ち、両方の失敗を報告する", async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},15000)"], {
    stdio: "ignore",
    detached: process.platform !== "win32",
  });
  await once(child, "spawn");
  const shutdown = Error("終了失敗");
  const lookup = Error("プロセス一覧の取得失敗");
  const stop = vi
    .spyOn(groups, "stopDescendants")
    .mockImplementationOnce(() => {
      throw lookup;
    });
  try {
    await expect(
      closeTestApp({
        process: () => child,
        close: async () => {
          throw shutdown;
        },
      }),
    ).rejects.toMatchObject({ errors: [shutdown, lookup] });
    expect(child.signalCode).toBe("SIGKILL");
  } finally {
    stop.mockRestore();
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  }
});
