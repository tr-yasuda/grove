import assert from "node:assert/strict";
import { fc, test } from "@fast-check/vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import type { AgentEvent } from "../execution/agent.ts";
import { ClaudeMessages } from "./messages.ts";
import { ClaudeRequests } from "./requests.ts";

const sessionId = "12345678-1234-4234-8234-123456789abc";
const textFragment = fc.string({
  unit: "grapheme",
  minLength: 1,
  maxLength: 24,
});
const response = fc.array(
  fc.record({
    text: fc.array(textFragment, { minLength: 1, maxLength: 4 }),
    streamed: fc.boolean(),
    tool: fc.option(fc.constantFrom("Read", "Grep"), { nil: undefined }),
  }),
  { minLength: 1, maxLength: 6 },
);

test.prop([response], propertySettings(100))(
  "部分応答と確定応答が混在しても本文を順に一度ずつ表示する",
  (replies) => {
    const events: AgentEvent[] = [];
    const savedThreads: string[] = [];
    const emit = (event: AgentEvent) => events.push(event);
    const messages = new ClaudeMessages(
      sessionId,
      emit,
      (thread) => savedThreads.push(thread),
      new ClaudeRequests(emit, () =>
        assert.fail("unexpected control response"),
      ),
    );
    const receive = (wire: object) => messages.receive(JSON.stringify(wire));

    receive({ type: "system", subtype: "init", session_id: sessionId });
    assert.deepEqual(savedThreads, [sessionId]);
    assert.deepEqual(events, []);

    for (const { text, streamed, tool } of replies) {
      if (streamed)
        for (const part of text)
          receive({
            type: "stream_event",
            event: {
              type: "content_block_delta",
              delta: { type: "text_delta", text: part },
            },
          });
      receive({
        type: "assistant",
        message: {
          content: [
            { type: "text", text: text.join("") },
            ...(tool ? [{ type: "tool_use", name: tool }] : []),
          ],
        },
      });
      assert.deepEqual(events.splice(0), [
        ...(streamed ? text : [text.join("")]).map((part) => ({
          kind: "delta",
          text: part,
        })),
        ...(tool ? [{ kind: "command", text: tool }] : []),
      ]);
    }

    receive({
      type: "result",
      session_id: sessionId,
      subtype: "success",
      is_error: false,
      stop_reason: "end_turn",
      result: replies.flatMap(({ text }) => text).join(""),
    });
    assert.equal(messages.completed, true);
    assert.deepEqual(events, []);
    assert.deepEqual(savedThreads, [sessionId]);
  },
);
