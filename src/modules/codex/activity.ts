import type { AgentEvent, TurnItem, ServerParams } from "./protocol.ts";

const MAX_OUTPUT_CHARS = 32_768;
function outputTail(output: string) {
  if (output.length <= MAX_OUTPUT_CHARS) return output;
  const start = output.length - MAX_OUTPUT_CHARS;
  // Decoded messages are well-formed. Skip a low surrogate when the
  // truncation boundary falls inside a pair.
  const tail = output.slice(start);
  return `…\n${/^[\uDC00-\uDFFF]/.test(tail) ? tail.slice(1) : tail}`;
}
const PATCH_JSON_INDENT = 2;
const statuses = new Map([
  ["inProgress", "実行中"],
  ["completed", "完了"],
  ["failed", "失敗"],
  ["declined", "拒否"],
  ["interrupted", "中断"],
]);
function statusText(status?: string) {
  return status && (statuses.get(status) ?? status);
}

export class TurnActivity {
  private emit: (event: AgentEvent) => void;
  private streamedItemIds = new Set<string>();
  readonly pendingPatches = new Map<string, string>();
  constructor(emit: (event: AgentEvent) => void) {
    this.emit = emit;
  }
  event(method: string, params: ServerParams) {
    if (method === "item/fileChange/patchUpdated" && params.itemId)
      this.updatePatch(params.itemId, params.changes);
    if (method === "item/agentMessage/delta" && params.delta) {
      if (params.itemId) this.streamedItemIds.add(params.itemId);
      this.emit({ kind: "delta", text: params.delta });
    }
    if (method === "item/started" || method === "item/completed") {
      if (params.item)
        this.emitTurnItem(params.item, method === "item/completed");
    }
    if (method === "error" || method === "warning")
      this.emit({
        kind: "warning",
        text: params.error?.message ?? params.message ?? method,
      });
  }

  private updatePatch(itemId: string, changes: TurnItem["changes"]) {
    if (!changes?.length) this.pendingPatches.delete(itemId);
    else
      this.pendingPatches.set(
        itemId,
        JSON.stringify(changes, null, PATCH_JSON_INDENT),
      );
  }

  private emitTurnItem(turnItem: TurnItem, completed: boolean) {
    switch (turnItem.type) {
      case "agentMessage":
        if (
          completed &&
          !this.streamedItemIds.delete(turnItem.id) &&
          turnItem.text
        )
          this.emit({ kind: "delta", text: turnItem.text });
        if (completed) this.emit({ kind: "delta", text: "\n\n" });
        break;
      case "commandExecution":
        if (!completed)
          this.emit({ kind: "command", text: turnItem.command ?? "コマンド" });
        else {
          const output = turnItem.aggregatedOutput ?? "";
          this.emit({
            kind: "output",
            text: [
              statusText(turnItem.status),
              turnItem.exitCode !== null && turnItem.exitCode !== undefined
                ? `終了コード ${turnItem.exitCode}`
                : "",
              outputTail(output),
            ]
              .filter(Boolean)
              .join("\n"),
          });
        }
        break;
      case "fileChange":
        this.updatePatch(turnItem.id, completed ? undefined : turnItem.changes);
        this.emit({
          kind: "file",
          text: [
            statusText(turnItem.status),
            ...(turnItem.changes ?? []).map((change) => change.path),
          ].join("\n"),
        });
        break;
      case "mcpToolCall":
      case "dynamicToolCall":
      case "collabAgentToolCall":
      case "webSearch":
        this.emit({
          kind: "tool",
          text: [
            turnItem.server,
            turnItem.tool ?? turnItem.type,
            statusText(turnItem.status),
          ]
            .filter(Boolean)
            .join(" "),
        });
    }
  }
}
