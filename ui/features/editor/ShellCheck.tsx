import { FileAction } from "./FileActionBar.tsx";
import { editor, MarkerSeverity } from "monaco-editor/editor/editor.api.js";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ShellCheckResult } from "../../../src/modules/editor/shellCheck.ts";
import { call } from "../../shared/bridge.ts";
import { Run } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "./editorStyles.ts";

const owner = "grove-shellcheck";
const INPUT_MAX_BYTES = 1024 * 1024;
const severity = {
  error: MarkerSeverity.Error,
  warning: MarkerSeverity.Warning,
  info: MarkerSeverity.Info,
  style: MarkerSeverity.Hint,
};
type Failure = Exclude<ShellCheckResult["kind"], "checked">;
type Status =
  | { kind: "running" | "edited" | Failure }
  | {
      kind: "checked";
      model: editor.ITextModel;
      version: number;
      shown: number;
      total: number;
    };

const shellInterpreters = new Set([
  "sh",
  "ash",
  "dash",
  "bash",
  "bats",
  "busybox",
  "ksh",
  "ksh88",
  "ksh93",
  "oksh",
]);

function hasShellShebang(text: string) {
  const shebang = /^\uFEFF?#![ \t]*([^\r\n]+)/u.exec(text)?.[1];
  if (!shebang) return false;
  const [launcher, ...args] = shebang
    .replace(/(^|\/)env[ \t]+--split-string=/u, "$1env ")
    .split(/[ \t]+/u);
  const name = launcher?.split("/").at(-1);
  const shell =
    name === "env"
      ? args.find((arg) => !arg.startsWith("-") && !arg.includes("="))
      : name;
  return !!shell && shellInterpreters.has(shell);
}

function message(kind: Failure) {
  switch (kind) {
    case "changed":
      return tr(
        "ファイルを確認できませんでした。開き直して再試行してください。",
        "Couldn't verify the file. Reopen it and try again.",
      );
    case "unavailable":
      return tr(
        "ShellCheck を起動できません。Grove を起動した環境の PATH を確認してください。",
        "Couldn't start ShellCheck. Check the PATH used to start Grove.",
      );
    case "inputLimit":
      return tr("本文が 1 MiB を超えています。", "The buffer exceeds 1 MiB.");
    case "outputLimit":
      return tr(
        "ShellCheck の出力が上限を超えました。",
        "ShellCheck exceeded the output limit.",
      );
    case "timeout":
      return tr(
        "ShellCheck の検査が時間切れになりました。",
        "ShellCheck timed out.",
      );
    case "cancelled":
      return tr(
        "ShellCheck の検査を中止しました。",
        "The ShellCheck check was stopped.",
      );
    case "invalidOutput":
      return tr(
        "診断結果を読み取れませんでした。ShellCheck のバージョンを確認してください。",
        "Couldn't read the diagnostics. Check your ShellCheck version.",
      );
    case "failed":
      return tr(
        "ShellCheck の検査に失敗しました。ShellCheck を確認して再試行してください。",
        "ShellCheck failed. Verify your installation and retry.",
      );
  }
}

export function useShellCheck(
  sessionId: string,
  path: string,
  pane: React.RefObject<editor.IStandaloneCodeEditor | null>,
  showProblems: () => void,
) {
  const shellExtension = /\.(sh|bash|dash|ksh|bats)$/i.test(path);
  const [shebang, setShebang] = useState(false);
  const supported = shellExtension || shebang;
  const active = useRef<string>(undefined);
  const [status, setStatus] = useState<Status>();
  const cancel = useCallback(() => {
    const request = active.current;
    if (!request) return false;
    active.current = undefined;
    void call("cancelShellCheck", sessionId, request).catch(() => {});
    return true;
  }, [sessionId]);
  useLayoutEffect(() => {
    return () => {
      cancel();
    };
  }, [cancel, path]);

  function setModel(model: editor.ITextModel) {
    cancel();
    setStatus(undefined);
    if (!shellExtension) setShebang(hasShellShebang(model.getLineContent(1)));
  }

  function clear(firstLineChanged: boolean) {
    const model = pane.current?.getModel();
    if (firstLineChanged && !shellExtension && model && !model.isDisposed())
      setShebang(hasShellShebang(model.getLineContent(1)));
    if (!supported) return;
    const wasRunning = cancel();
    if (model && !model.isDisposed()) editor.setModelMarkers(model, owner, []);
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
    editor.setModelMarkers(model, owner, []);
    showProblems();
    if (new TextEncoder().encode(text).byteLength > INPUT_MAX_BYTES) {
      setStatus({ kind: "inputLimit" });
      return;
    }
    const request = crypto.randomUUID();
    active.current = request;
    setStatus({ kind: "running" });
    const result = await call(
      "checkShell",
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
      editor.setModelMarkers(
        model,
        owner,
        result.diagnostics.map((issue) => ({
          source: "ShellCheck",
          code: `SC${issue.code}`,
          message: `SC${issue.code} · ${issue.message}`,
          severity: severity[issue.level],
          startLineNumber: issue.line,
          startColumn: issue.column,
          endLineNumber: issue.endLine,
          endColumn: issue.endColumn,
        })),
      );
      setStatus({
        kind: "checked",
        model,
        version,
        shown: result.diagnostics.length,
        total: result.total,
      });
    } else setStatus(result);
  }

  const names = ["ShellCheck で検査", "Check with ShellCheck"] as const;
  const label = tr(...names);
  const toolbar = supported && (
    <FileAction terms={names.join(" ")}>
      <button
        className={editorAction}
        type="button"
        title={label}
        aria-disabled={status?.kind === "running"}
        onClick={() => void inspect()}
      >
        <Run aria-hidden="true" className="@max-[490px]:hidden" />
        {label}
      </button>
    </FileAction>
  );
  const result =
    status &&
    (status.kind === "running" ? (
      <output>{tr("ShellCheck で検査中…", "Checking with ShellCheck…")}</output>
    ) : status.kind === "edited" ? (
      <output>
        {tr(
          "検査中に本文が変わりました。もう一度検査してください。",
          "The buffer changed during inspection. Run the check again.",
        )}
      </output>
    ) : status.kind === "checked" ? (
      status.total === 0 ? (
        <output>
          {tr("ShellCheck の指摘はありません。", "No ShellCheck issues.")}
        </output>
      ) : (
        status.shown < status.total && (
          <output>
            {tr(
              "ShellCheck の指摘 " +
                status.total +
                " 件のうち、先頭 " +
                status.shown +
                " 件を表示しています。",
              "Showing the first " +
                status.shown +
                " of " +
                status.total +
                " ShellCheck issues.",
            )}
          </output>
        )
      )
    ) : (
      <div role="alert" className="text-[#ffaaa2]">
        {message(status.kind)}
      </div>
    ));
  return {
    toolbar,
    result,
    clear,
    setModel,
    canReveal: (marker: editor.IMarker, model: editor.ITextModel) =>
      marker.owner !== owner ||
      (status?.kind === "checked" &&
        status.model === model &&
        status.version === model.getVersionId()),
  };
}
