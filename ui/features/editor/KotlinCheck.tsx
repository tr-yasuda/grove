import { FileAction } from "./FileActionBar.tsx";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { KotlinFailure } from "../../../src/modules/kotlin/compiler.ts";
import { call } from "../../shared/bridge.ts";
import { Run, Square } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { showIssues } from "./editorTools.ts";
import { editorAction } from "./editorStyles.ts";

const markerOwner = "grove-kotlin";
const KOTLIN_INPUT_MAX_BYTES = 1024 * 1024;
type Status =
  | { kind: "running" | "edited" | KotlinFailure }
  | { kind: "checked"; version: number; empty: boolean };

function message(kind: Exclude<Status["kind"], "checked" | "running">) {
  switch (kind) {
    case "edited":
      return tr(
        "検査中に内容が変わりました。もう一度検査してください。",
        "The file changed during inspection. Run the check again.",
      );
    case "changed":
      return tr(
        "検査するファイルを確認できませんでした。開き直して再試行してください。",
        "Couldn't verify the Kotlin file. Reopen it and try again.",
      );
    case "unavailable":
      return tr(
        "kotlinc を起動できません。Grove の起動環境の PATH を確認してください。",
        "Couldn't start kotlinc. Check the PATH used to start Grove.",
      );
    case "inputLimit":
      return tr("本文が 1 MiB を超えています。", "The buffer exceeds 1 MiB.");
    case "outputLimit":
      return tr(
        "Kotlin の出力が上限を超えました。",
        "Kotlin exceeded the output limit.",
      );
    case "temporaryDirectory":
      return tr(
        "Grove の起動環境で、TMPDIR に作業ツリーや元のリポジトリの外にある一時ディレクトリを指定して再起動してください。",
        "Set TMPDIR to an existing directory outside the worktree and source repository, then restart Grove.",
      );
    case "timeout":
      return tr(
        "Kotlin の検査が時間切れになりました。",
        "The Kotlin check timed out.",
      );
    case "cancelled":
      return tr(
        "Kotlin の検査を中止しました。",
        "The Kotlin check was stopped.",
      );
    case "invalidOutput":
      return tr(
        "Kotlin の診断結果を読み取れませんでした。Kotlin/JVM 2.x の kotlinc を確認してください。",
        "Couldn't read the diagnostics. Check that kotlinc is from Kotlin/JVM 2.x.",
      );
    case "failed":
      return tr(
        "Kotlin の検査に失敗しました。kotlinc と JDK を確認して再試行してください。",
        "Kotlin check failed. Verify kotlinc and the JDK, then retry.",
      );
  }
}

export function useKotlinCheck(
  sessionId: string,
  path: string,
  pane: React.RefObject<editor.IStandaloneCodeEditor | null>,
  showProblems: () => void,
) {
  const active = useRef<string>(undefined);
  const [status, setStatus] = useState<Status>();
  const cancel = useCallback(() => {
    const request = active.current;
    if (!request) return false;
    active.current = undefined;
    void call("cancelKotlinCheck", sessionId, request).catch(() => {});
    return true;
  }, [sessionId]);
  useLayoutEffect(() => {
    return () => {
      cancel();
    };
  }, [cancel, path]);

  function clear() {
    if (!path.endsWith(".kt")) return;
    const wasRunning = cancel();
    const model = pane.current?.getModel();
    if (model) showIssues(model, [], markerOwner);
    setStatus((previous) =>
      wasRunning || previous?.kind === "edited"
        ? { kind: "edited" }
        : undefined,
    );
  }

  async function inspect() {
    const model = pane.current?.getModel();
    if (!model || active.current) return;
    const version = model.getVersionId();
    const text = model.getValue(undefined, true);
    showIssues(model, [], markerOwner);
    showProblems();
    if (new TextEncoder().encode(text).byteLength > KOTLIN_INPUT_MAX_BYTES) {
      setStatus({ kind: "inputLimit" });
      return;
    }
    const request = crypto.randomUUID();
    active.current = request;
    setStatus({ kind: "running" });
    const result = await call(
      "checkKotlin",
      sessionId,
      path,
      request,
      text,
    ).catch(() => ({ kind: "failed" }) as const);
    if (active.current !== request) return;
    active.current = undefined;
    if (pane.current?.getModel() !== model || model.isDisposed()) return;
    if (model.getVersionId() !== version) {
      setStatus({ kind: "edited" });
      return;
    }
    if (result.kind === "checked") {
      showIssues(model, result.issues, markerOwner);
      setStatus({
        kind: "checked",
        version,
        empty: result.issues.length === 0,
      });
    } else setStatus(result);
  }

  const running = status?.kind === "running";
  const startNames = ["Kotlin で検査", "Check with Kotlin"] as const;
  const stopNames = ["Kotlin 検査を中止", "Stop Kotlin check"] as const;
  const label = running ? tr(...stopNames) : tr(...startNames);
  const searchNames = running ? [...startNames, ...stopNames] : startNames;
  const toolbar = path.endsWith(".kt") && (
    <FileAction terms={searchNames.join(" ")}>
      <button
        className={editorAction}
        type="button"
        aria-label={label}
        title={label}
        onClick={() => {
          if (cancel()) setStatus({ kind: "cancelled" });
          else void inspect();
        }}
      >
        {running ? (
          <Square aria-hidden="true" className="@max-[490px]:hidden" />
        ) : (
          <Run aria-hidden="true" className="@max-[490px]:hidden" />
        )}
        {label}
      </button>
    </FileAction>
  );
  const result =
    status &&
    (status.kind === "checked" ? (
      <div className="mb-1">
        <p>
          {tr(
            "このファイル、Kotlin 標準ライブラリ、JDK のみ",
            "This file, the Kotlin standard library, and the JDK only",
          )}
        </p>
        {status.empty && (
          <output>
            {tr("Kotlin の指摘はありません。", "No Kotlin issues.")}
          </output>
        )}
      </div>
    ) : status.kind === "running" ? (
      <output>{tr("検査中…", "Checking…")}</output>
    ) : status.kind === "cancelled" || status.kind === "edited" ? (
      <output>{message(status.kind)}</output>
    ) : (
      <div role="alert" className="text-[#ffaaa2]">
        {message(status.kind)}
      </div>
    ));
  return {
    toolbar,
    result,
    clear,
    canReveal: (marker: editor.IMarker, model: editor.ITextModel) =>
      marker.owner !== markerOwner ||
      (status?.kind === "checked" && status.version === model.getVersionId()),
  };
}
