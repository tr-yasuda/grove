import assert from "node:assert/strict";
import { z } from "zod";
import { decodeMessage } from "../src/modules/codex/decode.ts";
import type { AgentEvent } from "../src/modules/codex/protocol.ts";
import { ServerRequests } from "../src/modules/codex/requests.ts";
import { logger } from "../src/platform/logger.ts";

const flag = z.boolean();
const row = z.tuple([flag, flag, flag, flag, flag, flag, flag, flag, flag]);

export function replayPermissions(data: unknown) {
  const cases = z.array(row).length(32).parse(data);
  assert.equal(
    new Set(cases.map((entry) => entry.slice(0, 5).join("/"))).size,
    cases.length,
  );
  for (const [
    network,
    files,
    offerAccept,
    offerDecline,
    accept,
    replied,
    grantNetwork,
    grantFiles,
    turnOnly,
  ] of cases) {
    const choice = accept ? "accept" : "decline";
    const label = `network=${network}, files=${files}, options=${offerAccept}/${offerDecline}, reply=${choice}`;
    const availableDecisions = [
      ...(offerDecline ? ["decline"] : []),
      ...(offerAccept ? ["accept"] : []),
    ];
    const networkPermission = { enabled: true };
    const filePermission = {
      read: ["/tmp/grove-read"],
      write: ["/tmp/grove-write"],
    };
    const request = decodeMessage(
      JSON.stringify({
        id: 42,
        method: "item/permissions/requestApproval",
        params: {
          availableDecisions,
          permissions: {
            network: network ? networkPermission : null,
            fileSystem: files ? filePermission : null,
          },
        },
      }),
    );
    assert(request.method && request.params && request.id !== undefined, label);
    const prompts: AgentEvent[] = [];
    const replies: object[] = [];
    let beforeReply = 0;
    const requests = new ServerRequests(
      (prompt) => prompts.push(prompt),
      (reply) => replies.push(reply),
      new Map(),
    );
    const handled = requests.handle(request.method, request.params, request.id);
    assert.equal(handled, availableDecisions.length > 0, label);
    assert.equal(prompts.length, handled ? 1 : 0, label);
    if (handled) {
      const { kind, id, options } = prompts[0];
      assert(kind === "approval" && id, label);
      assert.deepEqual(options, availableDecisions, label);
      const answer = () =>
        requests.answer(id, choice, () => {
          beforeReply++;
        });
      if (replied) answer();
      else assert.throws(answer, /選択肢/, label);
      requests.clear();
      assert.throws(answer, /終了/, label);
    }
    assert.equal(beforeReply, replied ? 1 : 0, label);
    assert.deepEqual(
      replies,
      replied
        ? [
            {
              id: request.id,
              result: {
                permissions: {
                  ...(grantNetwork ? { network: networkPermission } : {}),
                  ...(grantFiles ? { fileSystem: filePermission } : {}),
                },
                scope: turnOnly ? "turn" : "none",
              },
            },
          ]
        : [],
      label,
    );
  }
  logger.info(
    `権限の要求と応答 ${cases.length} 通りでQuintとCodex応答処理が一致`,
  );
}
