import { z } from "zod";
import type { AgentEvent } from "../execution/agent.ts";
import type { ClaudeRequests } from "./requests.ts";

const frameSchema = z.object({
  type: z.string(),
  subtype: z.string().optional(),
  session_id: z.uuid().optional(),
  request_id: z.string().min(1).optional(),
  request: z.unknown().optional(),
  event: z.unknown().optional(),
  message: z.unknown().optional(),
  is_error: z.boolean().optional(),
  stop_reason: z.string().nullish(),
  result: z.string().optional(),
});
const textDeltaSchema = z.object({
  type: z.literal("content_block_delta"),
  delta: z.object({ type: z.literal("text_delta"), text: z.string() }),
});
const assistantSchema = z.object({
  content: z.array(
    z.object({
      type: z.string(),
      name: z.string().optional(),
      text: z.string().optional(),
    }),
  ),
});
const toolResultsSchema = z.object({
  content: z.array(
    z.object({ type: z.string(), is_error: z.boolean().optional() }),
  ),
});

export class ClaudeMessages {
  private readonly sessionId: string;
  private readonly emit: (event: AgentEvent) => void;
  private readonly saveThread: (thread: string) => void;
  private readonly requests: ClaudeRequests;
  // 同じ本文が部分応答、メッセージ確定、ターン結果の順に重複して届く。
  private streamedCurrentMessage = false;
  private hasTurnText = false;
  initialized = false;
  completed = false;
  constructor(
    sessionId: string,
    emit: (event: AgentEvent) => void,
    saveThread: (thread: string) => void,
    requests: ClaudeRequests,
  ) {
    this.sessionId = sessionId;
    this.emit = emit;
    this.saveThread = saveThread;
    this.requests = requests;
  }

  receive(line: string) {
    const message = frameSchema.parse(JSON.parse(line));
    if (this.completed) throw Error("終了後の応答です。");
    if (
      message.session_id !== undefined &&
      message.session_id !== this.sessionId
    )
      throw Error("会話が一致しません。");
    if (message.type === "system" && message.subtype === "init") {
      if (this.initialized || !message.session_id)
        throw Error("初期化に失敗しました。");
      this.saveThread(message.session_id);
      this.initialized = true;
      return;
    }
    if (message.type === "system") return;
    if (!this.initialized) throw Error("会話を開始できません。");
    switch (message.type) {
      case "control_request":
      case "control_cancel_request":
        if (!message.request_id) throw Error("要求 ID がありません。");
        if (message.type === "control_request")
          this.requests.receive(message.request_id, message.request);
        else this.requests.cancel(message.request_id);
        break;
      case "stream_event": {
        const part = textDeltaSchema.safeParse(message.event);
        if (part.success) {
          this.streamedCurrentMessage = true;
          this.hasTurnText = true;
          this.emit({ kind: "delta", text: part.data.delta.text });
        }
        break;
      }
      case "assistant":
        for (const block of assistantSchema.parse(message.message).content) {
          if (
            block.type === "text" &&
            block.text &&
            !this.streamedCurrentMessage
          ) {
            this.hasTurnText = true;
            this.emit({ kind: "delta", text: block.text });
          }
          if (block.type === "tool_use" && block.name)
            this.emit({ kind: "command", text: block.name });
        }
        this.streamedCurrentMessage = false;
        break;
      case "user": {
        const result = toolResultsSchema.safeParse(message.message);
        if (
          result.success &&
          result.data.content.some(
            (block) => block.type === "tool_result" && block.is_error,
          )
        )
          this.emit({
            kind: "error",
            text: "Claude Code のツール操作が拒否されたか失敗しました。",
          });
        break;
      }
      case "result":
        if (
          message.session_id !== this.sessionId ||
          message.subtype !== "success" ||
          message.is_error !== false ||
          message.stop_reason !== "end_turn" ||
          this.requests.waiting
        )
          throw Error("完了を確認できません。");
        if (!this.hasTurnText && message.result)
          this.emit({ kind: "delta", text: message.result });
        this.completed = true;
    }
  }
}
