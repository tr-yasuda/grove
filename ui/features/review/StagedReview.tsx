import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { displayDiffPath, fileChangeLabel } from "./diffPathLabel.ts";
import { ReadOnlyReviewDiff } from "./ReadOnlyReviewDiff.tsx";
import {
  StagedCommitDialog,
  stagedCommitRecoveryTitle,
  stagedCommitTitle,
  type StagedCommitDraft,
  type StagedCommitRecovery,
} from "./StagedCommitDialog.tsx";
import { UnsupportedPaths } from "./UnsupportedPaths.tsx";

const title = tr("ステージ済みの差分", "Staged changes");
type Listing = Awaited<ReturnType<typeof call<"gitStagedChanges">>>;
type FileDiff = Awaited<ReturnType<typeof call<"gitStagedFile">>>;
type StagedFile = Listing["files"][number];

type CommitControls = {
  draft: StagedCommitDraft;
  saveDraft: (draft: StagedCommitDraft) => void;
  refreshWorkspace?: () => void;
};

export function StagedReview({
  session,
  draft,
  saveDraft,
  refreshWorkspace,
}: {
  session: string;
} & CommitControls) {
  const [visible, setVisible] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setVisible(true)}>
        {title}
      </button>
      {visible && (
        <StagedDialog
          session={session}
          close={() => setVisible(false)}
          draft={draft}
          saveDraft={saveDraft}
          refreshWorkspace={refreshWorkspace}
        />
      )}
    </>
  );
}

function StagedDialog({
  session,
  close,
  draft,
  saveDraft,
  refreshWorkspace,
}: {
  session: string;
  close: () => void;
} & CommitControls) {
  const [request, setRequest] = useState(() => crypto.randomUUID());
  const [path, select] = useState("");
  const [loaded, setLoaded] = useState<{
    request: string;
    listing: Listing | "failed";
  }>();
  const [loadedRecovery, setLoadedRecovery] = useState<{
    request: string;
    status: StagedCommitRecovery;
  }>();
  const [showCommit, setShowCommit] = useState(false);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const focusRefreshAfterCommit = useRef(false);

  useLayoutEffect(() => {
    if (!showCommit && focusRefreshAfterCommit.current) {
      focusRefreshAfterCommit.current = false;
      refreshButton.current?.focus();
    }
  }, [showCommit]);

  useEffect(() => {
    let current = true;
    void call("gitStagedChanges", session, request).then(
      (result) => {
        if (current) setLoaded({ request, listing: result });
      },
      () => {
        if (current) setLoaded({ request, listing: "failed" });
      },
    );
    void call("gitStagedCommitRecovery", session).then(
      (status) => {
        if (current) setLoadedRecovery({ request, status });
      },
      () => {
        if (current) setLoadedRecovery({ request, status: "unavailable" });
      },
    );
    return () => {
      current = false;
      void call("gitStagedCancel", session, request).catch(() => {});
    };
  }, [session, request]);

  function refresh() {
    setRequest(crypto.randomUUID());
  }

  const listing = loaded?.request === request ? loaded.listing : undefined;
  const snapshot = listing === "failed" ? undefined : listing;
  const recovery =
    loadedRecovery?.request === request ? loadedRecovery.status : undefined;
  const canPrepare =
    recovery === null &&
    snapshot?.head &&
    snapshot.files.length > 0 &&
    snapshot.files.every((file) => file.status !== "U");

  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(940px,94vw)] min-w-0 gap-3 p-4 text-sm">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <strong className="mr-auto">{title}</strong>
          {(canPrepare || recovery) && (
            <button type="button" onClick={() => setShowCommit(true)}>
              {recovery ? stagedCommitRecoveryTitle : stagedCommitTitle}
            </button>
          )}
          <button type="button" ref={refreshButton} onClick={refresh}>
            {tr("一覧を更新", "Refresh list")}
          </button>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        <StagedSnapshot
          key={request}
          session={session}
          request={request}
          path={path}
          select={select}
          listing={listing}
        />
      </section>
      {showCommit && (
        <StagedCommitDialog
          session={session}
          reviewRequest={request}
          listing={canPrepare ? snapshot : undefined}
          recovery={recovery}
          showRecovery={(status) => setLoadedRecovery({ request, status })}
          draft={draft}
          saveDraft={saveDraft}
          close={() => {
            focusRefreshAfterCommit.current = !canPrepare && !recovery;
            setShowCommit(false);
          }}
          refresh={() => {
            focusRefreshAfterCommit.current = true;
            setShowCommit(false);
            refresh();
          }}
          invalidateReview={refresh}
          committed={() => {
            refresh();
            refreshWorkspace?.();
          }}
        />
      )}
    </Modal>
  );
}

function StagedSnapshot({
  session,
  request,
  path,
  select,
  listing,
}: {
  session: string;
  request: string;
  path: string;
  select: (path: string) => void;
  listing?: Listing | "failed";
}) {
  if (!listing)
    return (
      <output>
        {tr("ステージ済みの一覧を読み込み中…", "Loading staged changes…")}
      </output>
    );
  if (listing === "failed")
    return (
      <p role="alert">
        {tr(
          "ステージ済みの一覧を読み込めませんでした。一覧を更新して再試行してください。",
          "Could not load staged changes. Refresh the list to try again.",
        )}
      </p>
    );
  const files = listing.files.filter(
    (file) => file.status !== "U" && !file.unsupportedLabel,
  );
  const unsupported = listing.files.flatMap((file) =>
    file.status !== "U" && file.unsupportedLabel ? [file.unsupportedLabel] : [],
  );
  const conflicts = listing.files.filter((file) => file.status === "U");
  const selected = files.find((file) => file.path === path) ?? files[0];

  return (
    <>
      <p className="wrap-anywhere">
        {listing.head ? (
          <>
            HEAD <code>{listing.head}</code>
          </>
        ) : (
          tr("初回コミット前の空の版", "Empty base before the first commit")
        )}{" "}
        → {tr("一覧取得時のインデックス", "Index at the time of listing")}
      </p>
      {listing.renameDetectionUnavailable && (
        <output className="text-xs text-amber-200">
          {tr(
            "改名を判定できないため、該当する変更を追加と削除で表示します。",
            "Rename detection is unavailable. The list shows those changes as additions and deletions.",
          )}
        </output>
      )}
      <UnsupportedPaths paths={unsupported} />
      {conflicts.length > 0 && (
        <div className="grid max-h-32 gap-1 overflow-auto text-xs text-amber-200 wrap-anywhere">
          <output>
            {tr(
              "未解決の競合があります。セッションのターミナルで git status を実行して確認してください。",
              "There are unresolved conflicts. Run git status in the session terminal to inspect them.",
            )}
          </output>
          <ul>
            {conflicts.map((file, index) => (
              <li key={index}>
                <code>
                  {file.unsupportedLabel ?? displayDiffPath(file.path)}
                </code>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!listing.files.length && (
        <output>
          {tr("ステージ済みの変更はありません。", "No staged changes.")}
        </output>
      )}
      {selected && (
        <>
          <label className="grid min-w-0 gap-1">
            <span>{tr("ファイル", "File")}</span>
            <select
              className="w-full min-w-0 max-w-full"
              title={fileChangeLabel(selected)}
              value={selected.path}
              onChange={(event) => select(event.currentTarget.value)}
            >
              {files.map((file) => (
                <option key={file.path} value={file.path}>
                  {fileChangeLabel(file)}
                </option>
              ))}
            </select>
          </label>
          {selected.modeChange && (
            <output className="text-xs text-grove-dim">
              {tr("モード", "Mode")} {selected.modeChange.before} →{" "}
              {selected.modeChange.after}
            </output>
          )}
          <StagedPreview
            key={selected.path}
            session={session}
            request={request}
            file={selected}
          />
        </>
      )}
    </>
  );
}

function StagedPreview({
  session,
  request,
  file,
}: {
  session: string;
  request: string;
  file: StagedFile;
}) {
  const [preview, setPreview] = useState<FileDiff | "failed">();
  useEffect(() => {
    let current = true;
    void call("gitStagedFile", session, request, file.path).then(
      (result) => {
        if (current) setPreview(result);
      },
      () => {
        if (current) setPreview("failed");
      },
    );
    return () => {
      current = false;
    };
  }, [session, request, file.path]);

  if (preview === null)
    return (
      <p role="alert">
        {tr(
          "差分の一覧が閉じられました。一覧を更新してください。",
          "This list has expired. Refresh the list to try again.",
        )}
      </p>
    );
  if (preview === "failed")
    return (
      <p role="alert">
        {tr(
          "本文を表示できませんでした。UTF-8 の本文が各版 8 MiB 以下で、Git オブジェクトがローカルにあるかを確認してください。",
          "Could not show the file. Check that each version is UTF-8 text up to 8 MiB and its Git object is available locally.",
        )}
      </p>
    );

  if (!preview)
    return <output>{tr("差分を読み込み中…", "Loading the diff…")}</output>;

  return (
    <ReadOnlyReviewDiff
      {...preview}
      file={{ path: file.path, status: file.status, oldPath: file.oldPath }}
      label={tr("ファイルの差分", "File diff")}
      revisionKey={JSON.stringify([request, file.path])}
    />
  );
}
