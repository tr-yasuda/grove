import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AgentEvent } from "../execution/agent.ts";

const MAX_APPROVAL_CHARS = 65_536;
const toolRequestSchema = z.object({
  subtype: z.literal("can_use_tool"),
  tool_name: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
  tool_use_id: z.string().min(1),
});
const questionInputSchema = z.object({
  questions: z
    .array(
      z.object({
        question: z.string().min(1),
        options: z.array(
          z.object({ label: z.string(), description: z.string().optional() }),
        ),
        multiSelect: z.boolean().optional(),
      }),
    )
    .min(1),
});

type ToolInput = Record<string, unknown>;
const denied = {
  behavior: "deny",
  message: "Permission denied by Grove",
} as const;
type PendingRequest = {
  requestId: string;
  input: ToolInput;
} & (
  | { kind: "approval" }
  | {
      kind: "input";
      question: string;
      answers: Map<string, string>;
      questionCount: number;
    }
);

export class ClaudeRequests {
  // 同じ要求番号で再提示されたときに古い承認が届かないよう、画面のキーは毎回変える。
  private readonly pending = new Map<string, PendingRequest>();
  private readonly emit: (event: AgentEvent) => void;
  private readonly send: (message: object) => void;

  constructor(
    emit: (event: AgentEvent) => void,
    send: (message: object) => void,
  ) {
    this.emit = emit;
    this.send = send;
  }

  get waiting() {
    return this.pending.size > 0;
  }

  cancel(requestId: string) {
    for (const [id, pending] of this.pending) {
      if (pending.requestId !== requestId) continue;
      this.pending.delete(id);
      this.emit({ kind: "resolved", id, text: "" });
    }
  }

  receive(requestId: string, request: unknown) {
    this.cancel(requestId);
    const parsed = toolRequestSchema.safeParse(request);
    if (!parsed.success) throw Error("Claude Code の未対応の入力要求です。");
    const { tool_name: name, input } = parsed.data;
    const text = JSON.stringify({ tool: name, input }, null, 2);
    if (
      text.length > MAX_APPROVAL_CHARS ||
      name === "ExitPlanMode" ||
      name === "EnterPlanMode"
    ) {
      this.emit({
        kind: "error",
        text: "内容を確認できないか権限モードを変更する操作のため拒否しました。",
      });
      this.respond(requestId, denied);
      return;
    }
    if (name === "AskUserQuestion") {
      this.presentQuestions(requestId, input);
      return;
    }
    const id = randomUUID();
    this.pending.set(id, { kind: "approval", requestId, input });
    this.emit({ kind: "approval", id, text, options: ["accept", "decline"] });
  }

  private presentQuestions(requestId: string, input: ToolInput) {
    const { questions } = questionInputSchema.parse(input);
    // Claude は質問文を回答のキーに使う。同じ質問文があると回答を区別できない。
    if (
      new Set(questions.map(({ question }) => question)).size !==
      questions.length
    ) {
      this.respond(requestId, denied);
      return;
    }
    const answers = new Map<string, string>();
    for (const { question, options, multiSelect } of questions) {
      const id = randomUUID();
      this.pending.set(id, {
        kind: "input",
        requestId,
        input,
        question,
        answers,
        questionCount: questions.length,
      });
      const choices = options.map(({ label, description }) =>
        description ? label + " — " + description : label,
      );
      this.emit({
        kind: "input",
        id,
        text: [question, ...choices].join("\n"),
        options: multiSelect ? undefined : options.map(({ label }) => label),
      });
    }
  }

  answer(id: string, value: string, persistDecision: () => void) {
    const pending = this.pending.get(id);
    if (!pending) throw Error("入力依頼の期限が切れました");
    const { requestId, input } = pending;
    if (pending.kind === "approval") {
      if (value !== "accept" && value !== "decline")
        throw Error("無効な承認操作です。");
      persistDecision();
      if (value === "accept")
        this.respond(requestId, { behavior: "allow", updatedInput: input });
      else this.respond(requestId, denied);
    } else {
      if (!value.trim()) throw Error("回答を入力してください。");
      persistDecision();
      const { answers, question, questionCount } = pending;
      answers.set(question, value);
      if (answers.size === questionCount)
        this.respond(requestId, {
          behavior: "allow",
          updatedInput: { ...input, answers: Object.fromEntries(answers) },
        });
    }
    this.pending.delete(id);
  }

  private respond(
    requestId: string,
    response: typeof denied | { behavior: "allow"; updatedInput: ToolInput },
  ) {
    this.send({
      type: "control_response",
      response: { subtype: "success", request_id: requestId, response },
    });
  }
}
