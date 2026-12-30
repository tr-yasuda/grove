import { tr } from "../../shared/ja.ts";
import { displayDiffPath } from "../review/diffPathLabel.ts";
import { IndexDiff } from "./IndexDiff.tsx";
import type { Preview } from "./types.ts";

function stagedReplacement(preview: Preview) {
  if (preview.action === "unstage")
    return tr(
      "現在ステージされている変更が次のコミットから外れます。",
      "This removes the currently staged change from the next commit.",
    );
  if (preview.afterMatchesHead)
    return preview.after
      ? tr(
          "保存済みの版は HEAD と同じです。現在ステージされている変更が次のコミットから外れます。",
          "The saved file matches HEAD. This removes the currently staged change from the next commit.",
        )
      : tr(
          "作業ツリーにも HEAD にもファイルがありません。現在ステージされている追加が次のコミットから外れます。",
          "The file is absent from the worktree and HEAD. This removes the currently staged addition from the next commit.",
        );
  return preview.after
    ? tr(
        "現在ステージされている版が、保存済みの版に置き換わります。",
        "This replaces the currently staged version with the saved file.",
      )
    : tr(
        "現在ステージされている版が、ファイルの削除に置き換わります。",
        "This replaces the currently staged version with a file deletion.",
      );
}

export function StagePreview({
  preview,
  busy,
  apply,
}: {
  preview: Preview;
  busy: boolean;
  apply: () => void;
}) {
  const staging = preview.action === "stage";
  return (
    <>
      <p className="m-0 text-[#b8c6be]">
        {staging
          ? preview.after
            ? tr(
                "最後に保存したファイルをインデックスに反映します。",
                "Stage the last saved version of the file.",
              )
            : tr(
                "作業ツリーにファイルがありません。削除をステージします。",
                "The file is missing from the worktree. Stage its deletion.",
              )
          : tr(
              "インデックスを現在の HEAD の内容に戻します。",
              "Restore the file in the index to its contents in HEAD.",
            )}
      </p>
      {preview.replacesStaged && (
        <p className="m-0 rounded border border-[#725934] bg-[#2a2419] px-3 py-2 text-[#f4d5a1]">
          {stagedReplacement(preview)}
        </p>
      )}
      {preview.previousUndo && (
        <p className="m-0 text-[#f4d5a1]">
          {tr(
            "確定すると、今の復元対象を置き換えます。",
            "Confirming replaces the operation currently available to undo.",
          )}{" "}
          <code className="wrap-anywhere">
            {displayDiffPath(preview.previousUndo.path)}
          </code>
        </p>
      )}
      {preview.uncertainUndo && (
        <p role="alert" className="m-0 text-[#f5c2ae]">
          {tr(
            "中断したステージ操作の結果を確認できませんでした。ターミナルで GIT_OPTIONAL_LOCKS=0 git status を実行し、現在の状態を確認してください。",
            "Could not confirm the interrupted staging operation. Run GIT_OPTIONAL_LOCKS=0 git status in the terminal to check the current state.",
          )}{" "}
          <code className="wrap-anywhere">
            {displayDiffPath(preview.uncertainUndo.path)}
          </code>
          {preview.uncertainUndo.before && (
            <span className="mt-1 block">
              {tr("以前の版の参照", "Previous version ref")}{" "}
              <code className="wrap-anywhere">
                refs/ade/file-stage/{preview.uncertainUndo.before.oid}
              </code>
            </span>
          )}
        </p>
      )}
      <IndexDiff
        preview={preview}
        afterLabel={
          staging
            ? tr("操作後 · 作業ツリー", "After · Worktree")
            : tr("操作後 · HEAD", "After · HEAD")
        }
      />
      <button
        type="button"
        className="justify-self-start bg-[#234131]!"
        disabled={busy}
        onClick={apply}
      >
        {staging
          ? tr("ステージする", "Stage file")
          : tr("ステージを解除する", "Unstage file")}
      </button>
    </>
  );
}
