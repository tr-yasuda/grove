import { UnsupportedPaths } from "./UnsupportedPaths.tsx";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";

type Preview = Awaited<ReturnType<typeof call<"partialPreview">>>;
type Last = Awaited<ReturnType<typeof call<"partialLast">>>;
type Props = {
  session: string;
  target: string;
  path?: string;
  refresh: () => void;
};
const title = tr("部分ステージ・破棄", "Stage or discard a hunk");

export function PartialChanges(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" title={title} onClick={() => setOpen(true)}>
        {tr("部分操作", "Hunks")}
      </button>
      {open &&
        createPortal(
          <PartialDialog {...props} close={() => setOpen(false)} />,
          document.body,
        )}
    </>
  );
}

function PartialDialog({
  session,
  target,
  path: initialPath,
  refresh,
  close,
}: Props & { close: () => void }) {
  const [listing, setListing] = useState<{
    paths: string[];
    unsupportedPaths: string[];
  }>();
  const paths = listing?.paths;
  const [selected, setSelected] = useState(initialPath);
  const path = selected || paths?.[0];
  const [preview, setPreview] = useState<Preview>();
  const [last, setLast] = useState<Last>();
  const [failure, setFailure] = useState("");
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<"stage" | "discard" | "undo">();
  const live = useRef(false);
  useEffect(() => {
    let current = true;
    live.current = true;
    void call("partialLast", session)
      .then((value) => {
        if (current) setLast(value);
      })
      .catch((error) => {
        if (current) setFailure(String(error));
      });
    void call("partialPaths", session, target)
      .then((entries) => {
        if (!current) return;
        const paths: string[] = [];
        const unsupportedPaths: string[] = [];
        for (const entry of entries) {
          if (typeof entry === "string") paths.push(entry);
          else unsupportedPaths.push(entry.escaped);
        }
        setListing({ paths, unsupportedPaths });
      })
      .catch((error) => {
        if (current) setFailure(String(error));
      });
    return () => {
      current = false;
      live.current = false;
    };
  }, [session, target]);
  useEffect(() => {
    let current = true;
    if (path)
      void call("partialPreview", session, path, target)
        .then((value) => {
          if (current) setPreview(value);
        })
        .catch((error) => {
          if (current) setFailure(String(error));
        });
    return () => {
      current = false;
    };
  }, [session, path, target]);
  const hunk = preview?.hunks[index];
  async function confirm() {
    if (!action || busy) return;
    setBusy(true);
    try {
      if (action === "undo" && last)
        await call("partialUndo", session, last.key);
      else if (action !== "undo" && path && hunk && preview)
        await call(
          "partialApply",
          session,
          path,
          target,
          preview.token,
          index,
          action,
        );
      else return;
      if (live.current) {
        close();
        refresh();
      }
    } catch (error) {
      setFailure(
        tr(
          "操作結果を確認できません。変更を再読み込みし、ステージとファイルを確認してください。",
          "Couldn't verify the result. Refresh and check the index and file.",
        ) +
          " " +
          String(error),
      );
      setPreview(undefined);
      setLast(undefined);
      setAction(undefined);
    } finally {
      setBusy(false);
    }
  }
  const dismiss = () => {
    if (!busy) close();
  };
  return (
    <Modal title={title} close={dismiss}>
      <div className="dialog w-[min(740px,92vw)] text-sm">
        <div className="bar flex-wrap">
          <strong>{title}</strong>
          <div className="push" />
          <button type="button" disabled={busy} onClick={dismiss}>
            {tr("閉じる", "Close")}
          </button>
        </div>
        <p>
          {tr(
            "このセッションのステージと作業ファイルを比較します。手作業で編集した行も含まれます。",
            "Comparing the index and working file in this session, including your edits.",
          )}
        </p>
        <UnsupportedPaths paths={listing?.unsupportedPaths} />
        {paths && paths.length > 0 && (
          <label className="bar">
            {tr("部分操作の対象ファイル", "File for hunk actions")}
            <select
              className="min-w-0 flex-1"
              value={path}
              disabled={busy || !!action}
              onChange={(event) => {
                setPreview(undefined);
                setIndex(0);
                setFailure("");
                setSelected(event.target.value);
              }}
            >
              {initialPath && !paths.includes(initialPath) && (
                <option value={initialPath}>{initialPath}</option>
              )}
              {paths.map((file) => (
                <option key={file} value={file}>
                  {file}
                </option>
              ))}
            </select>
          </label>
        )}
        {!path && !failure && !listing?.unsupportedPaths.length && (
          <output>
            {paths
              ? tr("未ステージの変更はありません。", "No unstaged changes.")
              : tr("読み込み中…", "Loading…")}
          </output>
        )}
        {failure && (
          <p role="alert" className="wrap-anywhere">
            {failure}
          </p>
        )}
        {action !== "undo" && path && (
          <>
            <strong className="wrap-anywhere">{path}</strong>
            {!preview && !failure && (
              <output>{tr("読み込み中…", "Loading…")}</output>
            )}
            {preview && !hunk && (
              <p>
                {tr("未ステージの変更はありません。", "No unstaged changes.")}
              </p>
            )}
            {preview && hunk && (
              <>
                <div className="bar">
                  <button
                    type="button"
                    disabled={!!action || !index}
                    onClick={() => setIndex(index - 1)}
                  >
                    {tr("前へ", "Previous")}
                  </button>
                  <output>
                    {index + 1} / {preview.hunks.length}
                  </output>
                  <button
                    type="button"
                    disabled={!!action || index + 1 >= preview.hunks.length}
                    onClick={() => setIndex(index + 1)}
                  >
                    {tr("次へ", "Next")}
                  </button>
                </div>
                <pre className="max-h-[40vh] overflow-auto bg-[#101513] p-2 whitespace-pre">
                  {hunk.patch}
                </pre>
                {!action && (
                  <div className="bar flex-wrap">
                    <button type="button" onClick={() => setAction("stage")}>
                      {tr("ここをステージ", "Stage this hunk")}
                    </button>
                    <button type="button" onClick={() => setAction("discard")}>
                      {tr("ここを破棄", "Discard this hunk")}
                    </button>
                  </div>
                )}
              </>
            )}
          </>
        )}
        {last && (!action || action === "undo") && (
          <div className="mt-3 wrap-anywhere">
            {last.action === "discard"
              ? tr("直前の破棄", "Last discard")
              : tr("直前のステージ", "Last stage")}{" "}
            · {last.path}
            {!action && (
              <button type="button" onClick={() => setAction("undo")}>
                {tr("元に戻す", "Undo")}
              </button>
            )}
          </div>
        )}
        {action && (
          <>
            <output>
              {action === "undo"
                ? tr("直前の操作を元に戻しますか？", "Undo the last operation?")
                : action === "stage"
                  ? tr(
                      "表示中の変更だけをステージしますか？",
                      "Stage only the displayed hunk?",
                    )
                  : tr(
                      "表示中の変更を作業ファイルから破棄しますか？手作業の変更も失われます。",
                      "Discard this hunk from the working file? This also removes your own edits.",
                    )}
            </output>
            {action !== "undo" && last && (
              <p>
                {tr(
                  "元に戻せるのは最後の1回です。前回の復旧記録を置き換えます。",
                  "Only the last operation can be undone. This replaces the previous undo record.",
                )}
              </p>
            )}
            <div className="bar">
              <button
                type="button"
                disabled={busy}
                onClick={() => setAction(undefined)}
              >
                {tr("キャンセル", "Cancel")}
              </button>
              <button type="button" disabled={busy} onClick={confirm}>
                {tr("確定", "Confirm")}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
