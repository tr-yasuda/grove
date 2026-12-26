import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { worktreeEnvironment } from "../../platform/worktreeEnvironment.ts";
import { JsonLines } from "../../platform/jsonLines.ts";
import { checkSubscription } from "./auth.ts";
import { ClaudeRequests } from "./requests.ts";
import { ClaudeMessages } from "./messages.ts";
import type { AgentEvent, ReviewHooks, TurnAgent } from "../execution/agent.ts";

const START_TIMEOUT_MS = 90_000;
const EXIT_GRACE_MS = 3_000;
const unconfirmedTurnError = () =>
  Error(
    "Claude Code の完了を確認できません。履歴と差分を確認してから再送してください。",
  );

export class Claude implements TurnAgent {
  private readonly cwd: string;
  private readonly emit: (event: AgentEvent) => void;
  private readonly saveThread: (thread: string) => void;
  private readonly verifyCheckout: () => Promise<void>;
  private readonly abort = new AbortController();
  private requests?: ClaudeRequests;

  constructor(
    cwd: string,
    emit: (event: AgentEvent) => void,
    saveThread: (thread: string) => void,
    verifyCheckout: () => Promise<void>,
  ) {
    this.verifyCheckout = verifyCheckout;
    this.cwd = cwd;
    this.emit = emit;
    this.saveThread = saveThread;
  }

  interrupt() {
    this.abort.abort();
  }

  close() {
    this.interrupt();
  }

  answer(id: string, value: string, persistDecision: () => void) {
    if (this.abort.signal.aborted || !this.requests)
      throw Error("入力依頼の期限が切れました");
    this.requests.answer(id, value, persistDecision);
  }

  async run(prompt: string, thread?: string, hooks?: ReviewHooks) {
    const { signal } = this.abort;
    const env = worktreeEnvironment(this.cwd);
    env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = "1";
    const session = thread
      ? { option: "--resume", id: z.uuid().parse(thread) }
      : { option: "--session-id", id: randomUUID() };
    await checkSubscription(this.cwd, env, signal);
    signal.throwIfAborted();
    await this.verifyCheckout();
    signal.throwIfAborted();
    await this.runProcess(prompt, session, env, hooks);
  }

  private runProcess(
    prompt: string,
    session: { option: string; id: string },
    env: NodeJS.ProcessEnv,
    review?: ReviewHooks,
  ) {
    const { signal } = this.abort;
    const args = [
      "-p",
      "--setting-sources",
      "user",
      "--strict-mcp-config",
      "--permission-mode",
      "default",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--permission-prompt-tool",
      "stdio",
      session.option,
      session.id,
    ];
    return new Promise<void>((resolve, reject) => {
      const detached = process.platform !== "win32";
      const child = spawn("claude", args, {
        cwd: this.cwd,
        env,
        detached,
        windowsHide: true,
      });
      let confirmed = false;
      let failure: Error | undefined;
      let deadline: NodeJS.Timeout | undefined;
      const fail = (error: Error = unconfirmedTurnError()) => {
        if (failure) return;
        failure = error;
        this.requests = undefined;
        clearTimeout(deadline);
        child.kill("SIGKILL");
      };
      const stop = () =>
        fail(
          new DOMException("Claude Code の実行を中断しました。", "AbortError"),
        );
      signal.addEventListener("abort", stop, { once: true });
      const send = (message: object) =>
        child.stdin.write(JSON.stringify(message) + "\n");
      this.requests = new ClaudeRequests(this.emit, send);
      const messages = new ClaudeMessages(
        session.id,
        this.emit,
        this.saveThread,
        this.requests,
      );
      const frames = new JsonLines((line) => {
        if (failure) return;
        const wasInitialized = messages.initialized;
        messages.receive(line);
        if (!wasInitialized && messages.initialized) clearTimeout(deadline);
        if (messages.completed) {
          // CLI の終了待ちで中断されても、確認済みのレビューを再送対象に戻さない。
          review?.success();
          confirmed = true;
          child.stdin.end();
          deadline = setTimeout(() => fail(), EXIT_GRACE_MS);
        }
      });
      child.once("spawn", () => {
        if (failure) return;
        let sent = false;
        const dispatch = (commit?: () => void) => {
          if (
            failure ||
            sent ||
            signal.aborted ||
            child.exitCode !== null ||
            child.signalCode !== null
          )
            return;
          commit?.();
          sent = true;
          send({ type: "user", message: { role: "user", content: prompt } });
        };
        try {
          if (review)
            void review
              .prepare(dispatch)
              .catch((error: unknown) =>
                fail(error instanceof Error ? error : unconfirmedTurnError()),
              );
          else dispatch();
        } catch (error) {
          fail(error instanceof Error ? error : unconfirmedTurnError());
        }
      });
      child.stderr.resume();
      for (const source of [child, child.stdin, child.stdout, child.stderr])
        source.on("error", () => fail());
      child.stdout.on("data", (chunk: Buffer) => {
        try {
          frames.push(chunk);
        } catch {
          fail();
        }
      });
      // CLI が標準入力の EOF を待つ場合、close まで待つと改行のない result を処理できない。
      child.stdout.once("end", () => {
        try {
          frames.end();
          if (!confirmed) fail();
        } catch {
          fail();
        }
      });
      // 子プロセスがパイプを保持すると close が遅れるため、exit で専用グループを停止する。
      child.once("exit", () => {
        this.requests = undefined;
        if (detached && child.pid && child.pid > 1) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") fail();
          }
        }
        clearTimeout(deadline);
        deadline = setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          fail();
        }, EXIT_GRACE_MS);
      });
      child.once("close", () => {
        clearTimeout(deadline);
        signal.removeEventListener("abort", stop);
        this.requests = undefined;
        if (confirmed) resolve();
        else reject(failure ?? unconfirmedTurnError());
      });
      deadline = setTimeout(() => fail(), START_TIMEOUT_MS);
    });
  }
}
