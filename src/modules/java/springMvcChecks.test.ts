import assert from "node:assert/strict";
import {
  chmod,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { test, vi } from "vitest";
import { SpringMvcChecks } from "./springMvcChecks.ts";

test(
  "宣言の解析は同時に2件まで実行し、中断したプロセスの終了と一時ファイルの削除を待つ",
  { skip: process.platform === "win32", timeout: 15_000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "grove-spring-mvc-cancel-"));
    const java = join(dir, "java");
    const checks = new SpringMvcChecks();
    try {
      await writeFile(
        java,
        `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
fs.writeFileSync(path.join(__dirname, "started-" + process.pid), process.cwd());
setInterval(() => {}, 1000);
`,
      );
      await chmod(java, 0o700);
      vi.stubEnv("PATH", [dir, process.env.PATH].join(delimiter));
      const { springMvcEndpoints, cancelSpringMvcEndpoints } = checks.api;
      const first = springMvcEndpoints("first", "class First {}", "First.java");
      const second = springMvcEndpoints(
        "second",
        "class Second {}",
        "Second.java",
      );
      const deadline = Date.now() + 5_000;
      const processes = new Map<string, { pid: number; cwd: string }>();
      while (processes.size < 2 && Date.now() < deadline) {
        for (const marker of await readdir(dir)) {
          if (!marker.startsWith("started-")) continue;
          const cwd = await readFile(join(dir, marker), "utf8");
          if (!cwd) continue;
          const source = await readFile(join(cwd, "Name.txt"), "utf8");
          const pid = Number(marker.slice("started-".length));
          processes.set(source, { pid, cwd });
        }
        if (processes.size < 2) await setTimeout(25);
      }
      const firstProcess = processes.get("First.java");
      const secondProcess = processes.get("Second.java");
      assert(
        firstProcess && secondProcess,
        "2件の解析プロセスの起動を確認できませんでした。",
      );
      assert.deepEqual(
        await springMvcEndpoints("third", "class Third {}", "Third.java"),
        { kind: "busy" },
      );

      cancelSpringMvcEndpoints("first");
      const blockedDuringCancellation = springMvcEndpoints(
        "third",
        "class Third {}",
        "Third.java",
      );
      assert.deepEqual(await blockedDuringCancellation, { kind: "busy" });
      assert.deepEqual(await first, { kind: "cancelled" });
      assert.throws(() => process.kill(firstProcess.pid, 0), { code: "ESRCH" });
      await assert.rejects(stat(firstProcess.cwd), { code: "ENOENT" });

      const next = springMvcEndpoints("next", "class Next {}", "Next.java");
      await checks.shutdown();
      assert.deepEqual(await second, { kind: "cancelled" });
      assert.deepEqual(await next, { kind: "cancelled" });
      assert.throws(() => process.kill(secondProcess.pid, 0), {
        code: "ESRCH",
      });
      await assert.rejects(stat(secondProcess.cwd), { code: "ENOENT" });
    } finally {
      await checks.shutdown();
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
