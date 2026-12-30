import { useLayoutEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { editorError } from "../editor/editorStyles.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { fileChangeLabel } from "./diffPathLabel.ts";
import { GitCommitHistory } from "./GitCommitHistory.tsx";
import {
  type StagedCommitTarget,
  writeStagedCommitRecovery,
} from "./stagedCommitRecovery.ts";

export const stagedCommitTitle = tr("コミットを準備", "Prepare commit");
export const stagedCommitRecoveryTitle = tr(
  "コミットの結果を確認",
  "Check commit result",
);

type Listing = Awaited<ReturnType<typeof call<"gitStagedChanges">>>;
type Preview = Awaited<ReturnType<typeof call<"gitStagedCommitPreview">>>;
type Failure = Extract<
  Awaited<ReturnType<typeof call<"gitStagedCommit">>>,
  { status: "failed" }
>["reason"];
type Attempt = StagedCommitTarget & {
  status: "saving" | "running" | "unknown";
};
export type StagedCommitDraft = {
  subject: string;
  body: string;
  attempt?: Attempt;
};
export const emptyStagedCommitDraft: StagedCommitDraft = {
  subject: "",
  body: "",
};

type Confirmation = {
  preview: Preview;
  message: string;
  files: Listing["files"];
};
type Step =
  | { kind: "draft" | "checking" | "preview-failed" | "recovery-unavailable" }
  | { kind: "confirm"; confirmation: Confirmation }
  | { kind: "failed"; reason: Failure }
  | { kind: "committed"; commit: string; branchChanged?: string };

const failureText: Record<Failure, string> = {
  stale: tr(
    "確認後にブランチ、HEAD、またはステージ済みの内容が変わりました。",
    "The branch, HEAD, or staged changes changed after review.",
  ),
  unavailable: tr(
    "セッションの作業ツリーを確認できませんでした。",
    "Could not verify the session worktree.",
  ),
  unsupported: tr(
    "現在のブランチや Git の状態では Grove からコミットできません。",
    "Grove cannot commit from the current branch or Git state.",
  ),
  "index-locked": tr(
    "Git のインデックスが使用中です。実行中の Git 操作が終わるのを待ってください。",
    "The Git index is locked. Wait for the Git operation to finish.",
  ),
  "guard-rejected": tr(
    "コミット直前の Git の内容が確認時と一致しませんでした。",
    "The Git state just before committing did not match what you reviewed.",
  ),
  "git-failed": tr(
    "Git がコミットできませんでした。Git の設定、フック、署名を確認してください。",
    "Git could not commit. Check your Git configuration, hooks, and signing.",
  ),
};

function canUseMessage(draft: StagedCommitDraft, message: string) {
  return (
    draft.subject.trim().length > 0 &&
    new TextEncoder().encode(message).length <= 64 * 1024
  );
}

export function StagedCommitDialog({
  session,
  reviewRequest,
  listing,
  draft,
  saveDraft,
  close,
  refresh,
  invalidateReview,
  committed,
}: {
  session: string;
  reviewRequest: string;
  listing?: Listing;
  draft: StagedCommitDraft;
  saveDraft: (next: StagedCommitDraft) => void;
  close: () => void;
  refresh: () => void;
  invalidateReview: () => void;
  committed: () => void;
}) {
  const [step, setStep] = useState<Step>({ kind: "draft" });
  const [history, setHistory] = useState(false);
  const [cleanupRequired, setCleanupRequired] = useState(false);
  const [readHistoryAt, setReadHistoryAt] = useState("");
  const [historyReady, setHistoryReady] = useState<
    "checking" | "ready" | "blocked"
  >();
  const active = useDialogLifetime();
  const heading = useRef<HTMLHeadingElement>(null);
  const subject = useRef<HTMLInputElement>(null);
  const requestInFlight = useRef<"checking" | "committing" | undefined>(
    undefined,
  );
  const composing = useRef(false);
  const startingHistory = useRef(false);
  const displayedRequest = useRef(reviewRequest);
  useLayoutEffect(() => {
    displayedRequest.current = reviewRequest;
  }, [reviewRequest]);
  const { attempt } = draft;
  const mode = attempt?.status ?? step.kind;
  const writingCommit = mode === "saving" || mode === "running";
  const message = draft.body
    ? draft.subject + "\n\n" + draft.body
    : draft.subject;
  const canPreview = canUseMessage(draft, message);

  useLayoutEffect(() => {
    if (mode === "draft") subject.current?.focus();
    else heading.current?.focus();
  }, [mode]);

  function dismiss() {
    if (writingCommit || requestInFlight.current === "committing") return;
    if (step.kind === "checking" || step.kind === "confirm") refresh();
    else close();
  }

  async function confirmContents() {
    if (!listing || !canPreview || requestInFlight.current) return;
    requestInFlight.current = "checking";
    setStep({ kind: "checking" });
    try {
      const preview = await call(
        "gitStagedCommitPreview",
        session,
        reviewRequest,
        message,
      );
      if (active.current)
        setStep({
          kind: "confirm",
          confirmation: { preview, message, files: listing.files },
        });
    } catch {
      if (active.current) setStep({ kind: "preview-failed" });
    } finally {
      requestInFlight.current = undefined;
    }
  }

  async function commitStaged(confirmation: Confirmation) {
    if (requestInFlight.current) return;
    const { preview, message } = confirmation;
    const { branch, head, tree } = preview;
    const target = { branch, head, tree };
    if (!writeStagedCommitRecovery(session, target)) {
      setStep({ kind: "recovery-unavailable" });
      return;
    }
    requestInFlight.current = "committing";
    saveDraft({ ...draft, attempt: { ...target, status: "saving" } });
    try {
      const flush = window.grove.flushDraftStorage;
      if (!flush) throw Error("Storage flush unavailable");
      await flush();
    } catch {
      writeStagedCommitRecovery(session);
      saveDraft(draft);
      if (active.current) setStep({ kind: "recovery-unavailable" });
      requestInFlight.current = undefined;
      return;
    }

    if (!active.current || displayedRequest.current !== reviewRequest) {
      writeStagedCommitRecovery(session);
      saveDraft(draft);
      if (active.current) setStep({ kind: "failed", reason: "stale" });
      requestInFlight.current = undefined;
      return;
    }

    saveDraft({ ...draft, attempt: { ...target, status: "running" } });
    try {
      const result = await call(
        "gitStagedCommit",
        session,
        reviewRequest,
        preview.request,
        message,
      );
      if (active.current) setCleanupRequired(result.cleanupRequired === true);
      if (result.status === "committed") {
        writeStagedCommitRecovery(session);
        saveDraft(emptyStagedCommitDraft);
        if (active.current) {
          setStep({
            kind: "committed",
            commit: result.commit,
            branchChanged: result.branchChanged ? branch : undefined,
          });
          committed();
        }
      } else if (result.status === "failed") {
        writeStagedCommitRecovery(session);
        saveDraft({ subject: draft.subject, body: draft.body });
        if (active.current) setStep({ kind: "failed", reason: result.reason });
      } else {
        saveDraft({ ...draft, attempt: { ...target, status: "unknown" } });
      }
    } catch {
      saveDraft({ ...draft, attempt: { ...target, status: "unknown" } });
    } finally {
      requestInFlight.current = undefined;
    }
  }

  async function openRecoveryHistory() {
    if (startingHistory.current) return;
    startingHistory.current = true;
    setReadHistoryAt("");
    setHistoryReady("checking");
    const ready = await call("gitStagedCommitRecoveryReady", session).catch(
      () => false,
    );
    startingHistory.current = false;
    if (active.current) {
      setHistoryReady(ready ? "ready" : "blocked");
      setHistory(true);
    }
  }

  return (
    <Modal title={stagedCommitTitle} close={dismiss}>
      <section className="dialog relative grid w-[min(680px,94vw)] min-w-0 gap-3 p-3 text-sm sm:p-4">
        <header className="flex flex-wrap items-start justify-between gap-2">
          <h2 ref={heading} tabIndex={-1} className="m-0 text-sm font-semibold">
            {mode === "confirm"
              ? tr("コミット内容を確認", "Review commit")
              : mode === "unknown"
                ? stagedCommitRecoveryTitle
                : stagedCommitTitle}
          </h2>
          {!writingCommit && (
            <button type="button" onClick={dismiss}>
              {tr("差分に戻る", "Back to staged changes")}
            </button>
          )}
        </header>
        {mode === "saving" ? (
          <output>
            {tr("復旧情報を保存しています…", "Saving recovery information…")}
          </output>
        ) : mode === "running" ? (
          <output>{tr("コミットしています…", "Committing…")}</output>
        ) : attempt?.status === "unknown" ? (
          <>
            <div role="alert" className={editorError}>
              {tr(
                "コミットの結果を確認できませんでした。再度コミットする前に、対象ブランチの履歴とステージ済みの差分を確認してください。",
                "Could not confirm the commit result. Check the target branch’s history and the staged changes before committing again.",
              )}
            </div>
            <dl className="m-0 grid min-w-0 gap-2 text-xs">
              <CommitFact
                label={tr("対象ブランチ", "Target branch")}
                value={attempt.branch}
              />
              <CommitFact
                label={tr("実行前の HEAD", "HEAD before committing")}
                value={attempt.head}
              />
              <CommitFact
                label={tr("確認時のツリー", "Reviewed tree")}
                value={attempt.tree}
              />
              {draft.subject && (
                <div className="min-w-0">
                  <dt className="text-grove-dim">{tr("件名", "Subject")}</dt>
                  <dd className="m-0 whitespace-pre-wrap wrap-anywhere">
                    {draft.subject}
                  </dd>
                </div>
              )}
            </dl>
            {step.kind === "recovery-unavailable" && <RecoveryUnavailable />}
            {historyReady === "blocked" && (
              <output className="text-xs text-amber-200">
                {tr(
                  "Git の処理が終わったことを確認できません。処理が終わってからもう一度コミット履歴を開いてください。",
                  "Could not verify that Git has finished. Open commit history again after Git finishes.",
                )}
              </output>
            )}
            <div className="flex flex-wrap gap-2">
              <HistoryButton
                open={() => void openRecoveryHistory()}
                disabled={historyReady === "checking"}
              />
              {readHistoryAt === attempt.branch && (
                <button
                  type="button"
                  onClick={() => {
                    if (!writeStagedCommitRecovery(session)) {
                      setStep({ kind: "recovery-unavailable" });
                      return;
                    }
                    saveDraft({ subject: draft.subject, body: draft.body });
                    refresh();
                  }}
                >
                  {tr(
                    "履歴を確認したので一覧を更新",
                    "Refresh staged changes after checking history",
                  )}
                </button>
              )}
            </div>
          </>
        ) : step.kind === "draft" ? (
          <form
            className="grid min-w-0 gap-3"
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onSubmit={(event) => {
              event.preventDefault();
              if (!composing.current) void confirmContents();
            }}
          >
            <label className="grid min-w-0 gap-1">
              <span>{tr("件名", "Subject")}</span>
              <input
                ref={subject}
                data-dialog-initial-focus
                className="m-0! min-w-0 rounded"
                value={draft.subject}
                onChange={(event) =>
                  saveDraft({ ...draft, subject: event.currentTarget.value })
                }
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    (composing.current || isCompositionKey(event.nativeEvent))
                  )
                    event.preventDefault();
                }}
              />
            </label>
            <label className="grid min-w-0 gap-1">
              <span>{tr("本文（任意）", "Body (optional)")}</span>
              <textarea
                className="min-h-24 w-full min-w-0 resize-y rounded border border-grove-line bg-grove-dark p-2"
                value={draft.body}
                onChange={(event) =>
                  saveDraft({ ...draft, body: event.currentTarget.value })
                }
              />
            </label>
            {draft.subject.trim() && !canPreview && (
              <div role="alert" className={editorError}>
                {tr(
                  "メッセージは 64 KiB 以下にしてください。",
                  "Keep the message within 64 KiB.",
                )}
              </div>
            )}
            <button
              type="submit"
              className="justify-self-start border border-grove-line text-grove-green"
              disabled={!canPreview || !listing}
            >
              {tr("コミット内容を確認", "Review commit")}
            </button>
          </form>
        ) : step.kind === "checking" ? (
          <output>
            {tr(
              "現在のステージ済みの内容を照合しています…",
              "Checking the current staged changes…",
            )}
          </output>
        ) : step.kind === "preview-failed" || step.kind === "failed" ? (
          <>
            <div role="alert" className={editorError}>
              {step.kind === "failed"
                ? failureText[step.reason]
                : tr(
                    "コミット内容を確認できませんでした。Git 2.54 以降を使い、セッション専用ブランチにいることと、競合やマージなどの進行中の Git 操作がないことを確認してください。",
                    "Could not review the commit. Use Git 2.54 or later, check out the session branch, and check for conflicts or in-progress Git operations such as a merge.",
                  )}{" "}
              {tr(
                "下書きを保持しました。Git の状態を確認し、一覧を更新して内容を確認し直してください。",
                "Your draft is kept. Check the Git state, refresh the list, and review the changes again.",
              )}
            </div>
            <button
              type="button"
              className="justify-self-start"
              onClick={refresh}
            >
              {tr("一覧を更新して戻る", "Refresh staged changes and go back")}
            </button>
          </>
        ) : step.kind === "recovery-unavailable" ? (
          <>
            <RecoveryUnavailable />
            <button
              type="button"
              className="justify-self-start"
              onClick={refresh}
            >
              {tr("一覧を更新して戻る", "Refresh staged changes and go back")}
            </button>
          </>
        ) : step.kind === "confirm" ? (
          <CommitConfirmation
            confirmation={step.confirmation}
            edit={() => {
              invalidateReview();
              setStep({ kind: "draft" });
            }}
            commit={() => void commitStaged(step.confirmation)}
          />
        ) : step.kind === "committed" ? (
          <>
            <output className="grid min-w-0 gap-1">
              {tr("ローカルにコミットしました。", "Committed locally.")}
              <code className="wrap-anywhere">{step.commit}</code>
            </output>
            {step.branchChanged && (
              <div role="alert" className={editorError}>
                {tr(
                  "作業ツリーのブランチが変わりました。コミット先のブランチを履歴で確認してください。",
                  "The worktree branch changed. Check the destination branch in commit history.",
                )}{" "}
                <code>{step.branchChanged}</code>
              </div>
            )}
            <HistoryButton open={() => setHistory(true)} />
          </>
        ) : null}
        {cleanupRequired && (
          <div role="alert" className={editorError}>
            {tr(
              "Git のコミット処理の後片付けを確認できませんでした。続ける前にセッションのターミナルで git status とコミット履歴を確認してください。",
              "Could not verify cleanup after the Git commit operation. Check git status and commit history in the session terminal before continuing.",
            )}
          </div>
        )}
      </section>
      {history && (
        <GitCommitHistory
          session={session}
          initialChoice={
            attempt
              ? { value: attempt.branch, oid: "" }
              : step.kind === "committed"
                ? step.branchChanged
                  ? { value: step.branchChanged, oid: "" }
                  : { value: "oid", oid: step.commit }
                : undefined
          }
          onLoaded={
            attempt && historyReady === "ready" ? setReadHistoryAt : undefined
          }
          close={() => setHistory(false)}
        />
      )}
    </Modal>
  );
}

function RecoveryUnavailable() {
  return (
    <div role="alert" className={editorError}>
      {tr(
        "コミットの復旧情報を保存できません。Grove のプロファイルに書き込めることを確認してください。下書きは保持しています。",
        "Could not save commit recovery information. Verify that Grove can write to its profile. Your draft is kept.",
      )}
    </div>
  );
}

function CommitFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-grove-dim">{label}</dt>
      <dd className="m-0 font-mono wrap-anywhere">{value}</dd>
    </div>
  );
}

function HistoryButton({
  open,
  disabled,
}: {
  open: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="justify-self-start aria-disabled:opacity-60"
      onClick={disabled ? undefined : open}
      aria-disabled={disabled}
    >
      {tr("コミット履歴を開く", "Open commit history")}
    </button>
  );
}

function CommitConfirmation({
  confirmation,
  edit,
  commit,
}: {
  confirmation: Confirmation;
  edit: () => void;
  commit: () => void;
}) {
  const { preview, files } = confirmation;
  return (
    <>
      <dl className="m-0 grid min-w-0 gap-2 text-xs">
        <CommitFact
          label={tr("対象ブランチ", "Target branch")}
          value={preview.branch}
        />
        <CommitFact
          label={tr("親になる HEAD", "Parent HEAD")}
          value={preview.head}
        />
        <CommitFact
          label={tr("確認時のツリー", "Reviewed tree")}
          value={preview.tree}
        />
      </dl>
      <div className="grid min-w-0 gap-1">
        <span>{tr("コミットメッセージ", "Commit message")}</span>
        <pre className="m-0 max-h-36 min-w-0 overflow-auto rounded border border-grove-line bg-grove-dark p-2 whitespace-pre-wrap wrap-anywhere">
          {preview.message}
        </pre>
      </div>
      <div className="grid min-w-0 gap-1">
        <span>
          {tr(
            `対象のステージ済み変更（${files.length} 件）`,
            `Staged changes to commit (${files.length})`,
          )}
        </span>
        <ul className="m-0 max-h-32 min-w-0 overflow-auto rounded border border-grove-line p-2 text-xs wrap-anywhere">
          {files.map((file, index) => (
            <li key={index} className="font-mono">
              {file.unsupportedLabel ?? fileChangeLabel(file)}
            </li>
          ))}
        </ul>
      </div>
      <p className="m-0">
        {tr(
          "一覧の全変更をローカルにコミットします。Git の設定に従ってフックと署名が実行されます。フックによる作業ファイルの変更は残りますが、フック内の git add は一時インデックスに反映され、セッションにはステージが残りません。Grove は push しません。",
          "Commit every staged change in the list locally. Git runs configured hooks and signing. File changes made by hooks stay in the worktree. Git add from a hook stages in a temporary index, leaving the session index free of those changes. Grove does not push.",
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={edit}>
          {tr("メッセージを編集", "Edit message")}
        </button>
        <button
          type="button"
          className="border border-grove-line text-grove-green"
          onClick={commit}
        >
          {tr("ローカルにコミット", "Commit locally")}
        </button>
      </div>
    </>
  );
}
