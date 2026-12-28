import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import assert from "node:assert/strict";
import {
  execFileSync,
  spawnSync,
  type SpawnSyncReturns,
} from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { createRequire } from "node:module";
const electron: unknown = createRequire(import.meta.url)("electron");
if (typeof electron !== "string") throw Error("Run this launcher via Node.js");
const PHASE_TIMEOUT_MS = 60_000;
for (const journey of [
  "daily-journey.ts",
  "http-request-native.ts",
  "sqlite-snapshot-native.ts",
  "java-run-native.ts",
  "cli-open-native.ts",
  "flyway-migrations-native.ts",
  "prompt-delivery-native.ts",
  ...(process.platform === "linux" ? ["vite-preview-native.ts"] : []),
]) {
  execFileSync(
    process.execPath,
    [join(import.meta.dirname, journey), ...process.argv.slice(2)],
    { stdio: "inherit", timeout: 2 * PHASE_TIMEOUT_MS },
  );
}
const scratch = mkdtempSync(join(tmpdir(), "grove-native-"));
const cwd = join(scratch, "repo");
try {
  const probe = join(scratch, "test", "desktop.mjs");
  mkdirSync(join(scratch, "test"));
  copyFileSync(join(import.meta.dirname, "desktop.mjs"), probe);
  const checkStartupFailure = (expected: RegExp) => {
    const run = spawnSync(
      electron,
      [
        probe,
        "--user-data-dir=" + join(scratch, "probe-profile"),
        ...process.argv.slice(2),
      ],
      {
        timeout: PHASE_TIMEOUT_MS,
        killSignal: "SIGKILL",
        encoding: "utf8",
        env: { ...process.env, GROVE_TEST_DIR: scratch, GROVE_FAKE: "1" },
      },
    );
    if (run.error) throw run.error;
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /試験アプリの読み込みに失敗しました。/);
    assert.match(run.stderr, expected);
  };
  const desktop = join(scratch, "out", "desktop.js");
  const logger = join(scratch, "out", "platform", "logger.js");
  mkdirSync(join(scratch, "out", "platform"), { recursive: true });
  writeFileSync(join(scratch, "package.json"), '{"type":"module"}');
  writeFileSync(desktop, 'import "./grove-missing-package.js";');
  checkStartupFailure(/ERR_MODULE_NOT_FOUND.*grove-missing-package/);
  writeFileSync(desktop, "export function start() {}");
  checkStartupFailure(/ERR_MODULE_NOT_FOUND.*logger\.js/);
  writeFileSync(logger, "export {};");
  checkStartupFailure(/logger\.js の logger を使用できません/);
  writeFileSync(logger, "export const logger = console;");
  writeFileSync(desktop, "export {};");
  checkStartupFailure(/desktop\.js に start がありません/);

  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-q");
  writeFileSync(join(cwd, "main.ts"), "// base\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  for (const phase of ["run", "reopen", "crash", "recover"]) {
    const electronRun: SpawnSyncReturns<Buffer> = spawnSync(
      electron,
      ["test/desktop.mjs", ...process.argv.slice(2)],
      {
        timeout: PHASE_TIMEOUT_MS,
        killSignal: "SIGKILL",
        stdio: "inherit",
        env: {
          ...process.env,
          PATH:
            join(import.meta.dirname, "fixtures") +
            delimiter +
            process.env.PATH,
          GROVE_TEST_DIR: scratch,
          GROVE_PHASE: phase,
          ADE_WORKTREES: join(scratch, "trees"),
          GROVE_FAKE: "1",
          SHELL: "/bin/sh",
        },
      },
    );
    if (electronRun.error)
      throw Error("起動段階 " + phase + " の試験に失敗しました。", {
        cause: electronRun.error,
      });
    if (phase === "crash") assert.equal(electronRun.signal, "SIGKILL");
    else
      assert.equal(
        electronRun.status,
        0,
        "起動段階 " + phase + " " + (electronRun.signal ?? electronRun.status),
      );
  }
} finally {
  rmSync(scratch, { force: true, recursive: true });
}
