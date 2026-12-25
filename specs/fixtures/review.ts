#!/usr/bin/env node
// Test-only protocol peer. The parent binds a fresh worktree and log path.
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
const log = process.env.GROVE_REVIEW_TEST_LOG;
assert(log);
const mode = process.env.GROVE_REVIEW_SCENARIO;
function send(message: object) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
const result = (id: number | string, value: object) =>
  send({ id, result: value });
const notify = (method: string, params: object) =>
  send({ method, params: { threadId: "thread", turnId: "turn", ...params } });
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id } = JSON.parse(line);
  if (method === "initialize") result(id, {});
  if (method === "thread/start" || method === "thread/resume") {
    if (mode === "edit")
      writeFileSync("race.txt", "modified after initial check");
    if (mode === "pause") {
      appendFileSync(log, "paused\n");
      continue;
    }
    result(id, { thread: { id: "thread" }, cwd: process.cwd() });
  }
  if (method === "turn/start") {
    appendFileSync(log, mode === "anchor" ? line + "\n" : "dispatch\n");
    if (mode === "disconnect") process.exit(9);
    result(id, { turn: { id: "turn", status: "inProgress" } });
    if (mode !== "interrupt") {
      notify("turn/completed", { turn: { id: "turn", status: "completed" } });
      if (mode === "slowExit") setTimeout(() => process.exit(), 1200);
    }
  }
  if (method === "turn/interrupt") {
    result(id, {});
    notify("turn/completed", { turn: { id: "turn", status: "interrupted" } });
  }
}
