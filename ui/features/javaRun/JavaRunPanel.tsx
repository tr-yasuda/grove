import {
  type RunPanelReply,
  type RunPanelSelection,
  useRunPanelFocus,
} from "../runningPrograms/runPanelFocus.ts";
import { useEffect, useLayoutEffect, useRef, useState, type Ref } from "react";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import type {
  JavaMove,
  JavaRunState,
} from "../../../src/modules/java/runContract.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "../editor/editorStyles.ts";
import { javaRunMessage } from "./JavaRunLaunch.tsx";
import {
  JavaRunVariables,
  type JavaValueSelection,
} from "./JavaRunVariables.tsx";

const REFRESH_MS = 250;
const steps = [
  ["continue", "再開", "Resume"],
  ["over", "ステップオーバー", "Step over"],
  ["into", "ステップイン", "Step into"],
  ["out", "ステップアウト", "Step out"],
] as const satisfies ReadonlyArray<readonly [JavaMove, string, string]>;

type OpenLocation = (
  location: WorktreeLocation,
  signal: AbortSignal,
) => Promise<boolean>;

function phaseLabel(state: JavaRunState) {
  switch (state.phase) {
    case "compiling":
      return tr("コンパイル中", "Compiling");
    case "connecting":
      return tr("Gradle のテスト JVM を起動中", "Starting the Gradle test JVM");
    case "running":
      return state.resuming
        ? tr("再開処理中", "Resuming")
        : tr("実行中", "Running");
    case "paused":
      return tr("一時停止中", "Paused");
    case "stopping":
      return tr("停止処理中", "Stopping");
    case "finished":
      if (state.stopped) return tr("停止しました", "Stopped");
      if (state.error) return tr("実行できませんでした", "Run failed");
      return tr(`終了コード ${state.exitCode}`, `Exit code ${state.exitCode}`);
  }
}

export function JavaRunPanel({
  session,
  revision,
  openLocation,
  selection,
}: {
  session: string;
  revision: number;
  openLocation: OpenLocation;
  selection?: RunPanelSelection;
}) {
  const [run, setRun] = useState<JavaRunState>();
  const [dismissed, setDismissed] = useState<string>();
  const [readingFailed, setReadingFailed] = useState(false);
  const [focusReply, setFocusReply] = useState<RunPanelReply>();
  const panel = useRunPanelFocus(selection, focusReply);
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function read() {
      try {
        const result = await call("javaRunState", session);
        if (!active) return;
        setRun(result);
        if (selection)
          setFocusReply({ selection, runId: result?.id, phase: result?.phase });
        setReadingFailed(false);
        if (!result || result.phase === "finished") return;
      } catch {
        if (!active) return;
        setReadingFailed(true);
        if (selection) setFocusReply({ selection, failed: true });
      }
      timer = window.setTimeout(read, REFRESH_MS);
    }
    void read();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [session, revision, selection]);

  if (!run || run.id === dismissed) return null;
  return (
    <JavaRunDetails
      key={run.id}
      {...{ session, run, readingFailed, openLocation, panel }}
      close={() => setDismissed(run.id)}
    />
  );
}

function JavaRunDetails({
  session,
  run,
  readingFailed,
  openLocation,
  panel,
  close,
}: {
  session: string;
  run: JavaRunState;
  readingFailed: boolean;
  openLocation: OpenLocation;
  panel: Ref<HTMLElement>;
  close: () => void;
}) {
  const [stopFailed, setStopFailed] = useState(false);
  const [movingPause, setMovingPause] = useState<string>();
  const [failedPause, setFailedPause] = useState<string>();
  const pause = run.pause;
  const canMove = !!pause && movingPause !== pause.id;
  async function move(action: JavaMove) {
    if (!pause || !canMove) return;
    setMovingPause(pause.id);
    setFailedPause(undefined);
    const moved = await call(
      "moveJavaRun",
      session,
      run.id,
      pause.id,
      action,
    ).catch(() => false);
    if (!moved) {
      setMovingPause((previous) =>
        previous === pause.id ? undefined : previous,
      );
      setFailedPause(pause.id);
    }
  }
  async function stop() {
    setStopFailed(false);
    if (pause) setMovingPause(pause.id);
    const stopped = await call("stopJavaRun", session, run.id).catch(
      () => false,
    );
    if (!stopped) {
      setStopFailed(true);
      setMovingPause((previous) =>
        previous === pause?.id ? undefined : previous,
      );
    }
  }
  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={tr("Java の実行", "Java run")}
      className="@container min-h-0 overflow-auto border-t border-grove-line bg-[#141b18] text-xs whitespace-normal"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-grove-line bg-[#1a231e] px-3 py-1.5">
        <strong>
          {run.gradle
            ? tr("Gradle テストのデバッグ", "Gradle test debug")
            : run.mode === "debug"
              ? tr("Java デバッグ", "Java debug")
              : "Java"}
        </strong>
        <code className="min-w-0 wrap-anywhere">
          {run.gradle?.test ?? run.path}
        </code>
        <output className="text-[#bdd1c4]">{phaseLabel(run)}</output>
        {run.phase === "finished" ? (
          <button
            type="button"
            className={`${editorAction} ml-auto`}
            onClick={close}
          >
            {tr("閉じる", "Close")}
          </button>
        ) : (
          <button
            type="button"
            className={`${editorAction} ml-auto`}
            disabled={run.phase === "stopping" && run.error !== "cleanup"}
            onClick={() => void stop()}
          >
            {run.error === "cleanup"
              ? tr("終了を再確認", "Check exit again")
              : tr("停止", "Stop")}
          </button>
        )}
      </div>
      {readingFailed && (
        <p role="alert" className="m-2 text-[#ffaaa2]">
          {tr("実行状態を再取得しています。", "Retrying the run status.")}
        </p>
      )}
      {stopFailed && run.phase !== "finished" && (
        <p role="alert" className="m-2 text-[#ffaaa2]">
          {tr(
            "停止要求の応答が届きませんでした。実行中ならもう一度停止してください。",
            "The stop response was lost. Stop again if the code is still running.",
          )}
        </p>
      )}
      {run.error && (
        <p role="alert" className="m-2 text-[#ffaaa2]">
          {javaRunMessage(run.error)}
        </p>
      )}
      {run.mode === "debug" && run.phase !== "finished" && (
        <div className="flex flex-wrap gap-1 px-3 py-1">
          {steps
            .filter(([action]) => !run.gradle || action === "continue")
            .map(([action, ja, en]) => (
              <button
                key={action}
                type="button"
                className={`${editorAction} aria-disabled:opacity-55`}
                aria-disabled={!canMove}
                onClick={() => void move(action)}
              >
                {tr(ja, en)}
              </button>
            ))}
        </div>
      )}
      {failedPause !== undefined && failedPause === pause?.id && (
        <p role="alert" className="m-2 text-[#ffaaa2]">
          {tr(
            "停止状態が更新されました。現在の実行状態を確認してください。",
            "The pause changed. Check the current run status.",
          )}
        </p>
      )}
      {pause && (
        <JavaPause
          key={pause.id}
          pause={pause}
          moving={!canMove}
          selection={{ session, execution: run.id, pause: pause.id }}
          openLocation={openLocation}
        />
      )}
      {!!run.breakpoints.length && (
        <section
          aria-label={tr("停止点", "Breakpoints")}
          className="flex flex-wrap gap-x-3 gap-y-1 px-3 py-1"
        >
          <strong>{tr("停止点", "Breakpoints")}</strong>
          {run.breakpoints.map(({ line, bound }) => (
            <span
              key={line}
              className={bound ? "text-[#b7d5be]" : "text-[#f2b59e]"}
            >
              {bound
                ? tr(`${line} 行`, `Line ${line}`)
                : run.phase === "finished"
                  ? tr(`${line} 行は未登録`, `Line ${line} unbound`)
                  : tr(`${line} 行は登録待ち`, `Line ${line} pending`)}
            </span>
          ))}
        </section>
      )}
      {run.clipped && (
        <p className="mx-3 text-grove-dim">
          {tr("出力の末尾を表示しています。", "Showing the end of the output.")}
        </p>
      )}
      <div className="grid gap-2 px-3 py-2 @[560px]:grid-cols-2">
        <JavaOutput
          label={tr("標準出力", "Standard output")}
          content={run.stdout}
        />
        <JavaOutput
          label={tr("標準エラー", "Standard error")}
          content={run.stderr}
        />
      </div>
    </section>
  );
}

function JavaOutput({ label, content }: { label: string; content: string }) {
  return (
    <section aria-label={label} className="min-w-0">
      <h3 className="m-0 mb-1 text-xs text-grove-dim">{label}</h3>
      {content ? (
        <pre className="m-0 max-h-24 overflow-auto rounded border border-grove-line bg-grove-dark px-2 py-1 font-mono whitespace-pre-wrap wrap-anywhere">
          {content}
        </pre>
      ) : (
        <div className="px-2 text-grove-dim">{tr("出力なし", "No output")}</div>
      )}
    </section>
  );
}

function JavaPause({
  pause,
  moving,
  selection,
  openLocation,
}: {
  pause: NonNullable<JavaRunState["pause"]>;
  moving: boolean;
  selection: JavaValueSelection;
  openLocation: OpenLocation;
}) {
  const [selected, select] = useState(() =>
    pause.exception
      ? Math.max(
          0,
          pause.frames.findIndex(({ location }) => !!location),
        )
      : 0,
  );
  const [error, setError] = useState("");
  const jump = useRef<AbortController | undefined>(undefined);
  const stackList = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => () => jump.current?.abort(), []);
  useLayoutEffect(() => {
    if (moving) jump.current?.abort();
  }, [moving]);
  useLayoutEffect(() => {
    const list = stackList.current;
    const row = list?.children.item(selected);
    if (list && row) {
      const overflow =
        row.getBoundingClientRect().bottom -
        list.getBoundingClientRect().bottom;
      if (overflow > 0) list.scrollTop += overflow;
    }
  }, [selected]);
  async function show(location: WorktreeLocation) {
    jump.current?.abort();
    const request = new AbortController();
    jump.current = request;
    setError("");
    const opened = await openLocation(location, request.signal).catch(
      () => false,
    );
    if (!opened && !request.signal.aborted)
      setError(
        tr(
          "停止時の保存版を開けませんでした。編集中のファイルと実行対象の版を確認してください。",
          "Could not open the source for this pause. Check the current draft and the saved source version.",
        ),
      );
  }
  const frame = pause.frames[selected];
  const location = frame?.location;
  return (
    <div className="px-3 py-1">
      {pause.exception && (
        <section
          aria-label={tr("例外停止", "Exception stop")}
          className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 border-l-2 border-[#c39068] bg-[#201f1b] px-2 py-1"
        >
          <strong className="text-[#f2c4a4]">
            {pause.exception.caught
              ? tr("捕捉ありの例外", "Caught exception")
              : tr("未捕捉の例外", "Uncaught exception")}
          </strong>
          <code className="min-w-0 wrap-anywhere">{pause.exception.type}</code>
          <span className="flex min-w-0 flex-wrap gap-x-1 wrap-anywhere text-grove-dim">
            {tr("スレッド", "Thread")}
            {pause.exception.thread.name && (
              <code>{pause.exception.thread.name}</code>
            )}
            <code>#{pause.exception.thread.id}</code>
          </span>
        </section>
      )}
      {location && (
        <button
          type="button"
          className={editorAction}
          disabled={moving}
          onClick={() => void show(location)}
        >
          {tr(`${location.line} 行へ移動`, `Go to line ${location.line}`)}
        </button>
      )}
      {error && (
        <p role="alert" className="my-1 text-[#ffaaa2]">
          {error}
        </p>
      )}
      <div className="grid gap-2 @[500px]:grid-cols-2">
        <section
          aria-label={tr("コールスタック", "Call stack")}
          className="min-w-0"
        >
          <h3 className="m-0 mb-1 text-xs text-grove-dim">
            {tr("コールスタック", "Call stack")}
          </h3>
          <ol
            ref={stackList}
            className="m-0 max-h-24 list-none overflow-auto p-0"
          >
            {pause.frames.map((item, index) => {
              const previous = pause.frames[index - 1];
              const omitted = previous ? item.index - previous.index - 1 : 0;
              return (
                <li key={item.index}>
                  {omitted > 0 && (
                    <p className="m-0 px-2 py-1 text-grove-dim">
                      {tr(
                        `${omitted} フレームを省略`,
                        `${omitted} ${omitted === 1 ? "frame" : "frames"} omitted`,
                      )}
                    </p>
                  )}
                  <button
                    type="button"
                    className={`${editorAction} h-auto w-full px-2 py-1 whitespace-normal wrap-anywhere ${selected === index ? "selected" : ""}`}
                    aria-pressed={selected === index}
                    onClick={() => {
                      jump.current?.abort();
                      setError("");
                      select(index);
                    }}
                  >
                    <code>
                      #{item.index + 1} {item.method}
                      {item.source &&
                        ` · ${item.source}${item.line > 0 ? `:${item.line}` : ""}`}
                    </code>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
        <JavaRunVariables
          key={frame?.index}
          variables={frame?.variables ?? []}
          selection={selection}
          moving={moving}
        />
      </div>
    </div>
  );
}
