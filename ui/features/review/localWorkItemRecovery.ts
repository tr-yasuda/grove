import type { LocalWorkItemOperation } from "../../../src/modules/localWorkItems/contracts.ts";

export type PendingWorkItemSave = { operationId: string; creating: boolean };
type DraftCopy = { title: string; pending?: PendingWorkItemSave };
const keyFor = (session: string) => `grove.localWorkItemRecovery.${session}`;

function parsePending(saved: unknown): PendingWorkItemSave | undefined {
  if (
    typeof saved === "object" &&
    saved !== null &&
    "operationId" in saved &&
    typeof saved.operationId === "string" &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(saved.operationId) &&
    "creating" in saved &&
    typeof saved.creating === "boolean"
  )
    return { operationId: saved.operationId, creating: saved.creating };
}

export function readWorkItemDraft(session: string): DraftCopy | undefined {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(keyFor(session)) ?? "null",
    );
    if (
      typeof saved === "object" &&
      saved !== null &&
      "title" in saved &&
      typeof saved.title === "string"
    )
      return {
        title: saved.title,
        pending: "pending" in saved ? parsePending(saved.pending) : undefined,
      };
  } catch {
    // A valid saved operation can be recovered independently of the draft copy.
  }
}

export async function recordWorkItemRecovery(
  session: string,
  operation: LocalWorkItemOperation,
  title: string,
) {
  const saved: DraftCopy = {
    title,
    pending: {
      operationId: operation.operationId,
      creating: operation.kind === "create",
    },
  };
  localStorage.setItem(keyFor(session), JSON.stringify(saved));
  await window.grove.flushDraftStorage?.();
}

function writeTitle(session: string, title: string) {
  if (title) localStorage.setItem(keyFor(session), JSON.stringify({ title }));
  else localStorage.removeItem(keyFor(session));
  void window.grove.flushDraftStorage?.().catch(() => {});
}

export function finishWorkItemRecovery(
  session: string,
  operationId: string,
  title: string,
) {
  try {
    if (readWorkItemDraft(session)?.pending?.operationId === operationId)
      writeTitle(session, title);
  } catch {
    // The receipt remains available if the old recovery copy cannot be removed.
  }
}

export function updateWorkItemDraftTitle(session: string, title: string) {
  const saved = readWorkItemDraft(session);
  if (saved && !saved.pending) writeTitle(session, title);
}
