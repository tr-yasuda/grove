#!/usr/bin/env node
import assert from "node:assert/strict";
// Local, deterministic protocol peer for streaming workloads. No model calls.
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

assert(process.env.GROVE_BENCH && process.argv[2] === "app-server");
const threadId = `bench${process.pid}`;
const turnId = `turn${process.pid}`;
const DELTA_COUNT = process.env.BENCH_BUSY === "1" ? 1000 : 250;
const DELTA_INTERVAL_MS = 20;
function emit(method: string, fields: Record<string, unknown>) {
  process.stdout.write(
    `${JSON.stringify({ method, params: { threadId, turnId, ...fields } })}\n`,
  );
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method }: { id?: number | string; method: string } =
    JSON.parse(line);
  if (id === undefined) continue;
  const result =
    method === "initialize"
      ? { userAgent: "benchmark" }
      : method.startsWith("thread/")
        ? { thread: { id: threadId }, cwd: process.cwd() }
        : { turn: { id: turnId, status: "inProgress" } };
  process.stdout.write(`${JSON.stringify({ id, result })}\n`);
  if (method === "turn/start") {
    for (let deltaIndex = 0; deltaIndex < DELTA_COUNT; deltaIndex++) {
      emit("item/agentMessage/delta", {
        itemId: "content",
        delta: `stream${deltaIndex} `,
      });
      await sleep(DELTA_INTERVAL_MS);
    }
    emit("turn/completed", { turn: { id: turnId, status: "completed" } });
  }
}
