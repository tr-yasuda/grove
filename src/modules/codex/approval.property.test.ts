import assert from "node:assert/strict";
import { fc, test } from "@fast-check/vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import type { AgentEvent, PendingPatch } from "./protocol.ts";
import { ServerRequests } from "./requests.ts";

const fileOperation = "item/fileChange/requestApproval";
const patchLimit = 65_536;
const patchLength = fc.constantFrom(
  0,
  1,
  patchLimit - 1,
  patchLimit,
  patchLimit + 1,
);
const serverChoices = fc.subarray([
  "accept",
  "decline",
  "cancel",
  "acceptForSession",
]);
const rpcId = fc.oneof(
  fc.integer(),
  fc.string({ minLength: 1, maxLength: 16 }),
);

test.prop(
  [
    rpcId,
    serverChoices,
    fc.array(patchLength, { minLength: 1, maxLength: 6 }),
    fc.boolean(),
  ],
  propertySettings(100),
)(
  "保存失敗や承認要求の撤回後もファイル変更の判断は表示した版にのみ適用する",
  (requestId, choices, lengths, withdraw) => {
    const patches = new Map<string, PendingPatch>();
    const prompts: AgentEvent[] = [];
    const replies: object[] = [];
    const requests = new ServerRequests(
      (event) => {
        if (event.kind === "approval") prompts.push(event);
      },
      (reply) => replies.push(reply),
      patches,
    );
    // Keep decline available so even an unavailable patch has a safe resolution.
    const availableDecisions = [...new Set([...choices, "decline"])];
    const obsolete: string[] = [];
    for (const [revision, length] of lengths.entries()) {
      const patch = String(revision).repeat(length);
      patches.set("file", {
        json: patch,
        changes: [{ path: "file", diff: patch }],
      });
      if (!revision)
        assert.equal(
          requests.handle(
            fileOperation,
            { itemId: "file", availableDecisions },
            requestId,
          ),
          true,
        );
      else requests.patchChanged("file", false);
      assert.equal(prompts.length, revision + 1);
      const current = prompts[revision];
      const keyForRevision = current.id;
      assert.ok(keyForRevision);
      for (const key of obsolete)
        assert.throws(() => requests.answer(key, "accept"), /終了/);
      const canAccept =
        choices.includes("accept") && length > 0 && length <= patchLimit;
      assert.equal(current.options?.includes("accept"), canAccept);
      if (canAccept) assert.ok(current.text.endsWith(patch));
      else
        assert.throws(() => requests.answer(keyForRevision, "accept"), /無効/);
      assert.throws(
        () => requests.answer(keyForRevision, "acceptForSession"),
        /無効/,
      );
      assert.throws(
        () =>
          requests.answer(keyForRevision, "decline", () => {
            throw Error("storage failed");
          }),
        /storage failed/,
      );
      assert.deepEqual(replies, []);
      obsolete.push(keyForRevision);
    }
    const latest = obsolete.at(-1);
    assert.ok(latest);
    if (withdraw) requests.resolve(requestId);
    else {
      const decision = prompts.at(-1)?.options?.includes("accept")
        ? "accept"
        : "decline";
      requests.answer(latest, decision);
      assert.deepEqual(replies, [{ id: requestId, result: { decision } }]);
    }
    assert.throws(() => requests.answer(latest, "decline"), /終了/);
    assert.equal(replies.length, withdraw ? 0 : 1);
  },
);
