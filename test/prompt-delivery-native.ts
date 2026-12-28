import assert from "node:assert/strict";
import {
  execFileSync,
  spawnSync,
  type SpawnSyncReturns,
} from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const PHASE_TIMEOUT_MS = 30_000;
const electron: unknown = createRequire(import.meta.url)("electron");
if (typeof electron !== "string") throw Error("Node.js から実行してください。");
const scratch = mkdtempSync(join(tmpdir(), "grove-prompt-delivery-"));
try {
  const repo = join(scratch, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "main.ts"), "// base\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const cases = [
    { accepted: "1", locale: "ja" },
    { accepted: "0", locale: "ja" },
  ];
  if (process.env.GROVE_PROMPT_RECOVERY_SCREENSHOTS)
    cases.push({ accepted: "0", locale: "en" });
  for (const { accepted, locale } of cases) {
    for (const phase of ["crash", "recover"]) {
      const run: SpawnSyncReturns<Buffer> = spawnSync(
        electron,
        [
          join(import.meta.dirname, "prompt-delivery.mjs"),
          ...process.argv.slice(2),
        ],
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
            GROVE_ACCEPTED: accepted,
            GROVE_PROMPT_RECOVERY_LOCALE: locale,
            GROVE_FAKE: "1",
            ADE_WORKTREES: join(scratch, "trees"),
          },
        },
      );
      assert.ifError(run.error);
      if (phase === "crash") assert.equal(run.signal, "SIGKILL");
      else assert.equal(run.status, 0);
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
