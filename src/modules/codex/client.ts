import { updateUsage, tokenMethod, limitsMethod, type Usage } from "./usage.ts";
import type { ReviewHooks, TurnAgent } from "../execution/agent.ts";
import { logger } from "../../platform/logger.ts";
import { worktreeEnvironment } from "../../platform/worktreeEnvironment.ts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { CodexFrames } from "./framing.ts";
import { decodeMessage } from "./decode.ts";
import { realpathSync } from "node:fs";

import type {
  AgentEvent,
  ServerMessage,
  ServerParams,
  RequestId,
  Turn,
} from "./protocol.ts";
import { TurnActivity } from "./activity.ts";
import { ServerRequests } from "./requests.ts";
import { AUTHENTICATION_REJECTED } from "./errors.ts";

// Each server process receives each of these client requests at most once.
const requestIds = { initialize: 1, thread: 2, turn: 3, interrupt: 4 } as const;
const METHOD_NOT_FOUND = -32601;
const EXIT_GRACE_MS = 3_000;
// A subprocess can retain the server pipes after exit. Allow final JSON lines
// to drain, then detach our pipe ends without signalling unrelated children.
const PIPE_DRAIN_TIMEOUT_MS = 1_000;
const START_TIMEOUT_MS = 90_000;
const INTERRUPT_TIMEOUT_MS = 10_000;
// Limit data held while turn/start is outstanding. An unsolicited notification
// cannot establish the identity of our turn on a resumed thread.
const MAX_EARLY_EVENTS = 128;
const MAX_EARLY_EVENT_BYTES = 2 * 1024 * 1024;

const aborted = () =>
  Object.assign(new Error("Codex の実行を中断しました。"), {
    name: "AbortError",
  });

// A process owns exactly one turn. Resuming by thread ID keeps unrelated
// sessions independent and avoids stale requests surviving process restarts.
export class Codex implements TurnAgent {
  private usage: Usage = { quotas: [] };
  private readonly onUsage?: (method: string, usage: Usage) => void;
  private cwd: string;
  private emit: (event: AgentEvent) => void;
  private saveThread: (id: string) => void;
  private readonly verifyCheckout: () => Promise<void>;
  private child?: ChildProcessWithoutNullStreams;
  private thread?: string;
  private turn?: string;
  private stopping = false;
  private dispatched = false;
  private onSuccess?: () => void;
  private finish?: (error?: Error) => void;
  private activity: TurnActivity;
  private requests: ServerRequests;
  private deadline?: NodeJS.Timeout;

  constructor(
    cwd: string,
    emit: (event: AgentEvent) => void,
    saveThread: (id: string) => void,
    verifyCheckout: () => Promise<void>,
    onUsage?: (method: string, usage: Usage) => void,
  ) {
    this.onUsage = onUsage;
    this.cwd = cwd;
    this.verifyCheckout = verifyCheckout;
    this.emit = emit;
    this.activity = new TurnActivity(emit);
    this.requests = new ServerRequests(
      emit,
      (message) => this.send(message),
      this.activity.pendingPatches,
    );
    this.saveThread = saveThread;
  }

  run(prompt: string, thread?: string, hooks?: ReviewHooks): Promise<void> {
    this.onSuccess = hooks?.success;
    if (this.stopping) return Promise.reject(aborted());
    if (this.child)
      return Promise.reject(
        new Error("この Codex プロセスはすでに使用されています。"),
      );
    return new Promise((resolve, reject) => {
      // Each POSIX server leads a fresh session and process group. Never
      // send a group signal to a server launched in the application group.
      const ownProcessGroup = process.platform !== "win32";
      const child = spawn("codex", ["app-server", "--listen", "stdio://"], {
        cwd: this.cwd,
        env: worktreeEnvironment(this.cwd),
        windowsHide: true,
        detached: ownProcessGroup,
      });
      this.child = child;
      this.finish = (error) => {
        this.finish = undefined;
        clearTimeout(this.deadline);
        this.requests.clear();
        // EOF gives the server a chance to flush the rollout before exit.
        child.stdin.end();
        if (child.pid && child.exitCode === null && !child.signalCode) {
          const timer = setTimeout(() => child.kill("SIGKILL"), EXIT_GRACE_MS);
          timer.unref();
          child.once("close", () => {
            clearTimeout(timer);
            if (error) reject(error);
            else resolve();
          });
        } else if (error) reject(error);
        else resolve();
      };
      this.deadline = setTimeout(
        () => this.finish?.(new Error("Codex の起動がタイムアウトしました。")),
        START_TIMEOUT_MS,
      );
      child.on("error", (err: NodeJS.ErrnoException) =>
        this.finish?.(
          err.code === "ENOENT"
            ? new Error(
                "Codex を起動できません。Grove を起動した環境で codex --version を実行し、Codex CLI のインストールと PATH を確認してください。PATH を変更した場合は Grove を起動し直してください。作業ディレクトリが存在するかも確認してください。",
                { cause: err },
              )
            : err,
        ),
      );
      const unsentGuidance =
        "今回の依頼は送信されていません。Codex の設定と保存先の書き込み権限を確認してから、もう一度依頼してください。";
      child.stdin.on("error", (err: NodeJS.ErrnoException) => {
        if (!this.dispatched && err.code === "EPIPE") {
          this.finish?.(
            new Error("Codex との通信が切れました。" + unsentGuidance, {
              cause: err,
            }),
          );
          return;
        }
        this.finish?.(err);
      });
      child.stdout.on("error", (err) => this.finish?.(err));
      child.stderr.resume();
      child.stderr.on("error", (error) => this.finish?.(error));
      child.once("exit", () => {
        // Even a silent descendant with no open pipes can keep writing.
        // The server has had its graceful EOF window. Signal its remaining
        // group once, at exit, never from a delayed timer or after close.
        const leaderPid = child.pid;
        if (ownProcessGroup && leaderPid !== undefined && leaderPid > 1) {
          try {
            process.kill(-leaderPid, "SIGKILL");
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== "ESRCH")
              logger.warn("Could not stop the Codex process group", { code });
          }
        }
        const drainTimeout = setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
        }, PIPE_DRAIN_TIMEOUT_MS);
        drainTimeout.unref();
        child.once("close", () => clearTimeout(drainTimeout));
      });
      child.on("close", (code, signal) => {
        const reason = `Codex が予期せず終了しました（${signal ?? code}）。`;
        const guidance = this.dispatched ? "" : unsentGuidance;
        this.finish?.(new Error(reason + guidance));
      });
      const earlyEvents: ServerMessage[] = [];
      let earlyEventBytes = 0;
      let initialized = false;
      const frames = new CodexFrames((line) => {
        if (!this.finish) return;
        const message = decodeMessage(line);
        if (message.method) {
          if (this.dispatched && !this.turn) {
            earlyEventBytes += Buffer.byteLength(line);
            if (
              earlyEvents.length >= MAX_EARLY_EVENTS ||
              earlyEventBytes > MAX_EARLY_EVENT_BYTES
            )
              throw Error("ターン ID の確認前に受信したイベントが多すぎます。");
            earlyEvents.push(message);
            return;
          }
          this.handleServerEvent(
            message.method,
            message.params ?? {},
            message.id,
          );
        } else if (message.error) {
          throw new Error(`Codex: ${message.error.message}`);
        } else if (message.id === requestIds.initialize) {
          if (initialized) throw Error("初期化応答が重複しています。");
          initialized = true;
          this.send({ method: "initialized" });
          this.send({
            id: requestIds.thread,
            method: thread ? "thread/resume" : "thread/start",
            params: thread
              ? { cwd: this.cwd, threadId: thread, excludeTurns: true }
              : { cwd: this.cwd },
          });
        } else if (message.id === requestIds.thread) {
          if (!initialized) throw Error("初期化前のスレッド応答です。");
          const result = message.result;
          const id = result?.thread?.id;
          if (!id || (thread && thread !== id))
            throw new Error("Codex のスレッド ID が一致しません。");
          if (
            result?.cwd &&
            realpathSync(result.cwd) !== realpathSync(this.cwd)
          )
            throw new Error("Codex の作業ディレクトリが一致しません。");
          if (this.thread) throw Error("スレッド応答が重複しています。");
          this.thread = id;
          // Re-check the checkout after slow thread/start or resume. A process
          // closed while awaiting Git cannot claim notes or send the turn.
          const dispatch = (commit?: () => void) => {
            if (!this.finish || this.stopping || this.dispatched) return;
            commit?.();
            this.dispatched = true;
            this.send({
              id: requestIds.turn,
              method: "turn/start",
              params: {
                threadId: id,
                input: [{ type: "text", text: prompt, text_elements: [] }],
              },
            });
          };
          const prepared = hooks
            ? hooks.prepare(dispatch)
            : this.verifyCheckout().then(() => dispatch());
          void prepared.catch((e) =>
            this.finish?.(e instanceof Error ? e : new Error(String(e))),
          );
        } else if (message.id === requestIds.turn) {
          if (!this.dispatched) throw Error("開始前のターン応答です。");
          if (this.turn) throw Error("ターン応答が重複しています。");
          const turn = message.result?.turn;
          if (typeof turn?.id !== "string" || !turn.id)
            throw new Error("Codex からターン ID が返されませんでした。");
          this.started(turn.id);
          if (!this.stopping) clearTimeout(this.deadline);
          const terminal = turn.status !== "inProgress";
          for (const event of earlyEvents.splice(0)) {
            if (!this.finish) return;
            // A fast turn can finish before turn/start returns. Deliver its
            // buffered output before committing the authoritative result,
            // without reopening a prompt or committing a second time.
            if (
              terminal &&
              (event.id !== undefined || event.method === "turn/completed")
            )
              continue;
            if (event.method)
              this.handleServerEvent(
                event.method,
                event.params ?? {},
                event.id,
              );
          }
          if (terminal) this.completed(turn);
        }
      });
      const receive = (chunk?: Buffer) => {
        if (!this.finish) return;
        try {
          if (chunk) frames.push(chunk);
          else frames.end();
        } catch (error) {
          this.finish?.(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      };
      child.stdout.on("data", receive);
      child.stdout.once("end", () => receive());
      this.send({
        id: requestIds.initialize,
        method: "initialize",
        params: {
          clientInfo: { name: "grove_ade", version: "0.1.0" },
          capabilities: { experimentalApi: true },
        },
      });
    });
  }

  private send(message: object) {
    if (this.finish) this.child?.stdin.write(`${JSON.stringify(message)}\n`);
  }

  interrupt() {
    if (!this.finish || this.stopping) return;
    if (!this.turn) return this.close();
    this.stopping = true;
    this.requests.clear();
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.close(), INTERRUPT_TIMEOUT_MS);
    this.send({
      method: "turn/interrupt",
      id: requestIds.interrupt,
      params: { threadId: this.thread, turnId: this.turn },
    });
  }

  close() {
    this.stopping = true;
    this.finish?.(aborted());
  }

  answer(id: string, value: string, beforeReply?: () => void) {
    if (this.stopping)
      throw new Error("このリクエストはすでに終了しています。");
    this.requests.answer(id, value, beforeReply);
  }
  private started(id: string) {
    if (!this.thread || this.turn === id) return;
    if (this.turn) throw new Error("Codex のターン ID が一致しません。");
    this.turn = id;
    this.saveThread(this.thread);
  }

  private completed(turn: Turn) {
    if (!this.finish) return;
    if (turn.status === "completed") {
      this.onSuccess?.();
      this.finish?.();
      return;
    }
    if (turn.status === "interrupted") {
      this.close();
      return;
    }
    const message = turn.error?.authenticationRejected
      ? AUTHENTICATION_REJECTED +
        " 認証を直したら、このセッションの履歴と作業ツリーを確認してから依頼を送ってください。"
      : (turn.error?.message ??
        `Codex の実行に失敗しました（${turn.status}）。`);
    this.finish(new Error(message));
  }

  private handleServerEvent(
    method: string,
    params: ServerParams,
    id?: RequestId,
  ) {
    if (id !== undefined) {
      if (
        this.dispatched &&
        params.threadId === this.thread &&
        this.thread &&
        this.turn &&
        params.turnId === this.turn &&
        !this.stopping
      ) {
        if (this.requests.handle(method, params, id)) return;
      }
      this.send({
        id,
        error: {
          code: METHOD_NOT_FOUND,
          message: "Unsupported or inactive request",
        },
      });
      this.emit({
        kind: "warning",
        text: `リクエストを拒否しました（${method}）。`,
      });
      return;
    }
    if (method === tokenMethod || method === limitsMethod) {
      if (this.stopping) return;
      const next = updateUsage(
        this.usage,
        method,
        params,
        this.thread,
        this.turn,
        Date.now(),
      );
      if (next !== this.usage) {
        this.usage = next;
        this.onUsage?.(method, next);
      }
      return;
    }
    if (!this.dispatched) return;
    if (params.threadId && params.threadId !== this.thread) return;
    if (this.turn && params.turnId && this.turn !== params.turnId) return;
    if (
      method.startsWith("item/") &&
      (params.threadId !== this.thread || params.turnId !== this.turn)
    )
      return;
    if (
      (method === "turn/completed" || method === "serverRequest/resolved") &&
      params.threadId !== this.thread
    )
      return;
    if (
      method === "turn/completed" &&
      params.turn &&
      this.turn === params.turn.id
    )
      this.completed(params.turn);

    if (method === "serverRequest/resolved")
      this.requests.resolve(params.requestId);
    const patchId =
      method === "item/fileChange/patchUpdated"
        ? params.itemId
        : params.item?.type === "fileChange"
          ? params.item.id
          : undefined;
    const previousPatch = patchId && this.activity.pendingPatches.get(patchId);
    this.activity.event(method, params);
    if (
      patchId &&
      (method === "item/completed" ||
        previousPatch !== this.activity.pendingPatches.get(patchId))
    )
      this.requests.patchChanged(patchId, method === "item/completed");
  }
}
