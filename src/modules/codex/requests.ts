import { randomUUID } from "node:crypto";
import type {
  AgentEvent,
  PendingPatch,
  ServerParams,
  RequestId,
} from "./protocol.ts";

// A truncated patch cannot be safely approved.
const MAX_APPROVAL_PATCH_CHARS = 65_536;
const APPROVAL_JSON_INDENT = 2;
const FILE_APPROVAL = "item/fileChange/requestApproval";
type PendingPrompt = {
  request: RequestId;
  respond: (value: string, beforeReply?: () => void) => void;
  fileRequest?: ServerParams;
};

export class ServerRequests {
  private prompts = new Map<string, PendingPrompt>();
  private emit: (event: AgentEvent) => void;
  private send: (message: object) => void;
  private pendingPatches: ReadonlyMap<string, PendingPatch>;
  constructor(
    emit: (event: AgentEvent) => void,
    send: (message: object) => void,
    pendingPatches: ReadonlyMap<string, PendingPatch>,
  ) {
    this.emit = emit;
    this.send = send;
    this.pendingPatches = pendingPatches;
  }
  clear() {
    this.prompts.clear();
  }
  answer(id: string, value: string, beforeReply?: () => void) {
    const prompt = this.prompts.get(id);
    if (!prompt) throw new Error("このリクエストはすでに終了しています。");
    prompt.respond(value, beforeReply);
    this.prompts.delete(id);
  }

  resolve(requestId: RequestId | undefined) {
    for (const [key, prompt] of this.prompts) {
      if (prompt.request !== requestId) continue;
      this.prompts.delete(key);
      this.emit({
        kind: "resolved",
        id: key,
        text: "Codex がリクエストを終了しました。",
      });
    }
  }
  // A click on previously rendered text must never approve a revised patch.
  // Keep the server RPC open, but give each revision a new renderer key.
  patchChanged(itemId: string, completed: boolean) {
    // handle() inserts replacement prompts. A live Map iterator would revisit
    // those replacements indefinitely on each patch update.
    const pendingBeforeUpdate = Array.from(this.prompts.values());
    for (const { fileRequest, request } of pendingBeforeUpdate) {
      if (fileRequest?.itemId !== itemId) continue;
      this.resolve(request);
      if (!completed && !this.handle(FILE_APPROVAL, fileRequest, request))
        throw Error("更新された差分を確認できません。");
    }
  }
  handle(method: string, params: ServerParams, request: RequestId) {
    for (const pending of this.prompts.values()) {
      if (pending.request === request)
        throw Error("Codex のリクエスト ID が重複しています。");
    }
    const reply = (result: object) => this.send({ id: request, result });
    const ask = (event: AgentEvent, respond: PendingPrompt["respond"]) => {
      const id = randomUUID();
      this.prompts.set(id, {
        request,
        respond,
        fileRequest: method === FILE_APPROVAL ? params : undefined,
      });
      try {
        this.emit({ ...event, id });
      } catch (error) {
        this.prompts.delete(id);
        throw error;
      }
    };
    if (method === "item/tool/requestUserInput") {
      const questions = params.questions;
      if (!questions?.length || questions.some((question) => question.isSecret))
        return false;
      const answersByQuestion = new Map<string, { answers: string[] }>();
      const askNextQuestion = (questionIndex: number) => {
        const question = questions[questionIndex];
        if (!question)
          return reply({ answers: Object.fromEntries(answersByQuestion) });
        const text = [
          question.question,
          ...(question.options ?? []).map((option) =>
            [option.label, option.description].filter(Boolean).join(" • "),
          ),
        ].join("\n");
        ask({ kind: "input", text }, (value, beforeReply) => {
          if (questionIndex === questions.length - 1) beforeReply?.();
          answersByQuestion.set(question.id, { answers: [value] });
          askNextQuestion(questionIndex + 1);
        });
      };
      askNextQuestion(0);
      return true;
    }
    const isPermissionRequest = method === "item/permissions/requestApproval";
    if (
      !isPermissionRequest &&
      method !== FILE_APPROVAL &&
      method !== "item/commandExecution/requestApproval"
    )
      return false;
    const approvalOptions = (
      isPermissionRequest
        ? ["decline", "accept"]
        : ["decline", "accept", "cancel"]
    ).filter(
      (option) =>
        !params.availableDecisions ||
        params.availableDecisions.includes(option),
    );
    if (!approvalOptions.length) return false;
    let text = `${method + (isPermissionRequest ? "（このターンのみ）" : "")}\n${JSON.stringify(params, null, APPROVAL_JSON_INDENT)}`;
    let fileApproval: AgentEvent["fileApproval"];
    if (method === FILE_APPROVAL) {
      const patch = params.itemId
        ? this.pendingPatches.get(params.itemId)
        : undefined;
      if (patch?.json && patch.json.length <= MAX_APPROVAL_PATCH_CHARS) {
        text += `\n${patch.json}`;
        fileApproval = {
          changes: patch.changes,
          reason: typeof params.reason === "string" ? params.reason : undefined,
        };
      } else {
        text +=
          "\n差分を取得できないか、大きすぎて確認できないため、この変更は許可できません。";
        if (approvalOptions.includes("accept"))
          approvalOptions.splice(approvalOptions.indexOf("accept"), 1);
      }
    }
    if (!approvalOptions.length) return false;
    ask(
      { kind: "approval", text, options: approvalOptions, fileApproval },
      (value, beforeReply) => {
        if (!approvalOptions.includes(value))
          throw new Error("承認の選択肢が無効です。");
        beforeReply?.();
        if (isPermissionRequest) {
          const requestedPermissions = Object.entries(
            params.permissions ?? {},
          ).filter(
            ([, permission]) => permission !== null && permission !== undefined,
          );
          reply({
            permissions:
              value === "accept"
                ? Object.fromEntries(requestedPermissions)
                : {},
            scope: "turn",
          });
        } else reply({ decision: value });
      },
    );
    return true;
  }
}
