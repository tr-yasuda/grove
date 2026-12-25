import { randomUUID } from "node:crypto";
import type { IPty } from "node-pty";

// xterm parses writes asynchronously. At most this much output plus a final
// PTY chunk may cross IPC per session before the parser confirms consumption.
const OUTPUT_WINDOW_UTF16 = 128 * 1024;
export class OutputFlow {
  private readonly source: Pick<IPty, "pause" | "resume">;
  private unconfirmed = 0;
  private pending?: string;
  private consumer?: string;

  constructor(source: Pick<IPty, "pause" | "resume">, consumer?: string) {
    this.source = source;
    this.consumer = consumer;
  }

  receive(chunk: string) {
    this.unconfirmed += chunk.length;
    if (this.unconfirmed < OUTPUT_WINDOW_UTF16 || this.pending) return;
    this.pending = randomUUID();
    this.source.pause();
    return this.pending;
  }

  acknowledge(token: string) {
    if (!this.pending || token !== this.pending) return;
    this.pending = undefined;
    this.unconfirmed = 0;
    this.source.resume();
  }

  reconnect(consumer?: string) {
    if (this.consumer === consumer) return;
    this.consumer = consumer;
    // A reloaded renderer cannot acknowledge a write sent to the old document.
    this.unconfirmed = 0;
    if (this.pending) this.acknowledge(this.pending);
  }
}
