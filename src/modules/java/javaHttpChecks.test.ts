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
import { JavaHttpChecks } from "./javaHttpChecks.ts";

test(
  "Java の HTTP 下書きは3種類で計2件まで解析し、中断後の片付けまで実行枠を保持する",
  { skip: process.platform === "win32", timeout: 15_000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "grove-java-http-cancel-"));
    const java = join(dir, "java");
    const checks = new JavaHttpChecks();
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
      const {
        springMvcEndpoints,
        openFeignEndpoints,
        jakartaRestEndpoints,
        cancelJakartaRestEndpoints,
        cancelSpringMvcEndpoints,
        cancelOpenFeignEndpoints,
      } = checks.api;
      const first = openFeignEndpoints("first", "class First {}", "First.java");
      assert.deepEqual(
        await springMvcEndpoints("first", "class Same {}", "Same.java"),
        {
          kind: "busy",
        },
      );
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
        await jakartaRestEndpoints("third", "class Third {}", "Third.java"),
        { kind: "busy" },
      );

      cancelOpenFeignEndpoints("first");
      const blockedDuringCancellation = jakartaRestEndpoints(
        "third",
        "class Third {}",
        "Third.java",
      );
      assert.deepEqual(await blockedDuringCancellation, { kind: "busy" });
      assert.deepEqual(await first, { kind: "cancelled" });
      assert.throws(() => process.kill(firstProcess.pid, 0), { code: "ESRCH" });
      await assert.rejects(stat(firstProcess.cwd), { code: "ENOENT" });

      const next = jakartaRestEndpoints("next", "class Next {}", "Next.java");
      cancelJakartaRestEndpoints("next");
      cancelSpringMvcEndpoints("second");
      await checks.shutdown();
      assert.deepEqual(await second, { kind: "cancelled" });
      assert.deepEqual(await next, { kind: "cancelled" });
      assert.throws(() => process.kill(secondProcess.pid, 0), {
        code: "ESRCH",
      });
      await assert.rejects(stat(secondProcess.cwd), { code: "ENOENT" });
      assert.deepEqual(
        await openFeignEndpoints("closed", "class Closed {}", "Closed.java"),
        {
          kind: "cancelled",
        },
      );
    } finally {
      await checks.shutdown();
      vi.unstubAllEnvs();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test("JDK の起動失敗後に同じ要求 ID を受け付け、結果受け取り前の中断を反映する", async () => {
  const missingJava = await mkdtemp(join(tmpdir(), "grove-spring-no-java-"));
  const checks = new JavaHttpChecks();
  const { openFeignEndpoints, cancelOpenFeignEndpoints } = checks.api;
  const largeSource = "あ".repeat(180_000);
  try {
    vi.stubEnv("PATH", missingJava);
    await assert.rejects(
      openFeignEndpoints("retry", "interface Client {}", "Client.java"),
      /JDK 17/,
    );
    assert.deepEqual(
      await openFeignEndpoints("retry", largeSource, "Client.java"),
      {
        kind: "tooLarge",
      },
    );
    const pending = openFeignEndpoints("retry", largeSource, "Client.java");
    cancelOpenFeignEndpoints("retry");
    assert.deepEqual(await pending, { kind: "cancelled" });
  } finally {
    await checks.shutdown();
    vi.unstubAllEnvs();
    await rm(missingJava, { recursive: true, force: true });
  }
});
