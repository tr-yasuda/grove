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
    fc.constantFrom("accept", "cancel", "decline"),
  ],
  propertySettings(100),
)(
  "保存失敗や承認要求の撤回後もファイル変更の判断は表示した版にのみ適用する",
  (requestId, choices, lengths, withdraw, preferredDecision) => {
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
    let latestOptions: string[] = [];
    for (const [revision, length] of lengths.entries()) {
      const patch = String(revision).repeat(length);
      const changes = [{ path: "file", diff: patch }];
      patches.set("file", {
        json: patch,
        changes,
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
      const canReview = length > 0 && length <= patchLimit;
      const canAccept = choices.includes("accept") && canReview;
      latestOptions = [
        "decline",
        ...(canAccept ? ["accept"] : []),
        ...(choices.includes("cancel") ? ["cancel"] : []),
      ];
      assert.deepEqual(new Set(current.options), new Set(latestOptions));
      assert.deepEqual(
        current.fileApproval?.changes,
        canReview ? changes : undefined,
      );
      if (canReview) assert.ok(current.text.endsWith("\n" + patch));
      if (!canAccept)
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
      const decision = latestOptions.includes(preferredDecision)
        ? preferredDecision
        : "decline";
      requests.answer(latest, decision);
      assert.deepEqual(replies, [{ id: requestId, result: { decision } }]);
    }
    assert.throws(() => requests.answer(latest, "decline"), /終了/);
    assert.equal(replies.length, withdraw ? 0 : 1);
  },
);
