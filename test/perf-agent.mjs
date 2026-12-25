#!/usr/bin/env node
import assert from "node:assert/strict";
// Local, deterministic protocol peer for streaming workloads. No model calls.
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

assert(process.env.GROVE_BENCH && process.argv[2] === "app-server");
const threadId = `bench${process.pid}`;
const turnId = `turn${process.pid}`;
function emit(method, fields) {
	console.log(
		JSON.stringify({ method, params: { threadId, turnId, ...fields } }),
	);
}
for await (const line of createInterface({ input: process.stdin })) {
	const { id, method } = JSON.parse(line);
	if (id === undefined) continue;
	const result =
		method === "initialize"
			? { userAgent: "benchmark" }
			: method.startsWith("thread/")
				? { thread: { id: threadId }, cwd: process.cwd() }
				: { turn: { id: turnId, status: "inProgress" } };
	console.log(JSON.stringify({ id, result }));
	if (method === "turn/start") {
		for (let i = 0; i < 250; i++) {
			emit("item/agentMessage/delta", {
				itemId: "content",
				delta: `stream${i} `,
			});
			await sleep(20);
		}
		emit("turn/completed", { turn: { id: turnId, status: "completed" } });
	}
}
