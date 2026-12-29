import { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { startQuarkusProcess } from "./process.ts";
import type { QuarkusLaunch } from "./guardian.ts";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  fork: vi.fn(),
}));

test("開始期限を過ぎて届いた開始通知を成功扱いしない", async () => {
  vi.useFakeTimers();
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  try {
    const guardian = Object.assign(new EventEmitter(), {
      pid: 2_000_000_000,
      connected: true,
      send: vi.fn(),
      kill: vi.fn(),
    });
    vi.mocked(fork).mockReturnValue(
      guardian as unknown as ReturnType<typeof fork>,
    );
    const spawned = vi.fn();
    const launch = {
      home: { path: "/tmp/grove-quarkus-fixture", identity: "test-home" },
    } as QuarkusLaunch;
    const processRun = startQuarkusProcess(launch, { spawned, log: vi.fn() });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(guardian.send).toHaveBeenCalledWith("stop", expect.any(Function));
    guardian.emit("message", { kind: "spawned" });
    guardian.emit("exit");
    guardian.emit("close");
    await expect(processRun.completion).resolves.toMatchObject({
      error: "launch",
    });
    expect(spawned).not.toHaveBeenCalled();
  } finally {
    kill.mockRestore();
    vi.useRealTimers();
  }
});
