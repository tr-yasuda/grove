#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const { GROVE_APPROVAL_GIT_GATE: gate, GROVE_APPROVAL_GIT_PATH: realPath } =
  process.env;
assert(gate && realPath);
const args = process.argv.slice(2);
if (args.includes("rev-parse") && args.includes("--absolute-git-dir")) {
  writeFileSync(gate + ".waiting", "");
  const deadline = Date.now() + 15_000;
  while (!existsSync(gate + ".resume")) {
    assert(Date.now() < deadline, "承認時の Git 検査が再開されませんでした");
    await sleep(10);
  }
}

const result = spawnSync("git", args, {
  env: { ...process.env, PATH: realPath },
  stdio: "inherit",
});
if (result.error) throw result.error;
assert(result.status !== null, "承認時の Git 検査が中断されました");
process.exitCode = result.status;
