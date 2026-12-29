import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import type {
  HelmResourceChange,
  HelmReviewResult,
} from "../../../src/modules/helm/contract.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorPanel } from "../editor/editorStyles.ts";

export const helmReviewTitle = tr("Helm の変更を比較", "Compare Helm changes");

const statusText = {
  unavailable: tr(
    "隔離環境を起動できませんでした。Linux で Helm と bubblewrap を確認してください。",
    "Could not start isolation. Check Helm and bubblewrap on Linux.",
  ),
  busy: tr(
    "このセッションの比較が実行中です。終了後に再試行してください。",
    "A comparison is already running for this session. Retry when it finishes.",
  ),
  limited: tr(
    "比較の処理時間または入力・出力の上限を超えました。",
    "The comparison exceeded its time, input, or output limit.",
  ),
  chartMissing: tr("Chart.yaml が見つかりません。", "Chart.yaml is missing."),
  valuesMissing: tr(
    "指定した値ファイルが見つかりません。両方の版で同じ相対パスを指定してください。",
    "A values file is missing. Use the same relative paths in both versions.",
  ),
  unsafeInput: tr(
    "通常ファイルとして読み取れない入力があります。リンクを含まない作業ツリー内のパスを指定してください。",
    "An input could not be read as a regular file. Use worktree paths without links.",
  ),
  inputsChanged: tr(
    "比較対象が読み取り中に変わりました。編集や保存が終わってから再試行してください。",
    "The inputs changed while reading. Retry when editing and saving are finished.",
  ),
  missingDependencies: tr(
    "依存チャートが不足しています。この版の charts/ に依存を用意してから再試行してください。",
    "A dependency is missing. Prepare this version’s charts/ directory and retry.",
  ),
  renderFailed: tr(
    "Helm で描画できませんでした。チャートと値ファイルを確認してください。",
    "Helm could not render this chart. Check the chart and values files.",
  ),
  invalidManifest: tr(
    "描画結果からリソースの種類と名前を読み取れませんでした。",
    "Could not read the resource types and names from the rendered chart.",
  ),
  duplicateResource: tr(
    "同じグループ、種類、名前空間、名前のリソースが複数あります。",
    "Multiple resources have the same group, kind, namespace, and name.",
  ),
  unstable: tr(
    "同じ入力の描画結果が変わりました。時刻や乱数に依存するテンプレートを確認してください。",
    "The same inputs rendered differently. Check for time- or randomness-dependent templates.",
  ),
  invalidRequest: tr(
    "リリース名、名前空間、値ファイルの相対パスを確認してください。",
    "Check the release name, namespace, and relative paths to the values files.",
  ),
};

const changeText = {
  added: tr("追加", "Added"),
  removed: tr("削除", "Removed"),
  changed: tr("変更", "Changed"),
};

function resourceChanges(resources: HelmResourceChange[]) {
  if (!resources.length)
    return (
      <output>
        {tr("リソースに差分がありません。", "No resource changes.")}
      </output>
    );
  return (
    <table className="w-full min-w-0 border-collapse text-left [&_td]:align-top [&_td]:wrap-anywhere [&_th]:font-medium">
      <thead className="text-[#a8b6ae]">
        <tr>
          <th scope="col" className="pr-2">
            {tr("変更", "Change")}
          </th>
          <th scope="col" className="pr-2">
            {tr("グループ / 種類", "Group / kind")}
          </th>
          <th scope="col" className="pr-2 whitespace-nowrap">
            {tr("名前空間", "Namespace")}
          </th>
          <th scope="col" className="min-w-[60px]">
            {tr("名前", "Name")}
          </th>
        </tr>
      </thead>
      <tbody className="text-[#d8e4dc]">
        {resources.map(({ change, group, kind, namespace, name }) => (
          <tr
            key={JSON.stringify([group, kind, namespace, name])}
            className="border-t border-[#3c4d45]"
          >
            <td className="py-1 pr-2 whitespace-nowrap">
              {changeText[change]}
            </td>
            <td className="min-w-[72px] py-1 pr-2">
              {group ? `${group} / ${kind}` : kind}
            </td>
            <td className="py-1 pr-2">{namespace ?? "—"}</td>
            <td className="py-1">
              <code>{name}</code>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type TrialState =
  | HelmReviewResult
  | { kind: "running" | "cancelling" | "invalidRequest" };

function trialOutput(result: TrialState) {
  switch (result.kind) {
    case "running":
      return <output>{tr("比較中…", "Comparing…")}</output>;
    case "cancelling":
      return (
        <output>{tr("比較を中止しています…", "Cancelling comparison…")}</output>
      );
    case "cancelled":
      return (
        <output>{tr("比較を中止しました。", "Comparison cancelled.")}</output>
      );
    case "compared":
      return resourceChanges(result.resources);
    default: {
      const side =
        "side" in result
          ? result.side === "base"
            ? tr("セッション開始時", "Session start")
            : tr("保存済みの作業ツリー", "Saved worktree")
          : undefined;
      return (
        <p role="alert" className="m-0 text-[#ffd4c9]">
          {side && <strong className="mr-2">{side}</strong>}
          {statusText[result.kind]}
        </p>
      );
    }
  }
}

export default function HelmChartReview({
  chart,
  session,
  blocked,
  close,
}: {
  chart: string;
  session: string;
  blocked: boolean;
  close: () => void;
}) {
  const id = useId();
  const releaseInput = useRef<HTMLInputElement>(null);
  const runButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const report = useRef<HTMLDivElement>(null);
  const pending = useRef<
    { requestId: string; kind: "running" | "cancelling" } | undefined
  >(undefined);
  const [release, setRelease] = useState("preview");
  const [namespace, setNamespace] = useState("default");
  const [values, setValues] = useState("");
  const [result, setResult] = useState<TrialState>();
  const [wasBlocked, setWasBlocked] = useState(blocked);
  const running = result?.kind === "running" || result?.kind === "cancelling";

  if (wasBlocked !== blocked) {
    setWasBlocked(blocked);
    setResult(undefined);
  }

  useLayoutEffect(() => releaseInput.current?.focus(), []);
  useLayoutEffect(() => {
    if (result?.kind === "compared")
      report.current?.scrollIntoView?.({ block: "nearest" });
  }, [result]);

  const abandonComparison = useCallback(() => {
    const current = pending.current;
    pending.current = undefined;
    if (current?.kind === "running")
      void call("cancelHelmChartComparison", session, current.requestId).catch(
        () => {},
      );
  }, [session]);

  useLayoutEffect(() => {
    if (blocked) abandonComparison();
  }, [abandonComparison, blocked]);
  useLayoutEffect(() => abandonComparison, [abandonComparison]);

  async function run() {
    if (blocked || pending.current) return;
    const current = {
      requestId: crypto.randomUUID(),
      kind: "running" as const,
    };
    pending.current = current;
    setResult({ kind: "running" });
    try {
      const reply = await call("compareHelmChart", session, current.requestId, {
        chart,
        release,
        namespace,
        values: values.split(/\r?\n/).filter((path) => path.trim()),
      });
      if (pending.current !== current) return;
      setResult(reply);
    } catch {
      if (pending.current === current) setResult({ kind: "invalidRequest" });
    } finally {
      if (pending.current === current) {
        pending.current = undefined;
        if (document.activeElement === cancelButton.current)
          requestAnimationFrame(() => runButton.current?.focus());
      }
    }
  }

  async function cancel() {
    const current = pending.current;
    if (current?.kind !== "running") return;
    const stopping = {
      requestId: current.requestId,
      kind: "cancelling" as const,
    };
    pending.current = stopping;
    const returnFocus = document.activeElement === cancelButton.current;
    setResult({ kind: "cancelling" });
    let reply: TrialState = { kind: "cancelled" };
    try {
      await call("cancelHelmChartComparison", session, stopping.requestId);
    } catch {
      reply = { kind: "unavailable" };
    }
    if (pending.current !== stopping) return;
    pending.current = undefined;
    setResult(reply);
    if (
      returnFocus &&
      (document.activeElement === document.body ||
        document.activeElement === cancelButton.current)
    )
      requestAnimationFrame(() => runButton.current?.focus());
  }

  const fieldClass =
    "min-w-0 rounded border border-[#52665c] bg-[#101512] px-2 py-1 text-[#eef5ef]";

  return (
    <section
      aria-label={helmReviewTitle}
      className={`grid max-h-[60%]! min-w-0 gap-2 ${editorPanel}`}
    >
      <div className="sticky top-0 z-1 flex items-center justify-between gap-2 bg-[#141b18]">
        <h2 className="m-0 text-sm font-medium">{helmReviewTitle}</h2>
        <button type="button" className={editorAction} onClick={close}>
          {tr("閉じる", "Close")}
        </button>
      </div>
      <p className="m-0">
        {tr(
          "セッション開始時と保存済みの作業ツリーをローカルで描画します。クラスタで検証・デプロイする場合は別途行います。",
          "Renders the session start and saved worktree locally. Validate and deploy separately on your cluster.",
        )}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <div className="flex min-w-0 flex-wrap gap-2">
          <label className="grid min-w-0 flex-1 basis-28 gap-1">
            {tr("リリース名", "Release")}
            <input
              ref={releaseInput}
              className={`w-full ${fieldClass}`}
              required
              maxLength={53}
              autoComplete="off"
              value={release}
              disabled={running}
              onChange={(event) => {
                setRelease(event.currentTarget.value);
                setResult(undefined);
              }}
            />
          </label>
          <label className="grid min-w-0 flex-1 basis-28 gap-1">
            {tr("名前空間", "Namespace")}
            <input
              className={`w-full ${fieldClass}`}
              required
              maxLength={63}
              autoComplete="off"
              value={namespace}
              disabled={running}
              onChange={(event) => {
                setNamespace(event.currentTarget.value);
                setResult(undefined);
              }}
            />
          </label>
        </div>
        <label htmlFor={id} className="mt-2 block">
          {tr(
            "値ファイル（作業ツリーからの相対パスを1行ずつ、適用順に指定）",
            "Values files (one worktree-relative path per line, in override order)",
          )}
        </label>
        <textarea
          id={id}
          className={`mt-1 w-full resize-y ${fieldClass}`}
          rows={2}
          spellCheck={false}
          maxLength={16_400}
          value={values}
          disabled={running}
          onChange={(event) => {
            setValues(event.currentTarget.value);
            setResult(undefined);
          }}
        />
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <button
            ref={runButton}
            type="submit"
            className={`${editorAction} border border-[#52665c]`}
            disabled={running || blocked}
          >
            {tr("比較する", "Compare")}
          </button>
          {running && (
            <button
              ref={cancelButton}
              type="button"
              className={editorAction}
              onClick={() => void cancel()}
              disabled={result.kind === "cancelling"}
            >
              {tr("中止", "Cancel")}
            </button>
          )}
          {blocked && (
            <output>
              {tr(
                "このファイルを保存してから比較してください。",
                "Save this file before comparing.",
              )}
            </output>
          )}
        </div>
      </form>
      <output className="sr-only">
        {!blocked && result?.kind === "compared" && result.resources.length > 0
          ? tr(
              `変更のあるリソースは ${result.resources.length} 件です。`,
              result.resources.length === 1
                ? "1 changed resource."
                : `${result.resources.length} changed resources.`,
            )
          : null}
      </output>
      {!blocked && result && (
        <div ref={report} className="min-w-0">
          {trialOutput(result)}
        </div>
      )}
    </section>
  );
}
