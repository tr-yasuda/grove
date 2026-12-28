import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, test } from "vitest";
import { confirmProcessGroupExited } from "./processGroup.ts";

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
