import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { call } from "../../shared/bridge.ts";
import { StageIcon } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { displayDiffPath } from "../review/diffPathLabel.ts";
import { describeStageFailure } from "./failure.ts";
import { IndexDiff } from "./IndexDiff.tsx";
import { StageFiles } from "./StageFiles.tsx";
import { StagePreview } from "./StagePreview.tsx";
import type {
  Listing,
  Preview,
  Selection,
  Undo,
  UndoPreview,
} from "./types.ts";

const title = tr("Git ステージ", "Git staging");
type PreviewTarget =
  | { kind: "file"; file: Selection }
  | { kind: "undo"; record: Undo };
type PreviewResult =
  | { kind: "file"; preview: Preview }
  | { kind: "undo"; preview: UndoPreview; key: string }
  | { kind: "failed"; message: string };

export function FileStaging({
  session,
  worktree,
  disabled,
  refreshIndex,
}: {
  session: string;
  worktree: string;
  disabled: boolean;
  refreshIndex: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (disabled && open) setOpen(false);
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <StageIcon aria-hidden="true" />
        {title}
      </button>
      {open &&
        !disabled &&
        createPortal(
          <FileStagingDialog
            session={session}
            worktree={worktree}
            close={() => setOpen(false)}
            refreshIndex={refreshIndex}
          />,
          document.body,
        )}
    </>
  );
}

function FileStagingDialog({
  session,
  worktree,
  close,
  refreshIndex,
}: {
  session: string;
  worktree: string;
  close: () => void;
  refreshIndex: () => void;
}) {
  const [listing, setListing] = useState<Listing | { error: string }>();
  const [undo, setUndo] = useState<Undo | { error: string }>();
  const [revision, setRevision] = useState(0);
  const [target, setTarget] = useState<PreviewTarget>();
  const [response, setResponse] = useState<{
    target: PreviewTarget;
    result: PreviewResult;
  }>();
  const preview = response?.target === target ? response?.result : undefined;
  const selectedFile = target?.kind === "file" ? target.file : undefined;
  const [busy, setBusy] = useState(false);
  const updating = useRef(false);
  const [message, setMessage] = useState<{ text: string; error?: true }>();
  const current = useDialogLifetime();
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const notice = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (message) notice.current?.focus();
  }, [message]);

  useEffect(() => {
    let current = true;
    void call("fileStagePaths", session).then(
      (result) => {
        if (current) setListing(result);
      },
      (error) => {
        if (current)
          setListing({
            error: describeStageFailure(
              error,
              tr(
                "一覧を読み込めませんでした。作業ツリーを確認して一覧を更新してください。",
                "Could not load the list. Check the worktree and refresh the list.",
              ),
            ),
          });
      },
    );
    void call("fileStageLast", session).then(
      (result) => {
        if (current) setUndo(result);
      },
      (error) => {
        if (current)
          setUndo({
            error: describeStageFailure(
              error,
              tr(
                "元に戻せる操作を確認できませんでした。作業ツリーを確認して一覧を更新してください。",
                "Could not check for an operation to undo. Check the worktree and refresh the list.",
              ),
            ),
          });
      },
    );
    return () => {
      current = false;
    };
  }, [session, revision]);

  useEffect(() => {
    if (!target) return;
    let current = true;
    previewHeading.current?.focus();
    const request: Promise<PreviewResult> =
      target.kind === "file"
        ? call(
            "fileStagePreview",
            session,
            target.file.path,
            target.file.action,
          ).then((preview) => ({ kind: "file", preview }))
        : call("fileStageUndoPreview", session, target.record.key).then(
            (preview) => ({ kind: "undo", preview, key: target.record.key }),
          );
    void request.then(
      (result) => {
        if (current) setResponse({ target, result });
      },
      (error) => {
        if (current)
          setResponse({
            target,
            result: {
              kind: "failed",
              message: describeStageFailure(
                error,
                tr(
                  "プレビューを表示できませんでした。作業ツリーとインデックスを確認し、一覧を更新してください。",
                  "Could not show the preview. Check the worktree and Git index, then refresh the list.",
                ),
              ),
            },
          });
      },
    );
    return () => {
      current = false;
    };
  }, [session, target]);

  function reload() {
    setTarget(undefined);
    setResponse(undefined);
    setListing(undefined);
    setUndo(undefined);
    setRevision((value) => value + 1);
  }

  function select(target: PreviewTarget) {
    setMessage(undefined);
    setResponse(undefined);
    setTarget(target);
  }

  async function updateIndex(
    write: () => Promise<void>,
    action: Selection["action"] | "undo",
  ) {
    if (updating.current) return;
    updating.current = true;
    setBusy(true);
    setMessage(undefined);
    try {
      await write();
      if (current.current)
        setMessage({
          text:
            action === "undo"
              ? tr("直前の操作を元に戻しました。", "Undid the last operation.")
              : tr("インデックスを更新しました。", "Updated the Git index."),
        });
    } catch (error) {
      if (current.current) {
        const summary =
          action === "undo"
            ? tr(
                "元に戻せたか確認できませんでした。",
                "Could not confirm the undo.",
              )
            : tr(
                "操作を確認できませんでした。",
                "Could not confirm the operation.",
              );
        const detail = describeStageFailure(
          error,
          tr(
            "ターミナルで GIT_OPTIONAL_LOCKS=0 git status を実行し、現在のインデックスを確認してください。",
            "Run GIT_OPTIONAL_LOCKS=0 git status in the terminal to check the current index.",
          ),
        );
        setMessage({ text: `${summary} ${detail}`, error: true });
      }
    } finally {
      updating.current = false;
      if (current.current) {
        setBusy(false);
        reload();
        refreshIndex();
      }
    }
  }

  return (
    <Modal
      title={title}
      close={() => {
        if (!updating.current) close();
      }}
    >
      <section className="dialog grid w-[min(980px,calc(100vw-1rem))]! min-w-0 gap-4 p-4! text-sm">
        <header className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="m-0 text-base font-semibold">{title}</h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-dialog-initial-focus
              disabled={busy}
              onClick={() => {
                setMessage(undefined);
                reload();
              }}
            >
              {tr("一覧を更新", "Refresh list")}
            </button>
            <button type="button" disabled={busy} onClick={close}>
              {tr("閉じる", "Close")}
            </button>
          </div>
          <p className="m-0 basis-full break-all text-[#b8c6be]">
            {tr("作業ツリー", "Worktree")} <code>{worktree}</code>
          </p>
        </header>
        {busy && (
          <output>
            {tr("インデックスを更新中…", "Updating the Git index…")}
          </output>
        )}
        {message && (
          <div
            ref={notice}
            tabIndex={-1}
            role={message.error ? "alert" : "status"}
            className={
              message.error
                ? "rounded border border-[#6f4336] bg-[#2a201d] px-3 py-2 text-[#f5c2ae]"
                : "text-[#9be4bf]"
            }
          >
            {message.text}
          </div>
        )}
        {listing && "error" in listing ? (
          <p role="alert" className="m-0">
            {listing.error}
          </p>
        ) : listing ? (
          <div className="grid min-w-0 grid-cols-[minmax(13rem,1fr)_minmax(0,2.2fr)] gap-4 max-[690px]:grid-cols-1">
            <div className="grid content-start gap-3 max-[690px]:grid-cols-2">
              <StageFiles
                title={tr("未ステージ", "Unstaged")}
                empty={tr(
                  "未ステージのファイルはありません。",
                  "No unstaged files.",
                )}
                action="stage"
                files={listing.unstaged}
                selection={selectedFile}
                disabled={busy}
                selectFile={(file) => select({ kind: "file", file })}
              />
              <StageFiles
                title={tr("ステージ済み", "Staged")}
                empty={tr(
                  "ステージ済みのファイルはありません。",
                  "No staged files.",
                )}
                action="unstage"
                files={listing.staged}
                selection={selectedFile}
                disabled={busy}
                selectFile={(file) => select({ kind: "file", file })}
              />
            </div>
            <section className="grid min-w-0 content-start gap-3 rounded border border-[#39483f] bg-[#111714] p-3">
              {target ? (
                <>
                  <h3
                    ref={previewHeading}
                    tabIndex={-1}
                    className="m-0! break-all font-mono focus-visible:outline-[#69cf9f]"
                  >
                    {displayDiffPath(
                      target.kind === "file"
                        ? target.file.path
                        : target.record.path,
                    )}
                  </h3>
                  {preview?.kind === "failed" ? (
                    <p role="alert" className="m-0 text-[#f5c2ae]">
                      {preview.message}
                    </p>
                  ) : preview?.kind === "file" ? (
                    <StagePreview
                      preview={preview.preview}
                      busy={busy}
                      apply={() =>
                        void updateIndex(
                          () =>
                            call(
                              "fileStageApply",
                              session,
                              preview.preview.path,
                              preview.preview.action,
                              preview.preview.token,
                            ),
                          preview.preview.action,
                        )
                      }
                    />
                  ) : preview?.kind === "undo" ? (
                    <UndoPreviewDetails
                      preview={preview.preview}
                      busy={busy}
                      confirm={() =>
                        void updateIndex(
                          () =>
                            call(
                              "fileStageUndo",
                              session,
                              preview.key,
                              preview.preview.token,
                            ),
                          "undo",
                        )
                      }
                    />
                  ) : (
                    <output>
                      {tr("プレビューを読み込み中…", "Loading preview…")}
                    </output>
                  )}
                </>
              ) : (
                <p className="m-0 text-[#b8c6be]">
                  {tr(
                    "未ステージから選ぶと保存済みのファイルをステージできます。ステージ済みから選ぶと解除できます。",
                    "Select an unstaged file to stage its saved contents, or select a staged file to unstage it.",
                  )}
                </p>
              )}
            </section>
          </div>
        ) : (
          <output>{tr("一覧を読み込み中…", "Loading file lists…")}</output>
        )}
        {undo && "error" in undo ? (
          <p role="alert" className="m-0 text-[#f5c2ae]">
            {undo.error}
          </p>
        ) : (
          undo && (
            <section
              aria-label={tr("直前の操作", "Last operation")}
              className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-[#39483f] pt-3"
            >
              <p className="m-0 min-w-0 wrap-anywhere text-[#b8c6be]">
                {undo.action === "stage"
                  ? tr("ステージ", "Staged")
                  : tr("ステージ解除", "Unstaged")}
                {" · "}
                <code>{displayDiffPath(undo.path)}</code>
              </p>
              <button
                type="button"
                className="border border-[#39483f]"
                disabled={busy}
                onClick={() => select({ kind: "undo", record: undo })}
              >
                {tr("直前の操作を元に戻す", "Undo last operation")}
              </button>
            </section>
          )
        )}
      </section>
    </Modal>
  );
}

function UndoPreviewDetails({
  preview,
  busy,
  confirm,
}: {
  preview: UndoPreview;
  busy: boolean;
  confirm: () => void;
}) {
  return (
    <>
      <p className="m-0 text-[#b8c6be]">
        {tr(
          "このファイルのインデックスを直前の操作より前の版に戻します。",
          "Restore this file in the index to its version before the last operation.",
        )}
      </p>
      {preview.indexChanged && (
        <p className="m-0 text-[#f4d5a1]">
          {tr(
            "前回の操作後にインデックスが変わりました。現在の状態から戻す内容を確認してください。",
            "The index changed since the last operation. Review what undo will change in the current index.",
          )}
        </p>
      )}
      <IndexDiff
        preview={preview}
        afterLabel={tr("操作後 · 復元する版", "After · Restored version")}
      />
      <button
        type="button"
        className="justify-self-start bg-[#234131]!"
        disabled={busy}
        onClick={confirm}
      >
        {tr("元に戻す", "Undo")}
      </button>
    </>
  );
}
