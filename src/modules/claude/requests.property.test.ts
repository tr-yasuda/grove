import assert from "node:assert/strict";
import { fc, test } from "@fast-check/vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { ClaudeRequests } from "./requests.ts";
test.prop(
  [fc.string({ minLength: 1 }), fc.boolean(), fc.boolean()],
  propertySettings(60),
)(
  "撤回・再提示の後は同じ要求番号でも古い承認を拒否し、本人が見た内容だけを返す",
  (requestId, cancel, accept) => {
    const keys: string[] = [];
    const sent: object[] = [];
    const requests = new ClaudeRequests(
      (e) => {
        if (e.kind === "approval" && e.id) keys.push(e.id);
      },
      (message) => sent.push(message),
    );
    const request = {
      subtype: "can_use_tool",
      tool_name: "Bash",
      tool_use_id: "tool",
      input: { command: "pwd" },
    };
    requests.receive(requestId, request);
    if (cancel) requests.cancel(requestId);
    requests.receive(requestId, { ...request, input: { command: "ls" } });
    assert.throws(() => requests.answer(keys[0], "accept", () => {}));
    assert.throws(() =>
      requests.answer(keys[1], "accept", () => {
        throw Error("storage");
      }),
    );
    assert.deepEqual(sent, []);
    requests.answer(keys[1], accept ? "accept" : "decline", () => {});
    assert.deepEqual(sent, [
      {
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          response: accept
            ? { behavior: "allow", updatedInput: { command: "ls" } }
            : { behavior: "deny", message: "Permission denied by Grove" },
        },
      },
    ]);
  },
);
