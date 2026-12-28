import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import { FrameError, JsonLines } from "../../src/platform/jsonLines.ts";

export const lineLimit = 512;
const longOutputLineLimit = 64 * 1024;
export const productionLimit = 16 * 1024 * 1024;

// latin1 preserves each input byte. The oracle uses complete buffers and
// node:buffer's UTF-8 validator independently of the streaming decoder.
function reference(bytes: Buffer, limit: number) {
  const lines: string[] = [];
  const segments = bytes.toString("latin1").split("\n");
  const tail = segments.pop() ?? "";
  function accept(segment: string) {
    const data = Buffer.from(segment, "latin1");
    if (data.length > limit || !isUtf8(data)) return false;
    lines.push(data.toString("utf8"));
    return true;
  }
  for (const segment of segments) {
    if (!accept(segment.replace(/\r$/, ""))) {
      const rejected = { lines, rejected: true };
      return { beforeEnd: rejected, afterEnd: rejected };
    }
  }
  const beforeEnd = {
    lines: [...lines],
    rejected: tail.replace(/\r$/, "").length > limit,
  };
  return { beforeEnd, afterEnd: { lines, rejected: !!tail && !accept(tail) } };
}

export function exerciseFraming(bytes: Buffer) {
  const limit =
    bytes.length > longOutputLineLimit
      ? undefined
      : bytes.length > lineLimit * 4
        ? longOutputLineLimit
        : lineLimit;
  const expected = reference(bytes, limit ?? productionLimit);
  let framedLines: string[] = [];
  for (const split of [false, true]) {
    const lines: string[] = [];
    const collect = (line: string) => lines.push(line);
    const frames =
      limit === undefined
        ? new JsonLines(collect)
        : new JsonLines(collect, limit);
    let rejected = false;
    try {
      if (!split) frames.push(bytes);
      else {
        const splitEnd = limit === undefined ? bytes.length - 1 : bytes.length;
        for (let offset = 0; offset < splitEnd;) {
          const size = (limit === undefined ? 4096 : 1) + (bytes[offset] % 17);
          const end = Math.min(offset + size, splitEnd);
          frames.push(bytes.subarray(offset, end));
          offset = end;
        }
        if (limit === undefined) frames.push(bytes.subarray(splitEnd));
      }
    } catch (error) {
      if (!(error instanceof FrameError)) throw error;
      rejected = true;
    }
    assert.deepEqual(
      { lines, rejected },
      expected.beforeEnd,
      "frame prefix or rejection before EOF differs",
    );
    try {
      frames.end();
    } catch (error) {
      if (!(error instanceof FrameError)) throw error;
      rejected = true;
    }
    assert.deepEqual(
      { lines, rejected },
      expected.afterEnd,
      "frame prefix or rejection at EOF differs",
    );
    assert.throws(() => frames.push(Buffer.from("\n")), FrameError);
    if (split) framedLines = lines;
  }
  return { lines: framedLines, frameError: expected.afterEnd.rejected };
}
