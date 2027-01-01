import { runNativeJourney } from "./fixtures/nativeJourney.ts";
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
  "markdown-pdf-native.ts",
  "sqlite-snapshot-native.ts",
  "binary-comparison-native.ts",
  "java-run-native.ts",
  "cli-open-native.ts",
  "cli-compare-native.ts",
  "flyway-migrations-native.ts",
  "prompt-delivery-native.ts",
  "kubernetes-pods-native.ts",
  ...(process.platform === "linux" ? ["vite-preview-native.ts"] : []),
]) {
  process.stdout.write(`開始: ${journey}\n`);
  await runNativeJourney(
    join(import.meta.dirname, journey),
    process.argv.slice(2),
    2 * PHASE_TIMEOUT_MS,
  );
  process.stdout.write(`完了: ${journey}\n`);
}
const scratch = mkdtempSync(join(tmpdir(), "grove-native-"));
const cwd = join(scratch, "repo");
try {
  mkdirSync(join(scratch, "test"));
  const entries = ["desktop.mjs", "prompt-delivery.mjs", "perf-window.mjs"];
  for (const name of [...entries, "loadTestApp.mjs"])
    copyFileSync(join(import.meta.dirname, name), join(scratch, "test", name));
  const checkStartupFailure = (
    expected: RegExp,
    probes = entries,
    benchmarkRoot = scratch,
  ) => {
    for (const entry of probes) {
      const run: SpawnSyncReturns<string> = spawnSync(
        electron,
        [
          join(scratch, "test", entry),
          "--user-data-dir=" + join(scratch, "probe-profile"),
          ...process.argv.slice(2),
        ],
        {
          timeout: PHASE_TIMEOUT_MS,
          killSignal: "SIGKILL",
          encoding: "utf8",
          env: {
            ...process.env,
            GROVE_TEST_DIR: scratch,
            GROVE_FAKE: "1",
            BENCH_ROOT: benchmarkRoot,
            GROVE_BENCH: scratch,
          },
        },
      );
      if (run.error)
        throw Error(`${entry} の起動試験に失敗しました。\n${run.stderr}`, {
          cause: run.error,
        });
      assert.equal(run.status, 1, run.stderr);
      assert.match(run.stderr, /試験アプリの読み込みに失敗しました。/);
      assert.match(run.stderr, expected);
    }
  };
  const desktop = join(scratch, "out", "desktop.js");
  const logger = join(scratch, "out", "platform", "logger.js");
  mkdirSync(join(scratch, "out", "platform"), { recursive: true });
  writeFileSync(join(scratch, "package.json"), '{"type":"module"}');
  writeFileSync(desktop, 'import "./grove-missing-package.js";');
  checkStartupFailure(/ERR_MODULE_NOT_FOUND.*grove-missing-package/);
  writeFileSync(desktop, 'throw Error("startup fixture");');
  checkStartupFailure(/startup fixture[\s\S]*desktop\.js:1:/);
  writeFileSync(desktop, "throw Object.create(null);");
  checkStartupFailure(/例外を文字列に変換できません/);
  writeFileSync(desktop, "export function start() {}");
  checkStartupFailure(/ERR_MODULE_NOT_FOUND.*logger\.js/);
  writeFileSync(logger, "export {};");
  checkStartupFailure(/logger\.js の logger を使用できません/);
  writeFileSync(logger, "export const logger = console;");
  writeFileSync(desktop, "export {};");
  checkStartupFailure(/desktop\.js に start がありません/);

  const benchmark = join(scratch, "benchmark");
  mkdirSync(join(benchmark, "out"), { recursive: true });
  writeFileSync(
    join(benchmark, "out", "desktop.js"),
    'throw Symbol("benchmark fixture");',
  );
  checkStartupFailure(
    /Symbol\(benchmark fixture\)/,
    ["perf-window.mjs"],
    benchmark,
  );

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
