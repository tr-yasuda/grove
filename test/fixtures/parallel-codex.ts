#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { createInterface } from "node:readline";

assert.equal(process.env.GROVE_FAKE, "1");
assert.equal(process.argv[2], "app-server");
const send = (message: object) =>
  process.stdout.write(JSON.stringify(message) + "\n");
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
async function receive(expected?: string) {
  const line = await lines.next();
  assert.ok(!line.done, "Unexpected end of Codex input");
  const message = JSON.parse(line.value);
  if (expected) assert.equal(message.method, expected);
  return message;
}

const init = await receive("initialize");
send({ id: init.id, result: { userAgent: "parallel-test" } });
await receive("initialized");
const thread = await receive();
const cwd = process.cwd();
const threadId = "thread-" + cwd;
assert.equal(thread.params.cwd, cwd);
const resume = thread.method === "thread/resume";
if (resume) assert.equal(thread.params.threadId, threadId);
else assert.equal(thread.method, "thread/start");
const gate = process.env.GROVE_THREAD_GATE;
if (gate) {
  writeFileSync(gate, thread.method);
  const deadline = Date.now() + 10_000;
  while (!existsSync(gate + ".resume")) {
    assert(Date.now() < deadline);
    await sleep(20);
  }
}
send({ id: thread.id, result: { thread: { id: threadId }, cwd } });

const start = await receive("turn/start");
if (gate) writeFileSync(gate + ".sent", start.method);
assert.equal(start.params.threadId, threadId);
const prompt = start.params.input[0].text;
assert.equal(resume, prompt === "resume A");
// The two subprocesses deliberately reuse the same turn and request IDs.
const turnId = "turn";
const notify = (method: string, params: object, id?: number) =>
  send({ method, params: { threadId, turnId, ...params }, id });
const turn = { id: turnId, status: "inProgress" };
send({ id: start.id, result: { turn } });
notify("turn/started", { turn });
const path = "shared.txt";
let status = "completed";
assert.equal(readFileSync(path, "utf8"), "base\n");
if (prompt === "B") {
  notify(
    "item/tool/requestUserInput",
    { questions: [{ id: "label", question: "置換する内容は？" }] },
    42,
  );
  const reply = await receive();
  assert.equal(reply.id, 42);
  const [value] = reply.result.answers.label.answers;
  writeFileSync(path, value + "\n");
} else {
  assert.ok(["A", "resume A", "refuse", "revise"].includes(prompt));
  assert.ok(process.env.GROVE_APPROVAL_LOG);
  notify(
    "item/commandExecution/requestApproval",
    { command: "write A", availableDecisions: ["accept", "decline"] },
    42,
  );
  if (prompt === "revise") {
    const deadline = Date.now() + 10_000;
    while (!existsSync(process.env.GROVE_APPROVAL_LOG + ".revise")) {
      assert(Date.now() < deadline);
      await sleep(20);
    }
    notify("serverRequest/resolved", { requestId: 42 });
    notify(
      "item/commandExecution/requestApproval",
      { command: "write B", availableDecisions: ["accept", "decline"] },
      42,
    );
  }
  const reply = await receive();
  if (reply.method === "turn/interrupt") {
    assert.deepEqual(reply.params, { threadId, turnId });
    send({ id: reply.id, result: {} });
    status = "interrupted";
  } else if (prompt === "refuse" || prompt === "revise") {
    assert.equal(reply.id, 42);
    assert.deepEqual(reply.result, { decision: "decline" });
    appendFileSync(process.env.GROVE_APPROVAL_LOG, "declined\n");
  } else {
    assert.equal(reply.id, 42);
    assert.deepEqual(reply.result, { decision: "accept" });
    appendFileSync(process.env.GROVE_APPROVAL_LOG, "accepted\n");
    writeFileSync(path, "A\n");
  }
}
notify("turn/completed", { turn: { id: turnId, status } });
