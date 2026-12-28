import { errorWithMessage } from "./errorWithMessage.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { Claude } from "../src/modules/claude/client.ts";
import type { AgentEvent } from "../src/modules/execution/agent.ts";

const sessionId = "12345678-1234-4234-8234-123456789abc";
const opts = { skip: process.platform === "win32" };

function offlineClaude() {
  const root = mkdtempSync(join(tmpdir(), "grove-claude-client-"));
  const fixture = join(import.meta.dirname, "fixtures");
  vi.stubEnv("PATH", fixture + delimiter + process.env.PATH);
  vi.stubEnv("GROVE_FAKE", "1");
  return root;
}

afterEach(() => vi.unstubAllEnvs());

test(
  "依頼を保存できなければ CLI に送らず、保存の理由を利用者に返す",
  opts,
  async (context) => {
    const root = offlineClaude();
    context.onTestFinished(() =>
      rmSync(root, { recursive: true, force: true }),
    );
    const emit = vi.fn();
    const saveThread = vi.fn();
    const success = vi.fn();
    const client = new Claude(root, emit, saveThread, async () => {});
    await assert.rejects(
      client.run("change greeting", sessionId, {
        prepare: async (dispatch) => {
          dispatch(() => {
            throw Error("依頼の保存に失敗しました");
          });
        },
        success,
      }),
      /依頼の保存に失敗しました/,
    );
    expect(emit).not.toHaveBeenCalled();
    expect(saveThread).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(() => readFileSync(join(root, "hello.ts"))).toThrow(
      errorWithMessage(/ENOENT/),
    );
  },
);

test(
  "送信直前の照合で中断したら依頼を送らず、入力依頼にも回答できない",
  opts,
  async (context) => {
    const root = offlineClaude();
    context.onTestFinished(() =>
      rmSync(root, { recursive: true, force: true }),
    );
    const emit = vi.fn();
    const saveThread = vi.fn();
    const client = new Claude(root, emit, saveThread, async () => {
      client.interrupt();
    });

    await assert.rejects(client.run("change greeting", sessionId), {
      name: "AbortError",
    });
    const persist = vi.fn();
    expect(() => client.answer("expired", "accept", persist)).toThrow(
      errorWithMessage(/期限/),
    );
    expect(persist).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    expect(saveThread).not.toHaveBeenCalled();
    expect(() => readFileSync(join(root, "hello.ts"))).toThrow(
      errorWithMessage(/ENOENT/),
    );
  },
);

test(
  "送信準備の通知が重複しても最初の保存と依頼だけを受け付ける",
  opts,
  async (context) => {
    const root = offlineClaude();
    context.onTestFinished(() =>
      rmSync(root, { recursive: true, force: true }),
    );
    const events: AgentEvent[] = [];
    const savedThreads: string[] = [];
    const success = vi.fn();
    const persist = vi.fn();
    const duplicate = vi.fn();
    const client = new Claude(
      root,
      (event) => events.push(event),
      (thread) => savedThreads.push(thread),
      async () => {},
    );
    await client.run("change greeting", sessionId, {
      prepare: async (dispatch) => {
        dispatch(persist);
        dispatch(duplicate);
      },
      success,
    });
    expect(persist).toHaveBeenCalledOnce();
    expect(duplicate).not.toHaveBeenCalled();
    expect(savedThreads).toEqual([sessionId]);
    expect(events).toEqual([{ kind: "delta", text: "done" }]);
    expect(success).toHaveBeenCalledOnce();
    expect(readFileSync(join(root, "hello.ts"), "utf8")).toBe("Hello");
  },
);
