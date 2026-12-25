import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { changes, snapshot } from "../src/git.ts";

test(
  "ファイル名に改行があっても改名と実行権の変更を同時に検出する",
  { skip: process.platform === "win32" },
  async ({ onTestFinished }) => {
    const cwd = mkdtempSync(join(tmpdir(), "grove-review-mode-"));
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
    const git = (...args: string[]) => execFileSync("git", args, { cwd });
    git("init", "-q");
    git("config", "core.filemode", "true");
    const oldPath = "実行前.sh";
    const path = "実行後\n集計.sh";
    writeFileSync(join(cwd, oldPath), "#!/bin/sh\nexit 0\n", { mode: 0o644 });
    git("add", oldPath);
    const base = await snapshot(cwd);
    renameSync(join(cwd, oldPath), join(cwd, path));
    chmodSync(join(cwd, path), 0o755);
    const target = await snapshot(cwd);
    assert.deepEqual(await changes(cwd, base, target), [
      {
        oldPath,
        path,
        status: "R",
        modeChange: { before: "100644", after: "100755" },
      },
    ]);
    chmodSync(join(cwd, path), 0o644);
    const reverted = await snapshot(cwd);
    assert.deepEqual(await changes(cwd, target, reverted), [
      {
        oldPath: path,
        path,
        status: "M",
        modeChange: { before: "100755", after: "100644" },
      },
    ]);
  },
);
