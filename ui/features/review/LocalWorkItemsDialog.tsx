import { useEffect, useId, useState } from "react";
import type {
  LocalWorkItem,
  LocalWorkItemOperation,
} from "../../../src/modules/localWorkItems/contracts.ts";
import { call } from "../../shared/bridge.ts";
import { Check, Plus } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { fileChangeLabel } from "./diffPathLabel.ts";
import { LocalWorkItemDetails } from "./LocalWorkItemDetails.tsx";
import type {
  DisplayedWorkItemDiff,
  WorkItemAction,
} from "./localWorkItemAction.ts";
import type { PendingWorkItemSave } from "./localWorkItemRecovery.ts";

export type WorkItemsDraft = {
  title: string;
  pending?: LocalWorkItemOperation;
  saving?: boolean;
  problem?: string;
  recovering?: PendingWorkItemSave;
  revision: number;
  itemId?: string;
};

const titleLimit = 240;
export const localWorkItemsTitle = tr("作業項目", "Work items");
const actionClass =
  "inline-flex min-w-0 items-center gap-2 rounded border border-grove-line px-3 py-1.5";
const focusClass =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#74cba8]";
const loadFailed = tr(
  "作業項目を読み込めませんでした。",
  "Could not load the work items.",
);
export type WorkItemsSource = {
  selection?: DisplayedWorkItemDiff;
  comparisonUnsupported?: boolean;
};

export function WorkItemsDialog({
  session,
  source,
  draft,
  setTitle,
  save,
  retry,
  checkRecovered,
  close,
}: {
  session: string;
  source: WorkItemsSource;
  draft: WorkItemsDraft;
  setTitle: (title: string) => void;
  save: (action: WorkItemAction) => Promise<void>;
  retry: (
    operation: LocalWorkItemOperation,
    checkOnly?: boolean,
  ) => Promise<void>;
  checkRecovered: () => Promise<void>;
  close: () => void;
}) {
  const [loaded, setLoaded] = useState<{
    revision: number;
    listing: LocalWorkItem[] | "failed";
  }>();
  const listing = loaded?.listing;
  const [reload, setReload] = useState(0);
  const [picked, setPicked] = useState<string>();
  const [attach, setAttach] = useState(true);
  const titleId = useId();
  const { selection, comparisonUnsupported } = source;
  const { revision, itemId } = draft;
  useEffect(() => {
    let live = true;
    void call("localWorkItems", session).then(
      (next) => {
        if (live) setLoaded({ revision, listing: next });
      },
      () => {
        if (live) setLoaded({ revision, listing: "failed" });
      },
    );
    return () => {
      live = false;
    };
  }, [session, revision, reload]);
  const items = listing === "failed" ? [] : (listing ?? []);
  const selected = items.find((item) => item.id === (picked ?? itemId));
  const pendingSelection =
    draft.pending && "link" in draft.pending
      ? draft.pending.link?.selection
      : undefined;
  const displayedSelection =
    draft.pending?.kind === "create" ? pendingSelection : selection;
  const selectionLabel =
    displayedSelection && fileChangeLabel(displayedSelection);
  const closeLabel = tr("作業項目を閉じる", "Close work items");
  const selectionAvailable = selection && attach;
  const busy = !!draft.pending || !!draft.saving || !!draft.recovering;
  return (
    <section className="dialog flex w-[min(980px,94vw)] max-w-[94vw] flex-col p-0">
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-grove-line bg-[#1a201d] px-4 py-3">
        <h2 className="text-base font-semibold">{localWorkItemsTitle}</h2>
        <button
          type="button"
          className={actionClass}
          aria-label={closeLabel}
          onClick={close}
        >
          {tr("閉じる", "Close")}
        </button>
      </header>
      <div className="grid min-w-0 gap-4 p-4 sm:grid-cols-[minmax(200px,1fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          <form
            className="grid min-w-0 gap-2 border-b border-grove-line pb-3"
            onSubmit={(event) => {
              event.preventDefault();
              const title = draft.title.trim();
              if (busy || !title) return;
              setPicked(undefined);
              void save({
                kind: "create",
                operationId: crypto.randomUUID(),
                itemId: crypto.randomUUID(),
                title,
                link: selectionAvailable
                  ? { id: crypto.randomUUID(), selection }
                  : undefined,
              });
            }}
          >
            <label htmlFor={titleId} className="text-xs text-grove-dim">
              {tr("題名", "Title")}
            </label>
            <input
              id={titleId}
              type="text"
              className={focusClass + " my-0 min-w-0"}
              maxLength={titleLimit}
              value={draft.title}
              onChange={(event) =>
                setTitle(event.target.value.replaceAll("\0", ""))
              }
              readOnly={busy}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  isCompositionKey(event.nativeEvent)
                )
                  event.preventDefault();
              }}
              data-dialog-initial-focus
            />
            {selectionLabel && (
              <label className="flex min-w-0 items-baseline gap-2 text-xs">
                <input
                  type="checkbox"
                  className="!m-0 !w-auto shrink-0 accent-[#74cba8]"
                  checked={
                    draft.pending?.kind === "create"
                      ? !!pendingSelection
                      : attach
                  }
                  disabled={busy}
                  onChange={(event) => setAttach(event.target.checked)}
                />
                <span className="wrap-anywhere">
                  {tr("表示中の差分を記録", "Save the displayed diff")} ·{" "}
                  {selectionLabel}
                </span>
              </label>
            )}
            {comparisonUnsupported && (
              <p>
                {tr(
                  "差分を記録するには、比較元にセッションの基準かチェックポイントを選んでください。",
                  "Choose the session base or a checkpoint as the comparison base to save a diff.",
                )}
              </p>
            )}
            <button
              type="submit"
              className={actionClass + " justify-self-start"}
              disabled={busy || !draft.title.trim()}
            >
              <Plus aria-hidden="true" />
              {tr("作業項目を作成", "Create work item")}
            </button>
          </form>
          {draft.saving && <output>{tr("保存中…", "Saving…")}</output>}
          {draft.problem && (
            <div role="alert" className="grid gap-2 text-sm text-amber-200">
              <span>{draft.problem}</span>
              {pendingSelection && (
                <span className="wrap-anywhere">
                  {fileChangeLabel(pendingSelection)}
                </span>
              )}
              {draft.pending && !draft.saving && (
                <button
                  type="button"
                  className={actionClass + " justify-self-start"}
                  onClick={() => draft.pending && void retry(draft.pending)}
                >
                  {tr("保存を再試行", "Retry save")}
                </button>
              )}
              {(draft.pending || draft.recovering) && !draft.saving && (
                <button
                  type="button"
                  className={
                    actionClass +
                    " justify-self-start text-left whitespace-normal"
                  }
                  onClick={() =>
                    draft.pending
                      ? void retry(draft.pending, true)
                      : void checkRecovered()
                  }
                >
                  {tr("保存状況を確認", "Check save status")}
                </button>
              )}
            </div>
          )}
          {listing === "failed" ? (
            <div className="grid gap-2">
              <span role="alert">{loadFailed}</span>
              <button
                type="button"
                className={actionClass + " justify-self-start"}
                onClick={() => {
                  setLoaded(undefined);
                  setReload((value) => value + 1);
                }}
              >
                {tr("一覧を再取得", "Reload work items")}
              </button>
            </div>
          ) : listing === undefined ? (
            <output>{tr("読み込み中…", "Loading…")}</output>
          ) : items.length ? (
            <ul
              aria-label={localWorkItemsTitle}
              className="m-0 grid min-w-0 list-none gap-1.5 p-0"
            >
              {items.map((item) => (
                <li key={item.id} className="min-w-0">
                  <button
                    type="button"
                    aria-pressed={item.id === selected?.id}
                    className={`${actionClass} ${focusClass} w-full text-left whitespace-normal ${item.id === selected?.id ? "selected" : ""}`}
                    onClick={() => setPicked(item.id)}
                  >
                    {item.done && (
                      <Check
                        aria-hidden="true"
                        className="shrink-0 text-[#74cba8]"
                      />
                    )}
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      {item.title}
                    </span>
                    <span className="shrink-0 text-xs text-grove-dim">
                      {item.done ? tr("完了", "Done") : tr("未完了", "Open")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {tr(
                "このセッションに作業項目はありません。",
                "This session has no work items.",
              )}
            </p>
          )}
        </div>
        {selected && (
          <LocalWorkItemDetails
            key={selected.id}
            session={session}
            item={selected}
            selection={selection}
            pending={busy || loaded?.revision !== revision}
            save={save}
          />
        )}
      </div>
    </section>
  );
}
