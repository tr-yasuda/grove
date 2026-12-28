import assert from "node:assert/strict";
import { fc, test } from "@fast-check/vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import type { AgentEvent } from "../execution/agent.ts";
import { ClaudeRequests } from "./requests.ts";

test.prop(
  [
    fc.string({ minLength: 1 }),
    fc.boolean(),
    fc.boolean(),
    fc.string({ maxLength: 40 }),
  ],
  propertySettings(60),
)(
  "撤回・再提示の後は同じ要求番号でも古い承認を拒否し、本人が見た内容だけを返す",
  (requestId, cancel, accept, name) => {
    const prompts: AgentEvent[] = [];
    const sent: object[] = [];
    const requests = new ClaudeRequests(
      (e) => {
        if (e.kind === "approval") prompts.push(e);
      },
      (message) => sent.push(message),
    );
    const request = {
      subtype: "can_use_tool",
      tool_name: "Read",
      tool_use_id: "tool",
      input: { file_path: `before/${name}.txt` },
    };
    const updatedInput = { file_path: `after/${name}.txt` };
    requests.receive(requestId, request);
    const before = prompts[0]?.id;
    assert.ok(before);
    if (cancel) {
      requests.cancel(requestId);
      assert.equal(requests.waiting, false);
      assert.deepEqual(sent, []);
    }
    requests.receive(requestId, { ...request, input: updatedInput });
    assert.equal(prompts.length, 2);
    const current = prompts[1].id;
    assert.ok(current && before !== current);
    assert.deepEqual(JSON.parse(prompts[1].text), {
      tool: "Read",
      input: updatedInput,
    });
    assert.throws(() => requests.answer(before, "accept", assert.fail), /期限/);
    assert.throws(
      () =>
        requests.answer(current, "accept", () => {
          throw Error("storage");
        }),
      /storage/,
    );
    assert.deepEqual(sent, []);
    assert.equal(requests.waiting, true);
    let persisted = 0;
    requests.answer(current, accept ? "accept" : "decline", () => {
      assert.deepEqual(sent, []);
      persisted++;
    });
    assert.equal(persisted, 1);
    assert.equal(requests.waiting, false);
    assert.throws(
      () => requests.answer(current, "accept", assert.fail),
      /期限/,
    );
    assert.deepEqual(sent, [
      {
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          response: accept
            ? { behavior: "allow", updatedInput }
            : { behavior: "deny", message: "Permission denied by Grove" },
        },
      },
    ]);
  },
);
