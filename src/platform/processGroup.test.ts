import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { expect, test, vi } from "vitest";
import { confirmProcessGroupExited } from "./processGroup.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    readdir: vi.fn(original.readdir),
    readFile: vi.fn(original.readFile),
  };
});

function procStat(state: string, group: number, numThreads = 1) {
  return `42 (fixture) name) ${state} 1 ${group} 123 0 -1 0 0 0 0 0 0 0 0 0 20 0 ${numThreads} 0`;
}

test.runIf(process.platform === "linux").for([
  { code: "ENOENT", state: "Z", readRemaining: true, exited: true },
  { code: "ESRCH", state: "Z", readRemaining: true, exited: true },
  { code: "EACCES", state: "Z", readRemaining: false, exited: false },
  { code: "ESRCH", state: "S", readRemaining: true, exited: false },
  { code: "ESRCH", state: "D", readRemaining: true, exited: false },
])(
  "procfs の読み取りが $code で残るプロセスが $state の場合、終了確認は $exited を返す",
  async ({ code, state, readRemaining, exited }, { onTestFinished }) => {
    const group = 2_000_000_000;
    const vanishedStat = "/proc/11/stat";
    const remainingStat = "/proc/42/stat";
    const probe = vi.spyOn(process, "kill").mockReturnValue(true);
    const listProcesses =
      vi.mocked<(path: string) => Promise<string[]>>(readdir);
    const readStat = vi.mocked(readFile);
    onTestFinished(() => {
      probe.mockRestore();
      listProcesses.mockReset();
      readStat.mockReset();
    });
    listProcesses.mockResolvedValue(["11", "42"]);
    readStat.mockImplementation(async (path) => {
      if (path === vanishedStat) throw Object.assign(Error(), { code });
      return procStat(state, group);
    });

    await expect(confirmProcessGroupExited(group)).resolves.toBe(exited);
    expect(probe).toHaveBeenCalledWith(-group, 0);
    expect(listProcesses).toHaveBeenCalledWith("/proc");
    expect(readStat).toHaveBeenCalledWith(vanishedStat, "utf8");
    expect(readStat.mock.calls.some(([path]) => path === remainingStat)).toBe(
      readRemaining,
    );
  },
);

test.runIf(process.platform === "linux" || process.platform === "darwin")(
  "実行中のプロセスグループは解放せず、実際に終了したことを確認してから解放する",
  { timeout: 10_000 },
  async () => {
    const child = spawn(
      process.execPath,
      ["-e", 'console.log("ready"); setInterval(() => {}, 1000);'],
      {
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const closed = once(child, "close");
    try {
      const [ready] = await once(child.stdout, "data");
      expect(ready.toString()).toBe("ready\n");
      const group = child.pid;
      if (!group) throw Error("テスト用のプロセスを起動できませんでした");
      await expect(confirmProcessGroupExited(group)).resolves.toBe(false);
      expect(child.exitCode).toBeNull();
      expect(child.kill("SIGTERM")).toBe(true);
      await closed;
      await expect(confirmProcessGroupExited(group)).resolves.toBe(true);
    } finally {
      child.kill("SIGKILL");
      await closed;
    }
  },
);

test.runIf(process.platform === "linux")(
  "ゾンビになったリーダーに生きたスレッドが残っていれば終了を待つ",
  async ({ onTestFinished }) => {
    const group = 2_000_000_000;
    const probe = vi.spyOn(process, "kill").mockReturnValue(true);
    const listProcesses =
      vi.mocked<(path: string) => Promise<string[]>>(readdir);
    const readStat = vi.mocked(readFile);
    onTestFinished(() => {
      probe.mockRestore();
      listProcesses.mockReset();
      readStat.mockReset();
    });
    listProcesses.mockResolvedValue(["42"]);
    readStat
      .mockResolvedValueOnce(procStat("Z", group, 2))
      .mockResolvedValue(procStat("Z", group));

    await expect(confirmProcessGroupExited(group)).resolves.toBe(true);
    expect(readStat).toHaveBeenCalledTimes(2);
  },
);
