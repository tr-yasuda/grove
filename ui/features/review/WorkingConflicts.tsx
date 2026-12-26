import type { Api } from "../../../src/service.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { getDraft } from "../editor/drafts.ts";
import { canStageSavedText } from "./conflictDraft.ts";
import { UnsupportedPaths } from "./UnsupportedPaths.tsx";

type Listing = Awaited<ReturnType<Api["conflictPaths"]>>;
type Preview = Awaited<ReturnType<Api["conflictFile"]>>;

function displayPath(path: string) {
  // Native option labels collapse consecutive spaces and control characters.
  // Keep the original path as the selected value and display its escapes.
  return JSON.stringify(path)
    .slice(1, -1)
    .replace(/[\p{White_Space}\p{Cc}\p{Cf}]/gu, (character) => {
      const codePoint = character.codePointAt(0)!;
      const hex = codePoint.toString(16);
      return codePoint <= 0xffff
        ? "\\u" + hex.padStart(4, "0")
        : "\\u{" + hex + "}";
    });
}

type Props = {
  session: string;
  cwd: string;
  current?: string;
  open: (path: string) => void;
  canStage: (path: string) => boolean;
  refresh: () => void;
};

export function WorkingConflicts(props: Props) {
  const [visible, setVisible] = useState(false);
  const title = tr("Git の競合", "Git conflicts");
  return (
    <>
      <button type="button" onClick={() => setVisible(true)}>
        {title}
      </button>
      {visible && (
        <ConflictDialog
          {...props}
          title={title}
          close={() => setVisible(false)}
        />
      )}
    </>
  );
}

function ConflictDialog({
  session,
  cwd,
  current,
  open,
  refresh,
  canStage,
  title,
  close,
}: Props & { title: string; close: () => void }) {
  const [listing, setListing] = useState<Listing>();
  const [listError, setListError] = useState("");
  const [selected, setSelected] = useState(current);
  const [generation, setGeneration] = useState(0);
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState<string>();

  useEffect(() => {
    let current = true;
    void call("conflictPaths", session).then(
      (paths) => {
        if (current) setListing(paths);
      },
      (error) => {
        if (current) setListError(String(error));
      },
    );
    return () => {
      current = false;
    };
  }, [generation, session]);

  function reload() {
    setListing(undefined);
    setListError("");
    setGeneration((value) => value + 1);
  }

  const path =
    listing?.paths.find((candidate) => candidate === selected) ??
    listing?.paths[0];
  const dismiss = () => {
    if (!busy) close();
  };

  return (
    <Modal title={title} close={dismiss}>
      <div className="dialog w-[min(940px,94vw)] text-sm">
        <header className="bar flex-wrap">
          <strong>{title}</strong>
          <div className="push" />
          <button type="button" disabled={busy} onClick={reload}>
            {tr("競合を再取得", "Refresh conflicts")}
          </button>
          <button type="button" disabled={busy} onClick={dismiss}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        <p className="wrap-anywhere" title={cwd}>
          {cwd}
        </p>
        {completed && (
          <output className="block wrap-anywhere">
            {tr(
              `${displayPath(completed)} をステージしました。`,
              `Staged ${displayPath(completed)}.`,
            )}
          </output>
        )}
        {listError && (
          <p role="alert" className="wrap-anywhere">
            {listError}
          </p>
        )}
        {!listing && !listError && (
          <output>{tr("読み込み中…", "Loading…")}</output>
        )}
        <UnsupportedPaths paths={listing?.unsupportedPaths} />
        {listing &&
          !listing.paths.length &&
          !listing.unsupportedPaths.length && (
            <output>
              {tr("未解消の競合はありません。", "No unresolved conflicts.")}
            </output>
          )}
        {path && (
          <>
            <label className="bar">
              {tr("競合ファイル", "Conflicted file")}
              <select
                className="min-w-0 flex-1"
                value={path}
                disabled={busy}
                onChange={(event) => {
                  setSelected(event.target.value);
                  setCompleted(undefined);
                }}
              >
                {listing?.paths.map((candidate) => (
                  <option key={candidate} value={candidate}>
                    {displayPath(candidate)}
                  </option>
                ))}
              </select>
            </label>
            <ConflictFile
              key={JSON.stringify([path, generation])}
              session={session}
              path={path}
              open={() => {
                close();
                open(path);
              }}
              canStage={() => canStage(path)}
              setBusy={setBusy}
              staged={() => {
                setCompleted(path);
                reload();
                refresh();
              }}
            />
          </>
        )}
      </div>
    </Modal>
  );
}

function ConflictFile({
  session,
  path,
  open,
  canStage,
  setBusy,
  staged,
}: {
  session: string;
  path: string;
  open: () => void;
  canStage: () => boolean;
  setBusy: (busy: boolean) => void;
  staged: () => void;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [side, setSide] = useState(2);
  const [failure, setFailure] = useState("");
  const [draftProblem, setDraftProblem] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [action, setAction] = useState<"check-draft" | "stage">();
  const staging = action === "stage";
  const live = useRef(false);
  const confirmationCancel = useRef<HTMLButtonElement>(null);
  const review = useRef<HTMLButtonElement>(null);
  const draftKey = JSON.stringify([session, path]);

  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    void call("conflictFile", session, path).then(
      (value) => {
        if (current) setPreview(value);
      },
      (error) => {
        if (current) setFailure(String(error));
      },
    );
    return () => {
      current = false;
    };
  }, [session, path]);
  useLayoutEffect(() => {
    if (confirming) confirmationCancel.current?.focus();
  }, [confirming]);

  async function checkDraft() {
    const message = tr(
      "エディターで下書きを確認し、解消内容を保存してください。",
      "Check the editor draft and save the resolution.",
    );
    try {
      const draft = await getDraft(draftKey);
      if (
        live.current &&
        canStageSavedText(preview?.working.text, draft, canStage())
      )
        return true;
      if (live.current) setDraftProblem(message);
    } catch (error) {
      if (live.current) setDraftProblem(message + " " + String(error));
    }
    return false;
  }

  async function reviewResolution() {
    setDraftProblem("");
    setAction("check-draft");
    setBusy(true);
    try {
      if ((await checkDraft()) && live.current) setConfirming(true);
    } finally {
      if (live.current) setAction(undefined);
      setBusy(false);
    }
  }

  async function stage() {
    const token = preview?.token;
    if (!token || staging || !confirming) return;
    setAction("stage");
    setBusy(true);
    try {
      if (!(await checkDraft()) || !live.current) {
        if (live.current) setConfirming(false);
        return;
      }
      await call("stageConflict", session, path, token);
      if (live.current) staged();
    } catch (error) {
      if (!live.current) return;
      setConfirming(false);
      setPreview(undefined);
      setFailure(
        tr(
          "競合を再取得して、ステージと作業ファイルを確認してください。",
          "Refresh conflicts and check the index and working file.",
        ) +
          " " +
          String(error),
      );
    } finally {
      if (live.current) setAction(undefined);
      setBusy(false);
    }
  }

  if (failure)
    return (
      <p role="alert" className="wrap-anywhere">
        {failure}
      </p>
    );
  if (!preview)
    return <output>{tr("ファイルを読み込み中…", "Loading file…")}</output>;

  const selected = preview.stages.find(({ number }) => number === side);
  const hasUnsavedEdits = !canStage();
  const pathLabel = displayPath(path);
  return (
    <>
      <label className="bar">
        {tr("比較する版", "Compare against")}
        <select
          value={side}
          disabled={staging}
          onChange={(event) => setSide(Number(event.target.value))}
        >
          <option value={1}>
            {tr("ステージ 1 · 共通の版", "Stage 1 · Base")}
          </option>
          <option value={2}>{tr("ステージ 2 · ours", "Stage 2 · Ours")}</option>
          <option value={3}>
            {tr("ステージ 3 · theirs", "Stage 3 · Theirs")}
          </option>
        </select>
      </label>
      <div className="my-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Version
          title={tr("Git インデックスの版", "Git index version")}
          text={selected?.text}
          mode={selected?.mode}
          missing={!selected}
        />
        <Version
          title={tr("保存済みの作業ファイル", "Saved working file")}
          text={preview.working.text}
          mode={
            preview.working.kind === "text" ? preview.working.mode : undefined
          }
          missing={preview.working.kind === "missing"}
        />
      </div>
      {preview.block === "markers" && (
        <p>
          {tr(
            "競合マーカーが残っています。エディターで内容を編集して保存してください。",
            "Conflict markers remain. Edit and save the file before staging.",
          )}
        </p>
      )}
      {preview.block === "unsupported" && (
        <p>
          {tr(
            "このファイルはセッションのターミナルで確認して解消してください。",
            "Review and resolve this file in the session terminal.",
          )}
        </p>
      )}
      {hasUnsavedEdits && (
        <p>
          {tr(
            "エディターで解消内容を保存してください。",
            "Save the resolution in the editor.",
          )}
        </p>
      )}
      {draftProblem && <p role="alert">{draftProblem}</p>}
      {confirming ? (
        <div className="bar flex-wrap">
          <p className="w-full wrap-anywhere">
            {preview.working.kind === "missing"
              ? tr(
                  `${pathLabel} の削除をステージしますか？`,
                  `Stage the deletion of ${pathLabel}?`,
                )
              : tr(
                  `${pathLabel} の表示中の保存済み本文をステージしますか？`,
                  `Stage the displayed saved text for ${pathLabel}?`,
                )}
            {preview.stagedMode && (
              <span className="mt-1 block">
                {tr("ステージするモード", "Mode to stage")} ·{" "}
                {fileMode(preview.stagedMode)}
              </span>
            )}
          </p>
          <button
            type="button"
            ref={confirmationCancel}
            disabled={staging}
            onClick={() => {
              setConfirming(false);
              requestAnimationFrame(() => review.current?.focus());
            }}
          >
            {tr("キャンセル", "Cancel")}
          </button>
          <button type="button" disabled={staging} onClick={() => void stage()}>
            {tr("ステージして解消", "Stage resolution")}
          </button>
        </div>
      ) : (
        <div className="bar flex-wrap">
          {preview.working.kind === "text" && (
            <button type="button" disabled={!!action} onClick={open}>
              {tr("エディターで開く", "Open in editor")}
            </button>
          )}
          <button
            type="button"
            ref={review}
            disabled={!preview.token || hasUnsavedEdits || !!action}
            onClick={() => void reviewResolution()}
          >
            {tr("解消内容を確認", "Review resolution")}
          </button>
        </div>
      )}
    </>
  );
}

function fileMode(mode: string) {
  if (mode === "100755") return tr("実行可能 (100755)", "Executable (100755)");
  if (mode === "100644")
    return tr("実行権なし (100644)", "Non-executable (100644)");
  return mode;
}

function Version({
  title,
  text,
  mode,
  missing,
}: {
  title: string;
  text?: string;
  mode?: string;
  missing?: boolean;
}) {
  return (
    <section
      aria-label={title}
      className="min-w-0 border border-grove-line bg-[#101513]"
    >
      <h3 className="bar flex-wrap border-b border-grove-line px-2 py-1">
        {title}
        {mode && (
          <span className="text-xs text-grove-dim">{fileMode(mode)}</span>
        )}
      </h3>
      {text ? (
        <pre className="max-h-[35vh] min-h-20 overflow-auto px-2 pb-2 text-xs">
          {text}
        </pre>
      ) : (
        <p className="px-2">
          {missing
            ? tr("ファイルなし", "File absent")
            : text === ""
              ? tr("空のファイル", "Empty file")
              : tr("本文を表示できません。", "Contents unavailable.")}
        </p>
      )}
    </section>
  );
}
