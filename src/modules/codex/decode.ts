import { decodeUsage, tokenMethod, limitsMethod } from "./usage.ts";
import { toUSVString } from "node:util";
import { z } from "zod";
import type { ServerMessage } from "./protocol.ts";

export class DecodeError extends Error {
  override name = "DecodeError";
  constructor(message = "Codex から受信したメッセージが不正です。") {
    super(message);
  }
}

// JSON escapes can encode a lone surrogate even after strict UTF-8 decoding.
const wireString = z.string().refine((value) => toUSVString(value) === value);
const identifier = wireString.min(1);
const requestId = z.union([wireString, z.int()]);
const rpcError = z.object({ message: wireString });
const httpUnauthorized = z.object({ httpStatusCode: z.literal(401) });
const authRejection = z.union([
  z.literal("unauthorized"),
  z.object({ httpConnectionFailed: httpUnauthorized }),
  z.object({ responseStreamConnectionFailed: httpUnauthorized }),
  z.object({ responseStreamDisconnected: httpUnauthorized }),
  z.object({ responseTooManyFailedAttempts: httpUnauthorized }),
]);
const turnError = z
  .object({ message: wireString, codexErrorInfo: z.unknown().optional() })
  .transform(({ message, codexErrorInfo }) =>
    authRejection.safeParse(codexErrorInfo).success
      ? { message, authenticationRejected: true }
      : { message },
  );
const turn = z.object({
  id: identifier,
  status: identifier,
  error: turnError.nullish().transform((error) => error ?? undefined),
});
const reply = z.object({
  thread: z.object({ id: identifier }).optional(),
  cwd: identifier.optional(),
  turn: turn.optional(),
});
const changes = z.array(
  z.looseObject({
    path: identifier,
    diff: wireString.optional(),
  }),
);
const turnItemSchema = z.object({
  id: identifier,
  type: identifier,
  text: wireString.optional(),
  status: wireString.optional(),
  command: wireString.optional(),
  exitCode: z.int().nullish(),
  aggregatedOutput: wireString
    .nullish()
    .transform((output) => output ?? undefined),
  tool: wireString.optional(),
  server: wireString.optional(),
  changes: changes.optional(),
});
const question = z.object({
  id: identifier,
  question: wireString,
  isSecret: z.boolean().optional(),
  options: z
    .array(
      z.object({
        label: wireString,
        description: wireString.optional(),
      }),
    )
    .nullish()
    .transform((options) => options ?? undefined),
});

// These fields are returned to the server on approval. Do not blindly
// round-trip new permission categories that the client does not understand.
const permissionPath = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("path"), path: identifier }),
  z.strictObject({ type: z.literal("glob_pattern"), pattern: identifier }),
  z.strictObject({
    type: z.literal("special"),
    value: z.strictObject({
      kind: z.enum(["root", "minimal", "project_roots", "tmpdir", "slash_tmp"]),
      subpath: identifier.nullish(),
    }),
  }),
]);
const permissions = z.strictObject({
  network: z.strictObject({ enabled: z.boolean().nullable() }).nullish(),
  fileSystem: z
    .strictObject({
      read: z.array(identifier).nullish(),
      write: z.array(identifier).nullish(),
      globScanMaxDepth: z.int().nonnegative().optional(),
      entries: z
        .array(
          z.strictObject({
            path: permissionPath,
            access: z.enum(["read", "write", "deny"]),
          }),
        )
        .optional(),
    })
    .nullish(),
});

// Preserve additional fields in the approval text, including command actions
// and network context. Only nullable fields of the generated protocol accept null.
const params = z.looseObject({
  threadId: identifier.nullish().transform((id) => id ?? undefined),
  turnId: identifier.nullish().transform((id) => id ?? undefined),
  turn: turn.optional(),
  item: turnItemSchema.optional(),
  itemId: identifier.optional(),
  changes: changes.optional(),
  requestId: requestId.optional(),
  questions: z.array(question).optional(),
  permissions: permissions.optional(),
  availableDecisions: z
    .array(z.unknown())
    .nullish()
    .transform((choices) => choices ?? undefined),
  command: wireString.nullish(),
  delta: wireString.optional(),
  error: turnError.optional(),
  willRetry: z.boolean().optional(),
  message: wireString.optional(),
});
const envelope = z.object({
  id: requestId.optional(),
  method: identifier.optional(),
  params: z.unknown().optional(),
  result: reply.optional(),
  error: rpcError.optional(),
});
const notifications = new Set([
  "item/started",
  "item/completed",
  "item/agentMessage/delta",
  "item/fileChange/patchUpdated",
  "turn/completed",
  "serverRequest/resolved",
  "error",
  "warning",
]);
const requests = new Set([
  "item/tool/requestUserInput",
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
]);

// Approval details and patches are pretty-printed. Bound nesting even in
// unknown fields to prevent runaway indentation and recursive serialization.
const MAX_DISPLAY_DEPTH = 32;
function checkDisplayValue(value: unknown, depth = 0): void {
  if (depth > MAX_DISPLAY_DEPTH) throw new DecodeError();
  if (typeof value === "number" && !Number.isFinite(value))
    throw new DecodeError();
  if (typeof value === "string" && toUSVString(value) !== value)
    throw new DecodeError();
  if (value && typeof value === "object") {
    for (const entry of Object.values(value))
      checkDisplayValue(entry, depth + 1);
  }
}

export function decodeMessage(line: string): ServerMessage {
  let payload: unknown;
  try {
    payload = JSON.parse(line);
  } catch {
    throw new DecodeError();
  }
  const decoded = envelope.safeParse(payload);
  if (!decoded.success) throw new DecodeError();
  const { id, method, result, error } = decoded.data;
  if (!method) {
    if (
      id === undefined ||
      (result === undefined) === (error === undefined) ||
      decoded.data.params !== undefined
    )
      throw new DecodeError();
    return error ? { id, error } : { id, result };
  }
  if (result !== undefined || error !== undefined) throw new DecodeError();
  if (id === undefined && (method === tokenMethod || method === limitsMethod)) {
    return { method, params: decodeUsage(method, decoded.data.params) };
  }
  // Unknown requests still reach the client's unsupported-method reply. Their
  // payloads are opaque and must never be interpreted as approval information.
  const request = requests.has(method);
  if (!request && !notifications.has(method))
    return id === undefined ? { method } : { method, id };
  if (request !== (id !== undefined)) throw new DecodeError();
  if (request) checkDisplayValue(decoded.data.params);
  const parsed = params.safeParse(decoded.data.params);
  if (!parsed.success) throw new DecodeError();
  const fields = parsed.data;
  if (
    method === "item/fileChange/requestApproval" &&
    fields.grantRoot !== null &&
    fields.grantRoot !== undefined
  )
    throw new DecodeError(
      "セッション全体への書き込み権限の付与には対応していません。",
    );
  if (method === "item/permissions/requestApproval" && !fields.permissions)
    throw new DecodeError();
  if (method === "item/tool/requestUserInput") {
    const questions = fields.questions;
    if (
      !questions?.length ||
      new Set(questions.map((prompt) => prompt.id)).size !== questions.length
    )
      throw new DecodeError();
  }
  if (method === "turn/completed" && !fields.turn) throw new DecodeError();
  if (method === "item/agentMessage/delta" && fields.delta === undefined)
    throw new DecodeError();
  if (method === "item/fileChange/patchUpdated" && !fields.itemId)
    throw new DecodeError();
  if (
    (method === "item/started" || method === "item/completed") &&
    !fields.item
  )
    throw new DecodeError();
  if (method === "serverRequest/resolved" && fields.requestId === undefined)
    throw new DecodeError();
  const patch =
    method === "item/fileChange/patchUpdated"
      ? fields.changes
      : method === "item/started" && fields.item?.type === "fileChange"
        ? fields.item.changes
        : undefined;
  if (patch) checkDisplayValue(patch);
  if (patch?.some((change) => change.diff === undefined))
    throw new DecodeError();
  return id === undefined
    ? { method, params: fields }
    : { method, id, params: fields };
}
