import { useEffect, useRef, useState, type FormEvent } from "react";
import type {
  KustomizeResult,
  ResourceChange,
} from "../../../src/modules/kustomize/contract.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";

const title = tr("Kustomize の差分", "Kustomize changes");

type Props = { session: string; base: string; current?: string };

export function KustomizeReview(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="shrink-0"
        aria-label={title}
        title={title}
        onClick={() => setOpen(true)}
      >
        Kustomize
      </button>
      {open && <KustomizeDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}

function selectedOverlay(path?: string) {
  const parts = path?.split("/") ?? [];
  const file = parts.pop();
  return file &&
    ["kustomization.yaml", "kustomization.yml", "Kustomization"].includes(file)
    ? parts.join("/") || "."
    : ".";
}

function KustomizeDialog({
  session,
  base,
  current,
  close,
}: Props & { close: () => void }) {
  const [root, setRoot] = useState(".");
  const [overlay, setOverlay] = useState(() => selectedOverlay(current));
  const [result, setResult] = useState<KustomizeResult>();
  const [comparing, setComparing] = useState(false);
  const pending = useRef<string | undefined>(undefined);

  useEffect(
    () => () => {
      const request = pending.current;
      pending.current = undefined;
      if (request)
        void call("cancelKustomize", session, request).catch(() => {});
    },
    [session],
  );

  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const request = crypto.randomUUID();
    pending.current = request;
    setComparing(true);
    setResult(undefined);
    const response = await call(
      "compareKustomize",
      session,
      { base, root, overlay },
      request,
    ).catch((): KustomizeResult => ({ kind: "input", side: "worktree" }));
    if (pending.current !== request) return;
    pending.current = undefined;
    setResult(response);
    setComparing(false);
  }

  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(760px,94vw)] min-w-0 gap-3 text-sm">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <strong>{title}</strong>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        <p className="wrap-anywhere">
          {tr("比較元", "Before")} <code title={base}>{base.slice(0, 12)}</code>
          {" → "}
          {tr("作業ツリーの保存済みファイル", "Saved worktree files")}
        </p>
        <form
          onSubmit={compare}
          className="grid min-w-0 gap-x-3 sm:grid-cols-2"
        >
          <label className="min-w-0">
            {tr("プロジェクトの範囲", "Project directory")}
            <input
              required
              maxLength={1024}
              value={root}
              disabled={comparing}
              onChange={(event) => {
                setRoot(event.currentTarget.value);
                setResult(undefined);
              }}
            />
          </label>
          <label className="min-w-0">
            Overlay
            <input
              required
              maxLength={1024}
              value={overlay}
              disabled={comparing}
              onChange={(event) => {
                setOverlay(event.currentTarget.value);
                setResult(undefined);
              }}
            />
          </label>
          <p className="sm:col-span-2">
            {tr(
              "プロジェクトの範囲は作業ツリーから、Overlay はその範囲からの相対フォルダーを指定します。同じフォルダーは . で指定できます。",
              "Enter a project directory relative to the worktree and an overlay relative to that directory. Use . for the directory itself.",
            )}
          </p>
          <button
            type="submit"
            className="primary justify-self-start"
            disabled={comparing}
          >
            {tr("比較する", "Compare")}
          </button>
        </form>
        {comparing && (
          <output>
            {tr("マニフェストを比較中…", "Comparing rendered manifests…")}
          </output>
        )}
        {result &&
          (result.kind === "compared" ? (
            <KustomizeChanges changes={result.changes} />
          ) : (
            <p role="alert" className="wrap-anywhere">
              {errorText(result)}
            </p>
          ))}
      </section>
    </Modal>
  );
}

function errorText(error: Exclude<KustomizeResult, { kind: "compared" }>) {
  switch (error.kind) {
    case "missing":
      return tr(
        "Kustomization が見つかりません。プロジェクトの範囲と Overlay を確認してください。",
        "Kustomization was not found. Check the project directory and overlay.",
      );
    case "unavailable":
      return tr(
        "隔離環境を起動できません。Linux で Bubblewrap と公式の kubectl バイナリを利用できることを確認してください。",
        "Could not start the sandbox. On Linux, check that Bubblewrap and the official kubectl binary are available.",
      );
    case "cancelled":
      return tr("比較を中止しました。", "Comparison cancelled.");
    case "comparisonTimedOut":
      return tr(
        "マニフェストの比較が時間内に終わりませんでした。より小さな Overlay で試してください。",
        "Manifest comparison timed out. Try a smaller overlay.",
      );
    case "comparisonUnavailable":
      return tr(
        "マニフェストの比較処理を完了できませんでした。もう一度比較してください。",
        "Could not complete the manifest comparison. Try comparing again.",
      );
    case "comparisonLimit":
      return tr(
        "差分の件数または出力サイズが上限を超えました。より小さな Overlay で試してください。",
        "The comparison exceeded the count or output size limit. Try a smaller overlay.",
      );
    case "busy":
      return tr(
        "このセッションの前の比較が終了してから、もう一度試してください。",
        "Wait for this session's previous comparison to finish and try again.",
      );
    case "input":
    case "failed":
    case "limited": {
      const base = error.side === "base";
      const side = tr(
        base ? "比較元" : "作業ツリー",
        base ? "Baseline" : "Worktree",
      );
      if (error.kind === "input")
        return (
          side +
          tr(
            "の指定範囲を読み込めません。パス、Git オブジェクト、範囲の上限を確認してください。",
            " files could not be read. Check the path, local Git objects, and project limits.",
          )
        );
      if (error.kind === "limited")
        return (
          side +
          tr(
            "の生成時間または出力が上限を超えました。より小さな Overlay で試してください。",
            " generation exceeded the time or output limit. Try a smaller overlay.",
          )
        );
      return (
        side +
        tr(
          "のマニフェストを生成・比較できません。Overlay に必要なローカルファイルと設定を確認してください。",
          " manifests could not be generated or compared. Check the overlay configuration and its local files.",
        )
      );
    }
  }
}

const statusLabels = {
  added: tr("追加", "Added"),
  changed: tr("変更", "Changed"),
  removed: tr("削除", "Removed"),
};

function KustomizeChanges({ changes }: { changes: ResourceChange[] }) {
  if (!changes.length)
    return (
      <output>
        {tr(
          "マニフェストに差分はありません。",
          "The rendered manifests are identical.",
        )}
      </output>
    );
  return (
    <section
      aria-label={tr("リソースの差分", "Resource changes")}
      className="grid min-w-0 gap-2"
    >
      <output>
        {tr(
          `変更されたリソース ${changes.length} 件`,
          `${changes.length} resource changes`,
        )}
      </output>
      <ul className="m-0 grid max-h-[40vh] list-none gap-2 overflow-auto p-0">
        {changes.map(
          ({ apiVersion, kind, namespace, name, status, fields }) => (
            <li
              key={JSON.stringify([apiVersion, kind, namespace, name])}
              className="min-w-0 rounded border border-grove-line bg-[#141a17] p-2 wrap-anywhere"
            >
              <div className="flex flex-wrap items-baseline gap-x-2">
                <strong>{statusLabels[status]}</strong>
                <code>
                  {kind} {namespace && `${namespace}/`}
                  {name}
                </code>
                <span className="text-xs text-grove-dim">{apiVersion}</span>
              </div>
              {fields.length > 0 && (
                <ul className="m-0 list-none pl-4 text-xs text-grove-dim">
                  {fields.map((field) => (
                    <li key={field}>
                      <code>{field}</code>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}
