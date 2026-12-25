// Keep a strict byte limit even when a server never emits LF. Allow room for
// JSON escaping of larger command results without retaining unbounded output.
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const INITIAL_CAPACITY = 4096;
const LF = 0x0a;
const CR = 0x0d;

export class FrameError extends Error {
  override name = "FrameError";
}

export class CodexFrames {
  private readonly emit: (line: string) => void;
  private readonly maxBytes: number;
  private readonly decoder = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  });
  private pending: Buffer = Buffer.alloc(0);
  private length = 0;
  private closed = false;

  constructor(emit: (line: string) => void, maxBytes = MAX_FRAME_BYTES) {
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 0 ||
      maxBytes > MAX_FRAME_BYTES
    )
      throw new RangeError("Invalid Codex frame limit");
    this.emit = emit;
    this.maxBytes = maxBytes;
  }

  push(chunk: Buffer) {
    if (this.closed) throw new FrameError("Codex の出力は終了しています。");
    try {
      let offset = 0;
      while (offset < chunk.length) {
        const newline = chunk.indexOf(LF, offset);
        if (newline === -1) {
          this.append(chunk.subarray(offset));
          return;
        }
        const part = chunk.subarray(offset, newline);
        if (this.length) {
          this.append(part);
          this.emitFrame(this.pending.subarray(0, this.length), true);
          this.length = 0;
        } else this.emitFrame(part, true);
        offset = newline + 1;
      }
    } catch (error) {
      this.closed = true;
      throw error;
    }
  }

  end() {
    if (this.closed) return;
    this.closed = true;
    if (this.length)
      this.emitFrame(this.pending.subarray(0, this.length), false);
  }

  private append(part: Buffer) {
    const required = this.length + part.length;
    // One trailing CR can still be the first half of a split CRLF.
    if (
      required > this.maxBytes + 1 ||
      (required === this.maxBytes + 1 &&
        (part.at(-1) ?? this.pending[this.length - 1]) !== CR)
    )
      throw this.tooLarge();
    if (required > this.pending.length) {
      // Geometric growth bounds both allocations and copy cost for bytewise pipes.
      const capacity = Math.min(
        this.maxBytes + 1,
        Math.max(required, INITIAL_CAPACITY, this.pending.length * 2),
      );
      const grown = Buffer.allocUnsafe(capacity);
      this.pending.copy(grown, 0, 0, this.length);
      this.pending = grown;
    }
    part.copy(this.pending, this.length);
    this.length = required;
  }

  private tooLarge() {
    return new FrameError(
      `Codex の出力が1行の上限（${this.maxBytes} バイト）を超えました。`,
    );
  }
  private emitFrame(bytes: Buffer, terminated: boolean) {
    const payload =
      terminated && bytes.at(-1) === CR ? bytes.subarray(0, -1) : bytes;
    if (payload.length > this.maxBytes) throw this.tooLarge();
    let line: string;
    try {
      line = this.decoder.decode(payload);
    } catch {
      throw new FrameError("Codex の出力が正しい UTF-8 ではありません。");
    }
    this.emit(line);
  }
}
