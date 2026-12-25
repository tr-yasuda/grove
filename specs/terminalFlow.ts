import assert from "node:assert/strict";
import { z } from "zod";
import { OutputFlow } from "../src/modules/terminal/outputFlow.ts";

const halfWindow = "x".repeat(64 * 1024);
const usage = z.int().min(0).max(2);
const operationNames = [
  "receiveOutput",
  "confirmCurrent",
  "confirmExpired",
  "confirmForeign",
  "replaceRenderer",
  "reattachRenderer",
] as const;
const transition = z.tuple([
  usage,
  usage,
  z.int().min(0).max(1),
  z
    .int()
    .min(0)
    .max(operationNames.length - 1),
  usage,
  usage,
]);
function terminal(used: number) {
  let paused = false;
  const flow = new OutputFlow(
    {
      pause() {
        assert(!paused);
        paused = true;
      },
      resume() {
        assert(paused);
        paused = false;
      },
    },
    "current",
  );
  const expired = flow.receive(halfWindow.repeat(2));
  assert(expired);
  flow.acknowledge(expired);
  const receipt = flow.receive(halfWindow.repeat(used));
  assert.equal(paused, used === 2);
  return {
    flow,
    expired,
    receipt,
    check(expected: number) {
      assert.equal(paused, expected === 2);
      if (!paused) {
        flow.receive(halfWindow);
        assert.equal(paused, expected === 1);
      }
    },
  };
}

export function replayTerminalFlow(data: unknown) {
  const cases = z.array(transition).parse(data);
  assert.equal(
    new Set(cases.map((row) => JSON.stringify(row.slice(0, 4)))).size,
    90,
  );
  for (const [left, right, owner, operation, afterLeft, afterRight] of cases) {
    const terminals = [terminal(left), terminal(right)];
    const { flow, receipt, expired } = terminals[owner];
    switch (operationNames[operation]) {
      case "receiveOutput":
        flow.receive(halfWindow);
        break;
      case "confirmCurrent":
        assert(receipt);
        flow.acknowledge(receipt);
        break;
      case "confirmExpired":
        flow.acknowledge(expired);
        break;
      case "confirmForeign": {
        const foreign = terminals[1 - owner];
        flow.acknowledge(foreign.receipt ?? foreign.expired);
        break;
      }
      case "replaceRenderer":
        flow.reconnect("replacement");
        break;
      case "reattachRenderer":
        flow.reconnect("current");
        break;
    }
    terminals[0].check(afterLeft);
    terminals[1].check(afterRight);
  }
}
