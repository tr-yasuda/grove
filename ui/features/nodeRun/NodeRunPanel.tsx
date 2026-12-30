import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  NodeDebugMove,
  NodeRunState,
  ScriptRunner,
} from "../../../src/modules/nodeRun/contract.ts";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "../editor/editorStyles.ts";
import { nodeRunMessage } from "./messages.ts";
import { NodeRunVariables } from "./NodeRunVariables.tsx";
import { NodeCpuProfilePanel } from "./NodeCpuProfilePanel.tsx";
import {
  type RunPanelReply,
  type RunPanelSelection,
  useRunPanelFocus,
} from "../runningPrograms/runPanelFocus.ts";

const runSectionNames: Record<ScriptRunner, readonly [string, string]> = {
  node: ["Node.js の実行", "Node.js run"],
  shell: ["シェルスクリプトの実行", "Shell script run"],
  groovy: ["Groovy スクリプトの実行", "Groovy script run"],
};

const REFRESH_MS = 200;

function phaseLabel(state: NodeRunState) {
  switch (state.phase) {
    case "idle":
    case "starting":
      return tr("起動中", "Starting");
    case "paused":
      if (state.pause?.reason === "exception")
        return tr("例外で停止", "Paused on an exception");
      if (state.pause?.reason === "promiseRejection")
        return tr("Promise の拒否で停止", "Paused on a Promise rejection");
      return tr("一時停止中", "Paused");
    case "moving":
    case "running":
      return tr("実行中", "Running");
    case "stopping":
      if (state.mode === "cpu" && !state.stopped && !state.stopFailed)
        return state.cpuProfileDiscardRequested
          ? tr("計測結果を破棄中", "Discarding profile")
          : tr("計測結果を読み込み中", "Reading profile");
      return tr("停止処理中", "Stopping");
    case "finished":
      if (state.stopped) return tr("停止しました", "Stopped");
      if (state.error) return tr("実行できませんでした", "Run failed");
      if (state.exitCode !== null && state.exitCode !== undefined)
        return tr(
          `終了コード ${state.exitCode}`,
          `Exit code ${state.exitCode}`,
        );
      return tr(
        `終了 ${state.exitSignal ?? ""}`,
        `Exited ${state.exitSignal ?? ""}`,
      );
  }
}

const moveActions: ReadonlyArray<readonly [NodeDebugMove, string, string]> = [
  ["resume", "再開", "Resume"],
  ["stepOver", "ステップオーバー", "Step over"],
  ["stepInto", "ステップイン", "Step into"],
  ["stepOut", "ステップアウト", "Step out"],
];

type OpenLocation = (
  location: WorktreeLocation,
  signal: AbortSignal,
) => Promise<boolean>;

export function NodeRunPanel({
  session,
  launch,
  openLocation,
  selection,
}: {
  session: string;
  launch?: { started?: NodeRunState };
  openLocation: OpenLocation;
  selection?: RunPanelSelection;
}) {
  const [received, setReceived] = useState<{
    launch: typeof launch;
    run?: NodeRunState;
  }>();
  const state = received?.launch === launch ? received?.run : launch?.started;
  const [dismissed, setDismissed] = useState<string>();
  const [error, setError] = useState<{
    runId: string;
    pauseId?: string;
    text: string;
  }>();
  const [moving, setMoving] = useState<string>();
  const [readingFailed, setReadingFailed] = useState(false);
  const [focusReply, setFocusReply] = useState<RunPanelReply>();
  const panel = useRunPanelFocus(selection, focusReply);
  const latest = useRef<NodeRunState | undefined>(undefined);
  useLayoutEffect(() => {
    latest.current = state;
    return () => {
      latest.current = undefined;
    };
  }, [state]);
  useEffect(() => {
    let active = true;
    let poll: number | undefined;
    async function refresh() {
      try {
        const run = await call("nodeRunState", session);
        if (!active) return;
        setReceived({ launch, run });
        if (selection)
          setFocusReply({ selection, runId: run?.id, phase: run?.phase });
        setReadingFailed(false);
        if (!run || run.phase === "finished") return;
      } catch {
        if (!active) return;
        setReadingFailed(true);
        if (selection) setFocusReply({ selection, failed: true });
      }
      poll = window.setTimeout(refresh, REFRESH_MS);
    }
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(poll);
    };
  }, [session, launch, selection]);

  if (!state || dismissed === state.id) return null;
  const run = state;
  const collectingCpuProfile =
    run.phase === "stopping" &&
    run.mode === "cpu" &&
    !run.stopped &&
    !run.stopFailed;

  async function stop() {
    setError(undefined);
    try {
      await call("stopNodeRun", session, run.id);
    } catch {
      if (latest.current?.id !== run.id) return;
      setError({
        runId: run.id,
        text: tr(
          "停止要求を送れませんでした。",
          "Could not send the stop request.",
        ),
      });
    }
  }

  async function move(action: NodeDebugMove) {
    const pauseId = run.pause?.id;
    if (!pauseId || moving === pauseId) return;
    setError(undefined);
    setMoving(pauseId);
    const moved = await call(
      "moveNodeRun",
      session,
      run.id,
      pauseId,
      action,
    ).catch(() => false);
    if (
      !moved &&
      latest.current?.id === run.id &&
      latest.current.pause?.id === pauseId
    ) {
      setError({
        runId: run.id,
        pauseId,
        text: tr(
          "現在の停止位置に操作を送れませんでした。",
          "Could not send the command to the current pause.",
        ),
      });
      setMoving((previous) => (previous === pauseId ? undefined : previous));
    }
  }

  const runner =
    run.interpreter === "groovy"
      ? "groovy"
      : run.interpreter
        ? "shell"
        : "node";
  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={tr(...runSectionNames[runner])}
      className="@container min-h-0 overflow-auto border-t border-grove-line bg-[#141b18] text-xs"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-grove-line bg-[#1a231e] px-3 py-1.5">
        <strong>
          {run.mode === "debug"
            ? tr("Node.js デバッグ", "Node.js debug")
            : run.mode === "cpu"
              ? tr("Node.js CPU 計測", "Node.js CPU profiling")
              : runner === "groovy"
                ? "Groovy"
                : (run.interpreter ?? "Node.js")}
        </strong>
        <code className="min-w-0 wrap-anywhere">{run.path}</code>
        <output className="text-[#b7cbbd]">{phaseLabel(run)}</output>
        <div className="ml-auto flex items-center gap-1">
          {run.phase === "finished" ? (
            <button
              type="button"
              className={editorAction}
              aria-label={tr("実行結果を閉じる", "Close run result")}
              onClick={() => setDismissed(run.id)}
            >
              {tr("閉じる", "Close")}
            </button>
          ) : (
            <button
              type="button"
              className={editorAction}
              disabled={
                run.phase === "stopping" &&
                !run.stopFailed &&
                (!collectingCpuProfile || run.cpuProfileDiscardRequested)
              }
              onClick={() => void stop()}
            >
              {run.stopFailed === "confirmation"
                ? tr("終了を再確認", "Recheck exit")
                : run.stopFailed === "signal"
                  ? tr("停止を再試行", "Retry stop")
                  : collectingCpuProfile
                    ? tr("計測結果を破棄", "Discard profile")
                    : tr("停止", "Stop")}
            </button>
          )}
        </div>
      </div>
      {readingFailed && (
        <p role="alert" className="m-2 text-[#ffaaa2]">
          {tr(
            "実行状態を確認できませんでした。再取得しています。",
            "Could not read the run state. Retrying.",
          )}
        </p>
      )}
      {error?.runId === run.id &&
        (!error.pauseId || error.pauseId === run.pause?.id) && (
          <p role="alert" className="m-2 text-[#ffaaa2]">
            {error.text}
          </p>
        )}
      {run.stopFailed && (
        <p role="alert" className="m-2 text-[#ffaaa2]">
          {run.stopFailed === "confirmation"
            ? tr(
                "起動したプロセスは終了しました。子プロセスの終了を確認できませんでした。",
                "The launched process exited. Grove could not confirm that the child processes stopped.",
              )
            : tr(
                "プロセスグループの終了を確認できませんでした。",
                "Grove could not confirm that the process group stopped.",
              )}
        </p>
      )}
      {run.error && (
        <p role="alert" className="m-2 text-[#ffaaa2]">
          {nodeRunMessage(run.error, runner)}
        </p>
      )}
      {run.mode === "debug" && run.phase !== "finished" && (
        <div className="flex flex-wrap items-center gap-1 px-3 py-1">
          {moveActions.map(([action, ja, en]) => (
            <button
              key={action}
              className={editorAction + " aria-disabled:opacity-55"}
              aria-disabled={!run.pause || moving === run.pause.id}
              type="button"
              onClick={() => void move(action)}
            >
              {tr(ja, en)}
            </button>
          ))}
        </div>
      )}
      {run.pause && moving !== run.pause.id && (
        <PausedRun
          key={`${session}:${run.id}:${run.pause.id}`}
          {...{ session, run, pause: run.pause, openLocation }}
        />
      )}
      {!!run.breakpoints?.length && (
        <section
          aria-label={tr("停止点", "Breakpoints")}
          className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5"
        >
          <strong>{tr("停止点", "Breakpoints")}</strong>
          {run.breakpoints.map(({ line, bound }) => (
            <span
              key={line}
              className={bound ? "text-[#b7d5be]" : "text-[#f2b59e]"}
            >
              {bound
                ? tr(`${line} 行`, `Line ${line}`)
                : tr(
                    `${line} 行には停止できません`,
                    `Line ${line} cannot be bound`,
                  )}
            </span>
          ))}
        </section>
      )}
      {run.cpuProfile && (
        <NodeCpuProfilePanel
          key={run.id}
          profile={run.cpuProfile}
          openLocation={openLocation}
        />
      )}
      {run.clipped && (
        <p className="m-2 text-grove-dim">
          {tr("出力の末尾を表示しています。", "Showing the end of the output.")}
        </p>
      )}
      <RunOutput label={tr("標準出力", "Standard output")} text={run.stdout} />
      <RunOutput label={tr("標準エラー", "Standard error")} text={run.stderr} />
    </section>
  );
}

function RunOutput({ label, text }: { label: string; text: string }) {
  if (!text) return null;
  return (
    <section
      aria-label={label}
      className="border-t border-grove-line px-3 py-1.5"
    >
      <strong>{label}</strong>
      <pre className="m-0 max-h-36 overflow-auto wrap-anywhere whitespace-pre-wrap text-[#c4d4c9] [font-variant-ligatures:none]">
        {text}
      </pre>
    </section>
  );
}

function PausedRun({
  session,
  run,
  pause,
  openLocation,
}: {
  session: string;
  run: NodeRunState;
  pause: NonNullable<NodeRunState["pause"]>;
  openLocation: OpenLocation;
}) {
  const [frame, selectFrame] = useState(() => {
    if (!pause.reason) return 0;
    const verifiedFrame = pause.frames.findIndex(
      ({ location }) => location !== undefined,
    );
    return verifiedFrame === -1 ? 0 : verifiedFrame;
  });
  const [error, setError] = useState("");
  const location = pause.frames[frame]?.location;
  const navigation = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => navigation.current?.abort(), []);

  async function open(location: WorktreeLocation) {
    setError("");
    navigation.current?.abort();
    const request = new AbortController();
    navigation.current = request;
    const opened = await openLocation(location, request.signal).catch(
      () => false,
    );
    if (!opened && !request.signal.aborted)
      setError(
        tr(
          "実行時の位置を開けませんでした。エディターの版を確認してください。",
          "Could not open the running location. Check the saved file version.",
        ),
      );
  }

  return (
    <div className="grid gap-1 border-b border-grove-line px-3 py-1.5">
      {error && (
        <p role="alert" className="m-0 text-[#ffaaa2]">
          {error}
        </p>
      )}
      <div className="grid gap-2 @[500px]:grid-cols-2">
        <section
          aria-label={tr("コールスタック", "Call stack")}
          className="min-w-0"
        >
          <strong>{tr("コールスタック", "Call stack")}</strong>
          <fieldset
            className="mx-0 my-1 max-h-24 min-w-0 overflow-auto border-0 p-0"
            aria-label={tr("フレームの選択", "Select frame")}
          >
            {pause.frames.map((item, index) => (
              <button
                key={index}
                className="block w-full wrap-anywhere px-1 text-left whitespace-normal aria-pressed:bg-[#2a3c31] enabled:hover:text-white"
                type="button"
                aria-pressed={index === frame}
                onClick={() => {
                  if (index === frame) return;
                  navigation.current?.abort();
                  setError("");
                  selectFrame(index);
                }}
              >
                <span>
                  {item.functionName || tr("トップレベル", "Top level")}
                </span>
                {item.label && (
                  <code className="ml-2 text-grove-dim">
                    {item.label}:{item.line}
                  </code>
                )}
              </button>
            ))}
          </fieldset>
          {location && (
            <button
              className={editorAction}
              type="button"
              onClick={() => void open(location)}
            >
              {tr("選択位置を開く", "Open selected location")}
            </button>
          )}
        </section>
        <NodeRunVariables
          key={frame}
          selection={{ session, run: run.id, pause: pause.id, frame }}
          valuesUnavailable={pause.frames[frame]?.valuesUnavailable}
        />
      </div>
    </div>
  );
}
