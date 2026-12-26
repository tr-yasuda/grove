import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  ).rejects.toThrow("タスクの定義が変更されています");
  expect(log).not.toHaveBeenCalled();
});
