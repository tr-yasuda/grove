import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const receiptPath = process.env.GROVE_DAILY_RECEIPTS;
assert(receiptPath);
assert.deepEqual(process.argv.slice(2), ["app-server", "--listen", "stdio://"]);
const cwd = process.cwd();
const record = (method: string, params: unknown) =>
  appendFileSync(receiptPath, JSON.stringify({ method, cwd, params }) + "\n");

const messages = createInterface({ input: process.stdin });
const input = messages[Symbol.asyncIterator]();
async function receive(method?: string) {
  const line = await input.next();
  assert(!line.done);
  const message = JSON.parse(line.value);
  if (method) assert.equal(message.method, method);
  return message;
}
const send = (message: object) =>
  process.stdout.write(JSON.stringify(message) + "\n");

const init = await receive("initialize");
send({ id: init.id, result: { userAgent: "daily-journey" } });
await receive("initialized");

const threadId = "discount-review";
const thread = await receive();
record(thread.method, thread.params);
assert.equal(thread.params.cwd, cwd);
const resumed = thread.method === "thread/resume";
if (resumed) assert.equal(thread.params.threadId, threadId);
else assert.equal(thread.method, "thread/start");
send({ id: thread.id, result: { thread: { id: threadId }, cwd } });

const start = await receive("turn/start");
record(start.method, start.params);
assert.equal(start.params.threadId, threadId);
const prompt: string = start.params.input[0].text;
assert.match(prompt, resumed ? /15%/ : /20%/);
const filename = "discount.mjs";
assert.equal(
  readFileSync(filename, "utf8"),
  `export const discountPercent = ${resumed ? 20 : 10};\n`,
);
const turnId = resumed ? "review-turn" : "initial-turn";
const turn = { id: turnId, status: "inProgress" };
send({ id: start.id, result: { turn } });
const notify = (method: string, params: object, id?: string) =>
  send({ id, method, params: { threadId, turnId, ...params } });
notify("turn/started", { turn });
const rate = resumed ? 15 : 20;
const change = {
  path: filename,
  kind: { type: "update", move_path: null },
  diff: `@@ -1 +1 @@\n-export const discountPercent = ${resumed ? 20 : 10};\n+export const discountPercent = ${rate};`,
};
if (!resumed) {
  notify("item/started", {
    item: {
      id: "discount-edit",
      type: "fileChange",
      status: "inProgress",
      changes: [change],
    },
  });
  const approvalId = "discount-edit-approval";
  notify(
    "item/fileChange/requestApproval",
    {
      itemId: "discount-edit",
      startedAtMs: Date.now(),
      reason: "割引率を更新します。",
    },
    approvalId,
  );
  const { id, result } = await receive();
  record("approval/reply", { id, result });
  assert.equal(id, approvalId);
  assert.deepEqual(result, { decision: "accept" });
  send({
    method: "serverRequest/resolved",
    params: { threadId, requestId: approvalId },
  });
}
writeFileSync(filename, `export const discountPercent = ${rate};\n`);
record("change/written", { path: filename, rate });
notify("item/completed", {
  item: {
    id: "discount-edit",
    type: "fileChange",
    status: "completed",
    changes: [change],
  },
});
notify("item/completed", {
  item: {
    id: "explanation",
    type: "agentMessage",
    text: resumed
      ? "割引率を15%に修正しました。"
      : "割引率を20%に変更しました。",
  },
});
notify("turn/completed", { turn: { id: turnId, status: "completed" } });
for await (const line of input) {
  const message = JSON.parse(line);
  record(message.method, message.params);
}
