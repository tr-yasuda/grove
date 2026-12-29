import { useId, useLayoutEffect, useRef, useState } from "react";
import type {
  JavaExceptionStop,
  JavaRunFailure,
  JavaRunOptions,
  JavaRunPreview,
} from "../../../src/modules/java/runContract.ts";
import { call } from "../../shared/bridge.ts";
import { Run } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { editorAction } from "../editor/editorStyles.ts";

export function javaRunMessage(kind: JavaRunFailure) {
  switch (kind) {
    case "changed":
      return tr(
        "確認した作業先、保存版、または JDK が変わりました。ファイルを開き直して確認してください。",
        "The worktree, saved source, or JDK changed. Reopen the file and review the launch again.",
      );
    case "jdk":
      return tr(
        "コンパイラーと JDI を含む JDK 17 以降の bin を Grove の PATH に追加してください。",
        "Add the bin directory of JDK 17 or later with the compiler and JDI to Grove’s PATH.",
      );
    case "encoding":
      return tr(
        "JDK が起動引数を UTF-8 として読み取れませんでした。UTF-8 ロケールを使える環境を確認してください。",
        "The JDK could not read UTF-8 arguments. Check that a UTF-8 locale is available.",
      );
    case "busy":
      return tr(
        "このセッションの実行が終わってから再試行してください。",
        "Retry when the execution in this session has finished.",
      );
    case "compile":
      return tr(
        "コンパイルに失敗しました。標準エラーでソースの指摘を確認してください。",
        "Compilation failed. Check standard error for source diagnostics.",
      );
    case "inspectionTimeout":
      return tr(
        "変数の読み取りに JVM が応答しなかったため、実行を終了しました。",
        "The JVM stopped responding while reading variables. The run was ended.",
      );
    case "debugger":
      return tr(
        "起動した JVM のデバッガーを利用できませんでした。標準エラーと JDK を確認してください。",
        "Could not use the debugger for the JVM that Grove started. Check standard error and the JDK.",
      );
    case "process":
      return tr(
        "Java の実行結果を受け取れませんでした。標準エラーを確認してください。",
        "Could not receive the Java execution result. Check standard error.",
      );
    case "gradle":
      return tr(
        "Gradle のテスト JVM に接続できませんでした。出力を確認してください。",
        "Could not connect to the Gradle test JVM. Check the output.",
      );
    case "breakpoint":
      return tr(
        "選んだメソッドの指定行で停止しませんでした。ソースとテスト結果を確認してください。",
        "The selected method did not reach the requested line. Check the source and test results.",
      );
    case "cleanup":
      return tr(
        "Java と同じプロセスグループの終了を確認できませんでした。終了を再確認してください。",
        "Could not verify that the Java process group has exited. Check again.",
      );
    case "timeout":
      return tr(
        "Java のコンパイルまたは起動が時間内に終わらず、停止しました。",
        "Java did not compile or start in time. The launch was stopped.",
      );
  }
}

const title = () => tr("Java を実行またはデバッグ", "Run or debug Java");
const control =
  "min-w-0 w-full rounded border border-grove-line bg-grove-dark px-2 py-1";
const exceptionStops = {
  off: ["無効", "Off"],
  uncaught: ["未捕捉のみ", "Uncaught only"],
  caught: ["捕捉ありのみ", "Caught only"],
  all: ["捕捉ありと未捕捉", "Caught and uncaught"],
} as const satisfies Record<JavaExceptionStop, readonly [string, string]>;

function isExceptionStop(value: string): value is JavaExceptionStop {
  return Object.hasOwn(exceptionStops, value);
}

function exceptionStopLabel(mode: JavaExceptionStop) {
  const [ja, en] = exceptionStops[mode];
  return tr(ja, en);
}

export function JavaRunLaunch({
  session,
  path,
  source,
  disabled,
  selectedLine,
  refresh,
}: {
  session: string;
  path: string;
  source: string;
  disabled: boolean;
  selectedLine: () => number;
  refresh: () => void;
}) {
  const [request, setRequest] = useState<{ source: string; line: number }>();
  if (request && (disabled || request.source !== source)) setRequest(undefined);
  return (
    <>
      <button
        type="button"
        className={editorAction}
        aria-label={title()}
        title={
          disabled
            ? tr(
                "先に Java ファイルを保存してください",
                "Save the Java file first",
              )
            : title()
        }
        disabled={disabled}
        onClick={() => setRequest({ source, line: selectedLine() })}
      >
        <Run aria-hidden="true" />
        <span>Java</span>
      </button>
      {request && !disabled && request.source === source && (
        <JavaLaunchDialog
          session={session}
          path={path}
          source={source}
          selectedLine={request.line}
          refresh={refresh}
          close={() => setRequest(undefined)}
        />
      )}
    </>
  );
}

function parseArguments(input: string) {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    return;
  }
  if (!Array.isArray(value) || value.length > 100) return;
  const args: string[] = [];
  let size = 0;
  const encoder = new TextEncoder();
  for (const argument of value) {
    if (typeof argument !== "string" || /[\0\uD800-\uDFFF]/u.test(argument))
      return;
    size += encoder.encode(argument).length + 1;
    if (size > 32 * 1024) return;
    args.push(argument);
  }
  return args;
}

function parseLines(input: string) {
  if (!input.trim()) return [];
  const fields = input.split(",").map((line) => line.trim());
  if (fields.length > 50 || fields.some((line) => !/^\d+$/.test(line))) return;
  const lines = fields.map(Number);
  if (
    lines.some(
      (line) =>
        !Number.isSafeInteger(line) || line < 1 || line > 8 * 1024 * 1024,
    )
  )
    return;
  return lines;
}

function JavaLaunchDialog({
  session,
  path,
  source,
  selectedLine,
  close,
  refresh,
}: {
  session: string;
  path: string;
  source: string;
  selectedLine: number;
  close: () => void;
  refresh: () => void;
}) {
  const [mode, setMode] = useState<JavaRunOptions["mode"]>("run");
  const [args, setArgs] = useState("[]");
  const [lines, setLines] = useState(String(selectedLine));
  const [exceptionStop, setExceptionStop] = useState<JavaExceptionStop>("off");
  const [preview, setPreview] = useState<JavaRunPreview>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const receipt = useRef<string | undefined>(undefined);
  const back = useRef<HTMLButtonElement>(null);
  const modeSelect = useRef<HTMLSelectElement>(null);
  const active = useDialogLifetime();
  const breakpointId = useId();
  const breakpointHintId = useId();

  useLayoutEffect(
    () => () => {
      if (receipt.current)
        void call("cancelJavaRunReview", session, receipt.current).catch(
          () => {},
        );
    },
    [session],
  );
  useLayoutEffect(() => {
    if (preview) back.current?.focus();
    else modeSelect.current?.focus();
  }, [preview]);

  async function prepare() {
    const argumentsList = parseArguments(args);
    const breakpoints = mode === "debug" ? parseLines(lines) : [];
    if (!argumentsList || !breakpoints) {
      setError(
        !argumentsList
          ? tr(
              '引数を文字列の JSON 配列で入力してください。例 ["two words", ""]',
              'Enter a JSON array of strings, for example ["two words", ""].',
            )
          : tr(
              "停止点は正の行番号をカンマで区切って入力してください。",
              "Enter positive breakpoint line numbers separated by commas.",
            ),
      );
      return;
    }
    setPending(true);
    setError("");
    try {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(source),
      );
      if (!active.current) return;
      const version = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      const result = await call("prepareJavaRun", session, path, {
        mode,
        args: argumentsList,
        breakpoints,
        exceptionStop: mode === "debug" ? exceptionStop : "off",
        version,
      });
      if (!active.current) {
        if ("approval" in result)
          await call("cancelJavaRunReview", session, result.approval);
      } else if ("approval" in result) {
        receipt.current = result.approval;
        setPreview(result);
      } else setError(javaRunMessage(result.kind));
    } catch {
      if (active.current) setError(javaRunMessage("process"));
    } finally {
      if (active.current) setPending(false);
    }
  }

  async function start(plan: JavaRunPreview) {
    setPending(true);
    try {
      const started = await call("startJavaRun", session, plan.approval);
      receipt.current = undefined;
      refresh();
      if (!active.current) return;
      if (started) close();
      else {
        setPreview(undefined);
        setError(javaRunMessage("changed"));
      }
    } catch {
      refresh();
      if (active.current)
        setError(
          tr(
            "起動の応答が届きませんでした。再試行する前に Java の実行欄を確認してください。",
            "The launch response was lost. Check the Java run panel before retrying.",
          ),
        );
    } finally {
      if (active.current) setPending(false);
    }
  }

  function revise() {
    if (receipt.current)
      void call("cancelJavaRunReview", session, receipt.current).catch(
        () => {},
      );
    receipt.current = undefined;
    setPreview(undefined);
    setError("");
  }

  return (
    <Modal title={title()} close={close}>
      <form
        className="dialog relative flex w-[min(38rem,calc(100vw-2rem))] max-h-[78dvh] flex-col gap-3 overflow-y-auto p-4 whitespace-normal"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending && !preview) void prepare();
        }}
      >
        <h2 className="text-base font-semibold">
          {preview
            ? tr("Java の起動内容を確認", "Review Java launch")
            : title()}
        </h2>
        {preview ? (
          <>
            <dl className="m-0 grid min-w-0 grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm [&>dd]:m-0 [&>dd]:min-w-0 [&>dd]:font-mono [&>dd]:wrap-anywhere [&>dt]:wrap-anywhere">
              <dt>{tr("保存済みソース", "Saved source")}</dt>
              <dd>{preview.path}</dd>
              <dt>{tr("作業ディレクトリ", "Working directory")}</dt>
              <dd>{preview.cwd}</dd>
              <dt>JDK {preview.jdk}</dt>
              <dd>{preview.executable}</dd>
              <dt>{tr("モード", "Mode")}</dt>
              <dd>
                {preview.mode === "debug"
                  ? tr("デバッグ", "Debug")
                  : tr("実行", "Run")}
              </dd>
              <dt>{tr("引数", "Arguments")}</dt>
              <dd className="whitespace-pre-wrap">
                {JSON.stringify(preview.args)}
              </dd>
              {preview.mode === "debug" && (
                <>
                  <dt>{tr("例外で停止", "Stop on exceptions")}</dt>
                  <dd>{exceptionStopLabel(preview.exceptionStop ?? "off")}</dd>
                  <dt>{tr("停止点", "Breakpoints")}</dt>
                  <dd>
                    {preview.breakpoints.join(", ") ||
                      (preview.exceptionStop && preview.exceptionStop !== "off"
                        ? tr("なし", "None")
                        : tr(
                            "main の最初の実行行",
                            "First executable line in main",
                          ))}
                  </dd>
                </>
              )}
            </dl>
            <p className="rounded border border-grove-line px-3 py-2 text-sm">
              {tr(
                "コードはローカルユーザーの権限で動きます。ファイルの書き換え、ネットワーク通信、子プロセスの起動ができます。信頼できるコードだけを実行してください。",
                "The code runs with your local permissions. It can modify files, access the network, and start processes. Run only code you trust.",
              )}
            </p>
          </>
        ) : (
          <>
            <p className="font-mono text-sm wrap-anywhere">{path}</p>
            <label className="grid gap-1">
              {tr("モード", "Mode")}
              <select
                ref={modeSelect}
                className={control}
                value={mode}
                disabled={pending}
                onChange={(event) =>
                  setMode(
                    event.currentTarget.value === "debug" ? "debug" : "run",
                  )
                }
              >
                <option value="run">{tr("実行", "Run")}</option>
                <option value="debug">{tr("デバッグ", "Debug")}</option>
              </select>
            </label>
            <label className="grid gap-1">
              {tr("引数（JSON 配列）", "Arguments (JSON array)")}
              <textarea
                className={`${control} font-mono`}
                rows={2}
                value={args}
                maxLength={40000}
                disabled={pending}
                onChange={(event) => setArgs(event.currentTarget.value)}
              />
            </label>
            {mode === "debug" && (
              <>
                <label className="grid gap-1">
                  {tr("例外で停止", "Stop on exceptions")}
                  <select
                    className={control}
                    value={exceptionStop}
                    disabled={pending}
                    onChange={({ currentTarget: { value } }) => {
                      if (isExceptionStop(value)) setExceptionStop(value);
                    }}
                  >
                    {Object.entries(exceptionStops).map(([kind, [ja, en]]) => (
                      <option key={kind} value={kind}>
                        {tr(ja, en)}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="grid gap-1">
                  <label htmlFor={breakpointId}>
                    {tr("停止点の行番号", "Breakpoint lines")}
                  </label>
                  <input
                    id={breakpointId}
                    aria-describedby={breakpointHintId}
                    className={control}
                    value={lines}
                    maxLength={500}
                    disabled={pending}
                    onChange={(event) => setLines(event.currentTarget.value)}
                    placeholder="12, 18"
                  />
                  <small id={breakpointHintId}>
                    {exceptionStop === "off"
                      ? tr(
                          "空欄にすると main の最初の実行行で停止します。",
                          "Leave empty to stop on the first executable line in main.",
                        )
                      : tr(
                          "空欄にすると例外だけで停止します。",
                          "Leave empty to stop only on exceptions.",
                        )}
                  </small>
                </div>
              </>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-sm wrap-anywhere">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
          {preview ? (
            <>
              <button
                type="button"
                ref={back}
                disabled={pending}
                onClick={revise}
              >
                {tr("設定に戻る", "Back to settings")}
              </button>
              <button
                type="button"
                className="primary"
                disabled={pending}
                onClick={() => void start(preview)}
              >
                {tr("実行を開始", "Start Java")}
              </button>
            </>
          ) : (
            <button type="submit" className="primary" disabled={pending}>
              {tr("実行内容を確認", "Review launch")}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}
