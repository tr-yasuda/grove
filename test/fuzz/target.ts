import { toUSVString } from "node:util";
import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import {
  CodexFrames,
  FrameError,
  MAX_FRAME_BYTES,
} from "../../src/modules/codex/framing.ts";
import { DecodeError, decodeMessage } from "../../src/modules/codex/decode.ts";
import { TurnActivity } from "../../src/modules/codex/activity.ts";
import { ServerRequests } from "../../src/modules/codex/requests.ts";
import type { AgentEvent } from "../../src/modules/codex/protocol.ts";
import { lineLimit } from "./corpus.ts";

// Independent whole-buffer oracle: latin1 preserves every input byte and
// node:buffer checks complete UTF-8 without the production streaming decoder.
function reference(bytes: Buffer, limit: number) {
  const lines: string[] = [];
  const segments = bytes.toString("latin1").split("\n");
  const tail = segments.pop();
  function accept(segment: string) {
    const data = Buffer.from(segment, "latin1");
    if (data.length > limit || !isUtf8(data)) return false;
    lines.push(data.toString("utf8"));
    return true;
  }
  for (const segment of segments)
    if (!accept(segment.replace(/\r$/, ""))) return { lines, rejected: true };
  return { lines, rejected: !!tail && !accept(tail) };
}

function checkMessage(line: string) {
  let message: ReturnType<typeof decodeMessage>;
  try {
    message = decodeMessage(line);
  } catch (error) {
    if (error instanceof DecodeError) return false;
    throw error;
  }
  const { method, params = {}, id } = message;
  if (method === undefined) return true;
  const emitted: AgentEvent[] = [];
  const emit = (event: AgentEvent) => {
    assert.equal(
      typeof event.text,
      "string",
      "event text must remain a string",
    );
    assert.ok(
      toUSVString(event.text) === event.text,
      "event must round-trip through SQLite UTF-8",
    );
    emitted.push(event);
  };
  const activity = new TurnActivity(emit);
  if (id === undefined) activity.event(method, params);
  else {
    const replies: object[] = [];
    const requests = new ServerRequests(
      emit,
      (reply) => replies.push(reply),
      activity.pendingPatches,
    );
    if (requests.handle(method, params, id)) {
      const first = emitted[0];
      assert.ok(first?.id, "accepted request needs a prompt");
      // Keep answering multi-question requests until the one terminal reply.
      for (const prompt of emitted) {
        assert.ok(prompt.id);
        if (prompt.kind === "approval") {
          assert.ok(prompt.options?.length);
          if (method === "item/fileChange/requestApproval")
            assert.ok(!prompt.options.includes("accept"), "no patch available");
        }
        requests.answer(prompt.id, prompt.options?.[0] ?? "answer");
        assert.throws(() => requests.answer(prompt.id as string, "accept"));
      }
      assert.equal(
        replies.length,
        1,
        "server call should have one terminal reply",
      );
    }
  }
  return true;
}

export function exercise(bytes: Buffer) {
  const limit = bytes.length > lineLimit * 4 ? MAX_FRAME_BYTES : lineLimit;
  const expected = reference(bytes, limit);
  // Nonuniform chunk boundaries depend only on the input so that a saved
  // counterexample can be replayed independently of V8 coverage and the seed.
  for (const split of [false, true]) {
    const lines: string[] = [];
    const frames = new CodexFrames((line) => lines.push(line), limit);
    let rejected = false;
    try {
      if (!split) frames.push(bytes);
      else
        for (let offset = 0; offset < bytes.length;) {
          const size = 1 + (bytes[offset] % 17);
          frames.push(bytes.subarray(offset, offset + size));
          offset += size;
        }
      frames.end();
    } catch (error) {
      if (!(error instanceof FrameError)) throw error;
      rejected = true;
    }
    assert.deepEqual(
      { lines, rejected },
      expected,
      "frame prefix or rejection differs",
    );
  }
  let accepted = 0;
  for (const line of expected.lines) if (checkMessage(line)) accepted++;
  return {
    accepted,
    rejected: expected.lines.length - accepted,
    frameError: expected.rejected,
  };
}
