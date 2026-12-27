import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { LocalJob } from "./LocalJob.ts";
import { availableJobs } from "./jobs.ts";

it("起動準備の待機中にスクリプトが変わると、同じコマンドでも実行しない", async ({
  onTestFinished,
}) => {
  const directory = mkdtempSync(join(tmpdir(), "grove-job-selection-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const manifest = join(directory, "package.json");
  writeFileSync(
    manifest,
    JSON.stringify({ scripts: { check: "echo before" } }),
  );
  const [definition] = await availableJobs(directory);
  const log = vi.fn();
  const task = new LocalJob(directory, definition.key, log);
  await expect(
    task.run(
      async () => {},
      () => undefined,
      async (dispatch, discover) => {
        writeFileSync(
          manifest,
          JSON.stringify({ scripts: { check: "echo after" } }),
        );
        await discover();
        dispatch();
      },
    ),
  ).rejects.toThrow(errorWithMessage("タスクの定義が変更されています"));
  expect(log).not.toHaveBeenCalled();
});

it(
  "起動箇所の照合中に中断したら子プロセスを開始しない",
  { skip: process.platform === "win32" },
  async ({ onTestFinished }) => {
    const directory = mkdtempSync(join(tmpdir(), "grove-job-stopped-"));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    writeFileSync(join(directory, "build.gradle"), "");
    writeFileSync(
      join(directory, "gradlew"),
      "#!/bin/sh\nprintf started > started.txt\n",
      { mode: 0o755 },
    );
    const [definition] = await availableJobs(directory);
    const log = vi.fn();
    const job = new LocalJob(directory, definition.key, log);
    await expect(
      job.run(
        async () => {},
        () => {
          job.interrupt();
          return undefined;
        },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(existsSync(join(directory, "started.txt"))).toBe(false);
    expect(log.mock.calls).toEqual([["command", "./gradlew tasks"]]);
    expect(job.evidence("a".repeat(40))).toBeUndefined();
  },
);

it.each([
  ["標準出力", "compiler ready"],
  ["終了記録", "終了コード 0"],
] as const)(
  "%sを保存できないビルドは成功を返さない",
  { skip: process.platform === "win32" },
  async (_when, rejectedText) => {
    const directory = mkdtempSync(join(tmpdir(), "grove-job-log-"));
    try {
      writeFileSync(join(directory, "build.gradle"), "");
      writeFileSync(
        join(directory, "gradlew"),
        "#!/bin/sh\nprintf 'compiler ready'\n",
        { mode: 0o755 },
      );
      const [definition] = await availableJobs(directory);
      const unavailable = new Error("ログを保存できません");
      const log = vi.fn((kind: string, text: string) => {
        if (kind === "output" && text === rejectedText) throw unavailable;
      });
      const job = new LocalJob(directory, definition.key, log);
      await expect(
        job.run(
          async () => {},
          () => undefined,
        ),
      ).rejects.toBe(unavailable);
      expect(log).toHaveBeenLastCalledWith("output", rejectedText);
      expect(job.evidence("a".repeat(40))).toMatchObject({
        command: "./gradlew tasks",
        taskKey: definition.key,
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
