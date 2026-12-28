import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { JavaStructureChecks } from "./javaStructureChecks.ts";
import type { JavaStructureResult } from "./javaStructureParser.ts";

it("編集中の Java 解析は実行枠を共有し、終了後は最後に待った本文を使う", async () => {
  const first = deferred<JavaStructureResult>();
  const last = deferred<JavaStructureResult>();
  const inspect = vi
    .fn()
    .mockReturnValue(last.promise)
    .mockReturnValueOnce(first.promise);
  const checks = new JavaStructureChecks(inspect);
  const active = checks.api.javaFileStructure(
    "view",
    "class Start {}",
    "Start.java",
  );
  const old = checks.api.javaFileStructure(
    "view",
    "class Old {}",
    "Edited.java",
  );
  const recent = checks.api.javaFileStructure(
    "view",
    "class Final {}",
    "Edited.java",
  );
  expect(
    inspect.mock.calls.map(([text, fileName]) => [text, fileName]),
  ).toEqual([["class Start {}", "Start.java"]]);
  expect(await old).toEqual({ kind: "cancelled" });

  first.resolve({ kind: "syntax" });
  expect(await active).toEqual({ kind: "syntax" });
  expect(
    inspect.mock.calls.map(([text, fileName]) => [text, fileName]),
  ).toEqual([
    ["class Start {}", "Start.java"],
    ["class Final {}", "Edited.java"],
  ]);
  last.resolve({ kind: "declarations", declarations: [] });
  expect(await recent).toEqual({ kind: "declarations", declarations: [] });
  await checks.shutdown();
});

it("画面の再読込は待機中の本文を破棄し、実行中の JVM が終了するまで新しい解析を待たせる", async () => {
  const first = deferred<JavaStructureResult>();
  const last = deferred<JavaStructureResult>();
  const inspect = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(last.promise);
  const checks = new JavaStructureChecks(inspect);
  const active = checks.api.javaFileStructure(
    "view",
    "class Start {}",
    "Start.java",
  );
  const old = checks.api.javaFileStructure("view", "class Old {}", "Old.java");
  checks.cancelAll();
  expect(inspect.mock.calls[0][2].aborted).toBe(true);
  expect(await old).toEqual({ kind: "cancelled" });
  const recent = checks.api.javaFileStructure(
    "view",
    "class Final {}",
    "Final.java",
  );
  expect(inspect).toHaveBeenCalledOnce();
  first.resolve({ kind: "declarations", declarations: [] });
  expect(await active).toEqual({ kind: "cancelled" });
  expect(inspect.mock.calls[1].slice(0, 2)).toEqual([
    "class Final {}",
    "Final.java",
  ]);

  const shutdown = checks.shutdown();
  expect(inspect.mock.calls[1][2].aborted).toBe(true);
  expect(
    await checks.api.javaFileStructure("view", "class After {}", "After.java"),
  ).toEqual({
    kind: "cancelled",
  });
  last.resolve({ kind: "syntax" });
  await shutdown;
  expect(await recent).toEqual({ kind: "cancelled" });
});

it("JDK の解析に失敗しても実行枠を明け、取り消し済みの失敗は再表示しない", async () => {
  const error = Error("JVM failed");
  const inspect = vi
    .fn()
    .mockRejectedValueOnce(error)
    .mockRejectedValueOnce(error);
  const checks = new JavaStructureChecks(inspect);
  await expect(
    checks.api.javaFileStructure("view", "", "Before.java"),
  ).rejects.toBe(error);
  const cancelled = checks.api.javaFileStructure("view", "", "After.java");
  await checks.shutdown();
  expect(await cancelled).toEqual({ kind: "cancelled" });
  expect(inspect).toHaveBeenCalledTimes(2);
});

it("別のビューへ移ったときはそのビューの JVM と待機中の版だけを取り消せる", async () => {
  const running = deferred<JavaStructureResult>();
  const latest = deferred<JavaStructureResult>();
  const inspect = vi
    .fn()
    .mockReturnValueOnce(running.promise)
    .mockReturnValueOnce(latest.promise);
  const checks = new JavaStructureChecks(inspect);
  const active = checks.api.javaFileStructure(
    "old-view",
    "class A {}",
    "A.java",
  );
  const pending = checks.api.javaFileStructure(
    "old-view",
    "class B {}",
    "A.java",
  );
  checks.api.cancelJavaFileStructure("another-view");
  expect(inspect.mock.calls[0][2].aborted).toBe(false);
  checks.api.cancelJavaFileStructure("old-view");
  expect(await pending).toEqual({ kind: "cancelled" });
  expect(inspect.mock.calls[0][2].aborted).toBe(true);
  const next = checks.api.javaFileStructure("new-view", "class C {}", "C.java");
  checks.api.cancelJavaFileStructure("old-view");
  expect(inspect).toHaveBeenCalledOnce();

  running.resolve({ kind: "declarations", declarations: [] });
  expect(await active).toEqual({ kind: "cancelled" });
  expect(inspect.mock.calls[1][2].aborted).toBe(false);
  latest.resolve({ kind: "declarations", declarations: [] });
  expect(await next).toEqual({ kind: "declarations", declarations: [] });
  await checks.shutdown();
});

it.skipIf(process.platform === "win32")(
  "ファイルを切り替えると実行中の解析プロセスと一時領域を片付けてから次を解析する",
  async (context) => {
    const directory = await mkdtemp(
      join(tmpdir(), "grove-java-structure-cancel-"),
    );
    const checks = new JavaStructureChecks();
    context.onTestFinished(async () => {
      await checks.shutdown();
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    });
    const marker = join(directory, "started");
    await writeFile(
      join(directory, "java"),
      `#!${process.execPath}
const fs = require("node:fs");
if (fs.readFileSync("Name.txt", "utf8") === "Before.java") {
  fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({
    pid: process.pid,
    cwd: process.cwd(),
  }));
  setInterval(() => {}, 1000);
} else {
  console.log("declarations");
}
`,
      { mode: 0o700 },
    );
    vi.stubEnv("PATH", directory);
    const active = checks.api.javaFileStructure(
      "before",
      "class Before {}",
      "Before.java",
    );
    const { pid, cwd } = await vi.waitFor(
      async () => JSON.parse(await readFile(marker, "utf8")),
      { timeout: 4_000 },
    );
    const next = checks.api.javaFileStructure(
      "after",
      "class After {}",
      "After.java",
    );
    checks.api.cancelJavaFileStructure("before");
    expect(await active).toEqual({ kind: "cancelled" });
    expect(() => process.kill(pid, 0)).toThrow(
      expect.objectContaining({ code: "ESRCH" }),
    );
    await expect(stat(cwd)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await next).toEqual({ kind: "declarations", declarations: [] });
  },
  10_000,
);
