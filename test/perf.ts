import { soakPlan } from "./performance/soak.ts";
import {
  REFERENCE_FILE_COUNT,
  summarizeWorkflow,
} from "./performance/searchBudget.ts";
// Benchmark launcher. Use a fresh isolated profile and throwaway repositories.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { logger } from "../src/platform/logger.ts";

// Outside Electron the package resolves to its executable path.
const electron: unknown = createRequire(import.meta.url)("electron");
if (typeof electron !== "string") throw Error("Run this launcher via Node.js");
const plan = soakPlan(
  process.env.BENCH_MINUTES,
  process.env.BENCH_SOAK === "1",
);
const FILES_PER_PACKAGE = 100;
const DIFF_LINES = 50_000;
const CHANGE_INTERVAL = 500;
const CHANGE_OFFSET = 200;
const HISTORY_EVENTS = 10_000;

const root = process.env.BENCH_ROOT || join(import.meta.dirname, "..");
const { Service }: typeof import("../src/service.ts") = await import(
  pathToFileURL(join(root, "out/service.js")).href
);
const size = Number(process.env.BENCH_FILES ?? REFERENCE_FILE_COUNT);
if (!Number.isSafeInteger(size) || size < 100 || size > 100000)
  throw Error("BENCH_FILES: 100..100000");
const searchOnly = process.env.BENCH_SEARCH_ONLY === "1";
const parallelTrialCount = 60;
const firstParallelFile = 100;
if (
  !searchOnly &&
  process.env.BENCH_BUSY === "1" &&
  size < firstParallelFile + parallelTrialCount
)
  throw Error(
    "BENCH_BUSY requires BENCH_FILES >= " +
      (firstParallelFile + parallelTrialCount),
  );
const tmp = mkdtempSync(join(tmpdir(), "grove-perf-"));
for (const key of Object.keys(process.env)) {
  if (/^GIT_/i.test(key)) delete process.env[key];
}
const env = {
  ...process.env,
  BENCH_ROOT: root,
  BENCH_CYCLES: String(plan.cycles),
  BENCH_PARALLEL_TRIALS: String(parallelTrialCount),
  BENCH_FIRST_PARALLEL_FILE: String(firstParallelFile),
  BENCH_INTERVAL_MS: String(plan.intervalMs),
  BENCH_FIRST_CHANGE: String(CHANGE_OFFSET),
  GROVE_BENCH: tmp,
  ADE_WORKTREES: join(tmp, "trees"),
  SHELL: "/bin/sh",
  PATH: join(tmp, "bin") + delimiter + process.env.PATH,
};
process.env.ADE_WORKTREES = env.ADE_WORKTREES;
function seed(name: string, files: number) {
  const cwd = join(tmp, name);
  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "-q", "-b", "main");
  writeFileSync(join(cwd, "active.ts"), "export const original = true;\n");
  for (let i = 0; i < files; i++) {
    const group = join(
      cwd,
      "packages",
      String(Math.floor(i / FILES_PER_PACKAGE)),
    );
    if (i % FILES_PER_PACKAGE === 0) mkdirSync(group, { recursive: true });
    writeFileSync(join(group, `entry${i}.ts`), "export const id=1;\n");
  }
  if (files) writeFileSync(join(cwd, "large.ts"), large(false));
  git("add", ".");
  git(
    "-c",
    "user.name=Perf",
    "-c",
    "user.email=perf@example.org",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-qm",
    "base",
  );
  return cwd;
}
function large(changed: boolean) {
  return Array.from(
    { length: DIFF_LINES },
    (_, i) =>
      `export const value${i} = ${changed && i % CHANGE_INTERVAL === CHANGE_OFFSET ? -i : i};`,
  ).join("\n");
}
try {
  const bin = join(tmp, "bin");
  mkdirSync(bin);
  const benchmarkPeer = join(bin, "perf-agent.ts");
  copyFileSync(join(import.meta.dirname, "perf-agent.ts"), benchmarkPeer);
  // Node dispatches its TypeScript loader by the real file extension.
  symlinkSync(benchmarkPeer, join(bin, "codex"));
  chmodSync(join(bin, "codex"), 0o700);
  writeFileSync(join(bin, "package.json"), '{"type":"module"}');
  const profile = join(tmp, "profile");
  mkdirSync(profile);
  const runner = new Service(join(profile, "grove.sqlite"), () => {});
  const repo = seed("large", size),
    small = seed("small", 0);
  for (const name of searchOnly
    ? ["Alpha"]
    : ["Charlie", "Delta", "Bravo", "Alpha"]) {
    const big = ["Bravo", "Alpha"].includes(name);
    const s = await runner.create(big ? repo : small, name);
    writeFileSync(join(s.cwd, "active.ts"), `export const ${name} = true;\n`);
    if (big) writeFileSync(join(s.cwd, "large.ts"), large(true));
    if (name === "Alpha")
      runner.store.atomic(() => {
        for (let n = 0; n < HISTORY_EVENTS; n++)
          runner.store.log(
            s.id,
            n % 2 ? "delta" : "user",
            `history${n} ${"word ".repeat(25)}`,
          );
      });
  }
  runner.store.db.close();
  for (const phase of ["first", "reopen"]) {
    const ms = Date.now();
    execFileSync(
      electron,
      [join(import.meta.dirname, "perf-window.mjs"), ...process.argv.slice(2)],
      {
        timeout:
          phase === "first"
            ? soakPlan(undefined, false).timeoutMs
            : plan.timeoutMs,
        stdio: ["ignore", "inherit", "inherit"],
        env: { ...env, BENCH_PHASE: phase, BENCH_T0: String(ms) },
      },
    );
  }
  const data = JSON.parse(readFileSync(join(tmp, "result.json"), "utf8"));
  const busySearchBudget =
    process.env.BENCH_BUSY === "1" && !searchOnly
      ? summarizeWorkflow(data.busyopen, data.busytyped, size)
      : undefined;
  const searchBudget = searchOnly
    ? undefined
    : summarizeWorkflow(data.soakopen, data.soaktyped, size);
  if (
    process.env.BENCH_REQUIRE_P95 === "1" &&
    (!searchBudget?.passed || busySearchBudget?.passed === false)
  ) {
    logger.error(
      "Search latency budget failed",
      searchBudget,
      busySearchBudget,
    );
    process.exitCode = 1;
  }
  process.stdout.write(
    `${JSON.stringify({ files: size, searchOnly, ...data, searchBudget, busySearchBudget }, null, 2)}\n`,
  );
  // Preserve measurements for diagnosis, but never pass after a focus recovery.
  if (Object.keys(data).some((key) => key.endsWith("miss"))) {
    logger.error("Search focus required intervention");
    process.exitCode = 1;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
