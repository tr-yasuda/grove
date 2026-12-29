import { useLayoutEffect, useRef, useState } from "react";
import type {
  NodeExceptionPauseMode,
  NodeRunOptions,
  NodeRunPreview,
  NodeRunState,
  ScriptRunner,
} from "../../../src/modules/nodeRun/contract.ts";
import { call } from "../../shared/bridge.ts";
import { Run } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { editorAction } from "../editor/editorStyles.ts";
import { nodeRunMessage, scriptLaunchTitles } from "./messages.ts";

type LaunchFile = {
  session: string;
  path: string;
  source: string;
  line: number;
  runner: ScriptRunner;
};
type Mode = NodeRunOptions["mode"];
const launcherLabels: Record<ScriptRunner, readonly [string, string]> = {
  node: ["Node.js", "Node.js"],
  shell: ["シェル", "Shell"],
  groovy: ["Groovy", "Groovy"],
};

const startLabels = {
  node: "Start Node.js",
  shell: "Start shell script",
  groovy: "Start Groovy script",
} satisfies Record<ScriptRunner, string>;

const exceptionModes = {
  none: ["停止しない", "Do not pause"],
  uncaught: ["未捕捉の例外のみ", "Uncaught exceptions only"],
  all: ["すべての例外", "All exceptions"],
} satisfies Record<NodeExceptionPauseMode, [string, string]>;

function parseArgs(input: string) {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    return;
  }
  if (!Array.isArray(value) || value.length > 64) return;
  const args: string[] = [];
  for (const arg of value) {
    if (
      typeof arg !== "string" ||
      arg.length > 1024 ||
      /[\0\uD800-\uDFFF]/u.test(arg)
    )
      return;
    args.push(arg);
  }
  return args;
}

function parseBreakpoints(input: string) {
  if (!input.trim()) return [];
  const lines = input.split(",").map((line) => line.trim());
  if (lines.length > 32 || lines.some((line) => !/^\d+$/.test(line))) return;
  const numbers = lines.map(Number);
  if (numbers.some((line) => !Number.isSafeInteger(line) || line < 1)) return;
  return numbers;
}

async function contentVersion(text: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function NodeRunLaunch({
  session,
  path,
  source,
  selectedLine,
  runner = "node",
  disabled,
  onRunChange,
}: {
  session: string;
  path: string;
  source: string;
  selectedLine: () => number;
  runner?: ScriptRunner;
  disabled: boolean;
  onRunChange: (started?: NodeRunState) => void;
}) {
  const [file, setFile] = useState<LaunchFile>();
  const label = tr(...scriptLaunchTitles[runner]);
  if (
    file &&
    (disabled ||
      file.source !== source ||
      file.session !== session ||
      file.path !== path)
  )
    setFile(undefined);
  return (
    <>
      <button
        type="button"
        className={editorAction}
        aria-label={label}
        title={
          disabled
            ? tr(
                "実行するファイルを保存してください",
                "Save the file before running it",
              )
            : label
        }
        disabled={disabled}
        onClick={() =>
          setFile({ session, path, source, line: selectedLine(), runner })
        }
      >
        <Run aria-hidden="true" />
        <span data-file-action-label className="@max-[340px]:sr-only">
          {tr(...launcherLabels[runner])}
        </span>
      </button>
      {file &&
        !disabled &&
        file.source === source &&
        file.session === session &&
        file.path === path && (
          <LaunchDialog
            file={file}
            onRunChange={onRunChange}
            close={() => setFile(undefined)}
          />
        )}
    </>
  );
}

function LaunchDialog({
  file,
  close,
  onRunChange,
}: {
  file: LaunchFile;
  close: () => void;
  onRunChange: (started?: NodeRunState) => void;
}) {
  const [mode, setMode] = useState<Mode>("run");
  const [pauseOnExceptions, setPauseOnExceptions] =
    useState<NodeExceptionPauseMode>("none");
  const [argumentText, setArgumentText] = useState("[]");
  const [pointText, setPointText] = useState(String(file.line));
  const [preview, setPreview] = useState<NodeRunPreview>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const approval = useRef<string | undefined>(undefined);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const active = useDialogLifetime();
  const { session, path, source, runner } = file;
  const title = tr(...scriptLaunchTitles[runner]);

  useLayoutEffect(
    () => () => {
      if (approval.current)
        void call("cancelNodeRunPreview", session, approval.current).catch(
          () => {},
        );
    },
    [session],
  );
  useLayoutEffect(() => {
    if (preview) cancelButton.current?.focus();
  }, [preview]);

  async function prepare() {
    const args = parseArgs(argumentText);
    const breakpoints = mode === "debug" ? parseBreakpoints(pointText) : [];
    if (!args || !breakpoints) {
      setError(
        !args
          ? tr(
              '引数を文字列の JSON 配列で入力してください。例 ["--mode", "two words"]',
              'Enter arguments as a JSON string array such as ["--mode", "two words"].',
            )
          : tr(
              "停止点に正の行番号をカンマ区切りで入力してください。",
              "Enter a comma-separated list of positive line numbers.",
            ),
      );
      return;
    }
    setError("");
    setPending(true);
    try {
      const version = await contentVersion(source);
      if (!active.current) return;
      const prepared =
        runner === "node"
          ? await call("prepareNodeRun", session, path, {
              version,
              mode,
              args,
              breakpoints,
              pauseOnExceptions: mode === "debug" ? pauseOnExceptions : "none",
            })
          : await call(
              runner === "shell" ? "prepareShellRun" : "prepareGroovyRun",
              session,
              path,
              { version, args },
            );
      if (!active.current) {
        if (prepared.kind === "ready")
          await call("cancelNodeRunPreview", session, prepared.token);
        return;
      }
      if (prepared.kind === "ready") {
        approval.current = prepared.token;
        setPreview(prepared);
      } else setError(nodeRunMessage(prepared.kind, runner));
    } catch {
      if (active.current) setError(nodeRunMessage("failed", runner));
    } finally {
      if (active.current) setPending(false);
    }
  }

  async function start(plan: NodeRunPreview) {
    setPending(true);
    const result = await call("startNodeRun", session, plan.token).catch(
      () => ({ kind: "failed" }) as const,
    );
    if (result.kind === "started") {
      approval.current = undefined;
      onRunChange({
        id: result.id,
        path: plan.path,
        mode: plan.mode,
        ...(plan.interpreter && { interpreter: plan.interpreter }),
        phase: "starting",
        stdout: "",
        stderr: "",
        clipped: false,
      });
      if (active.current) close();
    } else {
      onRunChange();
      if (active.current) {
        setPreview(undefined);
        setError(nodeRunMessage(result.kind, runner));
        setPending(false);
      }
    }
  }

  return (
    <Modal title={title} close={close}>
      <form
        className="dialog relative max-h-[calc(100dvh-1.5rem)] w-[560px] max-w-[calc(100vw-1.5rem)] overflow-auto whitespace-normal"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending) void (preview ? start(preview) : prepare());
        }}
      >
        <h3>{title}</h3>
        {preview ? (
          <>
            <p>
              {tr(
                "スクリプトと依存関係はローカルユーザーの権限で動き、ファイルの変更やネットワークへの接続ができます。信頼できるコードだけ実行してください。",
                "The script and its dependencies run with your local user permissions. They can modify files and access the network. Run only code you trust.",
              )}
            </p>
            <dl className="my-3 grid gap-2 wrap-anywhere">
              {preview.interpreter && (
                <LaunchDetail
                  label={tr("インタープリター", "Interpreter")}
                  value={preview.interpreter}
                />
              )}
              <LaunchDetail
                label={tr("実行ファイル", "Executable")}
                value={preview.executable}
              />
              <LaunchDetail
                label={tr("作業ディレクトリ", "Working directory")}
                value={preview.cwd}
              />
              <LaunchDetail
                label={tr("対象ファイル", "Script")}
                value={preview.path}
              />
              <LaunchDetail
                label={tr("引数", "Arguments")}
                value={JSON.stringify(preview.args)}
              />
              {preview.mode === "cpu" && (
                <LaunchDetail
                  label={tr("モード", "Mode")}
                  value={tr("CPU 計測", "CPU profiling")}
                />
              )}
              {preview.mode === "debug" && (
                <>
                  <LaunchDetail
                    label={tr("停止点の行番号", "Breakpoint lines")}
                    value={
                      preview.breakpoints.join(", ") ||
                      tr("起動時の停止", "Stop on entry")
                    }
                  />
                  <LaunchDetail
                    label={tr("例外で停止", "Pause on exceptions")}
                    value={tr(...exceptionModes[preview.pauseOnExceptions])}
                  />
                </>
              )}
            </dl>
            {preview.interpreter && (
              <p className="text-grove-dim">
                {preview.interpreter === "groovy"
                  ? tr(
                      "Groovy はユーザーの起動スクリプトがあれば実行します。標準入力は空です。対話入力やスクリプト自身の位置が必要な場合は端末で実行してください。",
                      "Groovy runs the user startup script if present. Standard input is empty. Use a terminal for interactive input or scripts that need their own location.",
                    )
                  : tr(
                      "標準入力は空です。確認した版のコピーを開くため、$0 と BASH_SOURCE[0] は /dev/fd/3 になります。対話入力やスクリプト自身の位置が必要な場合は端末で実行してください。",
                      "Standard input is empty. Grove opens a copy of the confirmed version, so $0 and BASH_SOURCE[0] are /dev/fd/3. Use a terminal for interactive input or scripts that need their own location.",
                    )}{" "}
                {tr(
                  "実行が終了するか停止したときは、同じプロセスグループの子プロセスも終了します。",
                  "When the run exits or you stop it, child processes in the same process group also end.",
                )}
              </p>
            )}
            {preview.mode === "cpu" && (
              <p className="text-grove-dim">
                {tr(
                  "短時間で終了する実行向けです。Node.js のメインスレッドを exit イベントまで計測し、サンプルの蓄積に伴ってメモリ使用量が増えます。",
                  "Use this mode for short runs. It samples the Node.js main thread until the exit event, and memory use grows as samples accumulate.",
                )}
              </p>
            )}
            {preview.pauseOnExceptions === "uncaught" && (
              <p className="text-grove-dim">
                {tr(
                  "ES Modules の読み込み中の例外で止まらない場合は「すべての例外」を選んでください。",
                  'If an exception while loading an ES module does not pause execution, choose "All exceptions".',
                )}
              </p>
            )}
            {preview.pauseOnExceptions !== "none" && (
              <p className="text-grove-dim">
                {tr(
                  "例外の情報を組み立てる際に V8 が Error の getter を呼ぶことがあります。",
                  "V8 may call Error getters while building exception details.",
                )}
              </p>
            )}
          </>
        ) : (
          <fieldset
            disabled={pending}
            className="m-0 grid min-w-0 gap-3 border-0 p-0"
          >
            <p className="wrap-anywhere">
              <code>{path}</code>
            </p>
            {runner === "node" && (
              <label className="flex items-center gap-2">
                {tr("モード", "Mode")}
                <select
                  value={mode}
                  onChange={(event) =>
                    setMode(
                      event.currentTarget.value === "debug" ||
                        event.currentTarget.value === "cpu"
                        ? event.currentTarget.value
                        : "run",
                    )
                  }
                >
                  <option value="run">{tr("実行", "Run")}</option>
                  <option value="debug">{tr("デバッグ", "Debug")}</option>
                  <option value="cpu">{tr("CPU 計測", "CPU profiling")}</option>
                </select>
              </label>
            )}
            <label className="grid gap-1">
              {tr("引数（JSON 配列）", "Arguments (JSON array)")}
              <textarea
                rows={2}
                className="resize-y border border-grove-line bg-[#101512] px-2 py-1 font-mono [font-variant-ligatures:none]"
                value={argumentText}
                onChange={(event) => setArgumentText(event.currentTarget.value)}
                spellCheck={false}
              />
            </label>
            {mode === "debug" && (
              <label className="grid gap-1">
                {tr("停止点の行番号", "Breakpoint lines")}
                <input
                  value={pointText}
                  onChange={(event) => setPointText(event.currentTarget.value)}
                  placeholder={tr("起動時の停止", "Stop on entry")}
                  aria-describedby="node-run-breakpoint-hint"
                />
                <span id="node-run-breakpoint-hint" className="text-grove-dim">
                  {tr(
                    "複数行はカンマで区切ります。",
                    "Separate line numbers with commas.",
                  )}
                </span>
              </label>
            )}
            {mode === "debug" && (
              <label className="flex flex-wrap items-center gap-2">
                {tr("例外で停止", "Pause on exceptions")}
                <select
                  value={pauseOnExceptions}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setPauseOnExceptions(
                      value === "uncaught" || value === "all" ? value : "none",
                    );
                  }}
                >
                  {Object.entries(exceptionModes).map(([value, [ja, en]]) => (
                    <option key={value} value={value}>
                      {tr(ja, en)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </fieldset>
        )}
        {error && (
          <p role="alert" className="text-[#ffaaa2]">
            {error}
          </p>
        )}
        <div className="bar mt-3 flex-wrap">
          <button ref={cancelButton} type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
          <button type="submit" className="primary" disabled={pending}>
            {preview
              ? tr("実行を開始", startLabels[runner])
              : tr("実行内容を確認", "Review launch")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function LaunchDetail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-grove-dim">{label}</dt>
      <dd className="m-0">
        <code className="whitespace-pre-wrap [font-variant-ligatures:none]">
          {value}
        </code>
      </dd>
    </div>
  );
}
