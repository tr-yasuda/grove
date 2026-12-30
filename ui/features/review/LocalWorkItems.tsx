import { useState } from "react";
import type { LocalWorkItemOperation } from "../../../src/modules/localWorkItems/contracts.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import {
  type WorkItemAction,
  versionWorkItemAction,
} from "./localWorkItemAction.ts";
import {
  finishWorkItemRecovery,
  readWorkItemDraft,
  recordWorkItemRecovery,
  updateWorkItemDraftTitle,
} from "./localWorkItemRecovery.ts";
import {
  type WorkItemsDraft,
  type WorkItemsSource,
  localWorkItemsTitle,
  WorkItemsDialog,
} from "./LocalWorkItemsDialog.tsx";

const emptyDraft: WorkItemsDraft = { title: "", revision: 0 };
const unconfirmed = tr(
  "保存結果を確認できませんでした。入力を保持しています。",
  "Could not confirm the save. Your input is retained.",
);
function loadDraft(session: string): WorkItemsDraft {
  const saved = readWorkItemDraft(session);
  return saved
    ? {
        ...emptyDraft,
        title: saved.title,
        recovering: saved.pending,
        problem: saved.pending ? unconfirmed : undefined,
      }
    : emptyDraft;
}

export function LocalWorkItems({
  session,
  showing = true,
  source,
}: {
  session: string;
  showing?: boolean;
  source?: WorkItemsSource;
}) {
  const [open, setOpen] = useState<WorkItemsSource & { session: string }>();
  const [drafts, setDrafts] = useState<ReadonlyMap<string, WorkItemsDraft>>(
    new Map(),
  );
  if (open && (open.session !== session || !showing)) setOpen(undefined);
  const draft = drafts.get(session) ?? loadDraft(session);
  function updateDraft(update: (previous: WorkItemsDraft) => WorkItemsDraft) {
    setDrafts((previous) =>
      new Map(previous).set(session, update(previous.get(session) ?? draft)),
    );
  }

  function finish(
    operation: LocalWorkItemOperation,
    outcome:
      | Awaited<ReturnType<typeof call<"saveLocalWorkItem">>>["kind"]
      | "not-saved",
  ) {
    const title =
      outcome === "saved" && operation.kind === "create" ? "" : draft.title;
    finishWorkItemRecovery(session, operation.operationId, title);
    updateDraft((previous) => {
      if (previous.pending !== operation) return previous;
      const problem =
        outcome === "selection-unavailable"
          ? tr(
              "表示していた差分を確認できませんでした。レビューで比較を更新してから追加してください。",
              "Could not verify the displayed diff. Refresh the review comparison before adding it.",
            )
          : outcome === "completed"
            ? tr(
                "この作業項目は完了しています。追加するには再開してください。",
                "This work item is complete. Reopen it to add a diff.",
              )
            : outcome === "stale-state"
              ? tr(
                  "作業項目の状態が変わりました。現在の状態を確認して操作し直してください。",
                  "The work item changed. Check its current status before trying again.",
                )
              : outcome === "not-saved"
                ? tr(
                    "この操作は保存されていません。入力を編集してから保存できます。",
                    "This action was not saved. You can edit your input and save again.",
                  )
                : undefined;
      return {
        title,
        revision: previous.revision + 1,
        itemId: operation.itemId,
        problem,
      };
    });
  }

  async function save(operation: LocalWorkItemOperation, checkOnly = false) {
    updateDraft((previous) => ({
      ...previous,
      pending: operation,
      saving: true,
      problem: undefined,
    }));
    try {
      if (checkOnly) {
        const saved = await call(
          "localWorkItemSaveResult",
          session,
          operation.operationId,
        );
        finish(operation, saved ? "saved" : "not-saved");
      } else {
        const result = await call("saveLocalWorkItem", session, operation);
        finish(operation, result.kind);
      }
    } catch {
      updateDraft((previous) =>
        previous.pending !== operation
          ? previous
          : {
              ...previous,
              saving: false,
              problem: unconfirmed,
            },
      );
    }
  }

  async function prepare(action: WorkItemAction) {
    updateDraft((previous) => ({
      ...previous,
      saving: true,
      problem: undefined,
    }));
    let operation: LocalWorkItemOperation;
    try {
      operation = await versionWorkItemAction(action);
    } catch {
      updateDraft((previous) => ({
        ...previous,
        saving: false,
        problem: tr(
          "差分の内容を確認できませんでした。",
          "Could not verify the diff contents.",
        ),
      }));
      return;
    }
    try {
      await recordWorkItemRecovery(session, operation, draft.title);
    } catch {
      finishWorkItemRecovery(session, operation.operationId, draft.title);
      updateDraft((previous) => ({
        ...previous,
        saving: false,
        problem: tr(
          "復旧用の入力を保存できませんでした。入力を保持しています。",
          "Could not store the recovery copy. Your input is retained.",
        ),
      }));
      return;
    }
    await save(operation);
  }

  async function checkRecovered() {
    const operation = draft.recovering;
    if (!operation || draft.saving) return;
    updateDraft((previous) => ({
      ...previous,
      saving: true,
      problem: undefined,
    }));
    try {
      const item = await call(
        "localWorkItemSaveResult",
        session,
        operation.operationId,
      );
      const title = operation.creating && item ? "" : draft.title;
      finishWorkItemRecovery(session, operation.operationId, title);
      updateDraft((previous) => ({
        title,
        revision: previous.revision + 1,
        itemId: item?.id,
        problem: item
          ? undefined
          : tr(
              "この操作は保存されていません。入力を編集してから保存できます。",
              "This action was not saved. You can edit your input and save again.",
            ),
      }));
    } catch {
      updateDraft((previous) => ({
        ...previous,
        saving: false,
        problem: unconfirmed,
      }));
    }
  }

  if (!session || !showing) return null;
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen({ ...source, session })}
      >
        {localWorkItemsTitle}
      </button>
      {open?.session === session && (
        <Modal title={localWorkItemsTitle} close={() => setOpen(undefined)}>
          <WorkItemsDialog
            key={session}
            session={session}
            source={open}
            draft={draft}
            setTitle={(title) => {
              let problem: string | undefined;
              try {
                updateWorkItemDraftTitle(session, title);
              } catch {
                problem = tr(
                  "復旧用の入力を更新できませんでした。",
                  "Could not update the recovery copy.",
                );
              }
              updateDraft((previous) => ({ ...previous, title, problem }));
            }}
            save={prepare}
            retry={save}
            checkRecovered={checkRecovered}
            close={() => setOpen(undefined)}
          />
        </Modal>
      )}
    </>
  );
}
