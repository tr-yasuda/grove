import { useLayoutEffect, useRef, useState } from "react";
import type {
  ComposeFailure,
  ComposeLogs,
  ComposeStatus,
} from "../../../src/modules/compose/api.ts";
import type { ComposeContainer } from "../../../src/modules/compose/docker.ts";
import { call } from "../../shared/bridge.ts";
import { RefreshCw } from "../../shared/icons.ts";
import { ja, tr } from "../../shared/ja.ts";

function failureMessage(kind: ComposeFailure["kind"]) {
  switch (kind) {
    case "worktree":
      return tr(
        "作業ツリーを確認できませんでした。対象のセッションを開き直してください。",
        "Could not verify the worktree. Open the session again.",
      );
    case "remote":
      return tr(
        "Unix ソケットを使うローカル Docker コンテキストで、状態を取得し直してください。",
        "Switch to a local Docker context using a Unix socket, then refresh status.",
      );
    case "dockerMissing":
      return tr(
        "Docker CLI が見つかりません。Docker が PATH にある環境で Grove を開いてください。",
        "Docker CLI was not found. Launch Grove with Docker on PATH.",
      );
    case "changed":
      return tr(
        "Docker の接続先またはコンテナが変わりました。状態を取得し直してください。",
        "The Docker endpoint or container changed. Refresh status to continue.",
      );
    case "cancelled":
      return tr("取得を中断しました。", "The request was cancelled.");
    case "timeout":
      return tr(
        "Docker の応答が8秒以内に完了しませんでした。接続先を確認して再試行してください。",
        "Docker did not respond within 8 seconds. Check the connection and try again.",
      );
    case "busy":
      return tr(
        "Docker から取得中です。完了後に再試行してください。",
        "Another Docker request is running. Try again when it finishes.",
      );
    case "failed":
      return tr(
        "Docker から取得できませんでした。接続先と接続権限を確認して再試行してください。",
        "Could not read from Docker. Check the endpoint and access permissions, then try again.",
      );
  }
}

function stateLabel(state: string) {
  switch (state) {
    case "running":
      return tr("実行中", "Running");
    case "created":
      return tr("作成済み", "Created");
    case "paused":
      return tr("一時停止", "Paused");
    case "restarting":
      return tr("再起動中", "Restarting");
    case "exited":
      return tr("終了", "Exited");
    case "dead":
      return tr("異常終了", "Dead");
    case "removing":
      return tr("削除中", "Removing");
    default:
      return state;
  }
}

function groupServices(containers: ComposeContainer[]) {
  const projects = new Map<string, Map<string, ComposeContainer[]>>();
  for (const container of containers) {
    const services =
      projects.get(container.project) ?? new Map<string, ComposeContainer[]>();
    const group = services.get(container.service) ?? [];
    group.push(container);
    services.set(container.service, group);
    projects.set(container.project, services);
  }
  return projects;
}

export function ComposeServices({
  session,
  worktree,
  close,
}: {
  session: string;
  worktree: string;
  close: () => void;
}) {
  const request = useRef<string>(undefined);
  const logPanel = useRef<HTMLElement>(null);
  const logText = useRef<HTMLPreElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const [status, setStatus] = useState<ComposeStatus>();
  const [log, setLog] = useState<{
    container: ComposeContainer;
    result?: ComposeLogs;
  }>();
  const [pending, setPending] = useState<"status" | "logs">();
  const result = log?.result;

  useLayoutEffect(
    () => () => {
      const active = request.current;
      request.current = undefined;
      if (active) void call("composeCancel", session, active).catch(() => {});
    },
    [session],
  );
  useLayoutEffect(() => {
    if (result) {
      logPanel.current?.focus();
      if (logText.current)
        logText.current.scrollTop = logText.current.scrollHeight;
    } else if (status?.kind === "cancelled") refreshButton.current?.focus();
  }, [result, status]);

  function startRequest(operation: NonNullable<typeof pending>) {
    if (request.current) return undefined;
    const id = crypto.randomUUID();
    request.current = id;
    setPending(operation);
    return id;
  }
  function completeRequest(id: string) {
    if (request.current !== id) return false;
    request.current = undefined;
    setPending(undefined);
    return true;
  }
  async function refresh() {
    const id = startRequest("status");
    if (!id) return;
    setStatus(undefined);
    setLog(undefined);
    const reply = await call("composeStatus", session, id).catch(() => ({
      kind: "failed" as const,
    }));
    if (completeRequest(id)) setStatus(reply);
  }
  async function showLogs(container: ComposeContainer) {
    if (status?.kind !== "status") return;
    const id = startRequest("logs");
    if (!id) return;
    setLog({ container });
    const { id: containerId, project, service, name } = container;
    const reply = await call("composeLogs", session, id, {
      context: status.context,
      container: { id: containerId, project, service, name },
    }).catch(() => ({ kind: "failed" as const }));
    if (completeRequest(id)) setLog({ container, result: reply });
  }
  function cancel() {
    if (request.current)
      void call("composeCancel", session, request.current).catch(() => {});
  }

  const title = ja("Docker Compose services");
  return (
    <section
      className="dialog flex w-[min(54rem,calc(100vw-1.5rem))] flex-col overflow-hidden p-4 sm:p-5"
      aria-labelledby="compose-services-title"
    >
      <header className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-2">
        <h2 id="compose-services-title" className="m-0 text-base font-semibold">
          {title}
        </h2>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            className="primary"
            ref={refreshButton}
            aria-disabled={!!pending}
            onClick={() => void refresh()}
          >
            <RefreshCw aria-hidden="true" />
            {tr("状態を取得", "Refresh status")}
          </button>
          {pending && (
            <button type="button" onClick={cancel}>
              {tr("中断", "Cancel")}
            </button>
          )}
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
      </header>
      <div className="min-h-0 overflow-auto">
        <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-[12px]">
          <dt className="text-[#b1c2b7]">{tr("作業ツリー", "Worktree")}</dt>
          <dd className="m-0 wrap-anywhere font-mono">{worktree}</dd>
          {status?.kind === "status" && (
            <>
              <dt className="text-[#b1c2b7]">
                {tr("Docker コンテキスト", "Docker context")}
              </dt>
              <dd className="m-0 wrap-anywhere font-mono">
                {status.context.name}{" "}
                <span className="text-[#b1c2b7]">{status.context.host}</span>
              </dd>
            </>
          )}
        </dl>
        {pending === "status" && (
          <output className="mt-3 block">
            {tr("状態を取得中…", "Reading status…")}
          </output>
        )}
        {status && status.kind !== "status" && (
          <p
            role={status.kind === "cancelled" ? "status" : "alert"}
            className="text-[#ffaaa2]!"
          >
            {failureMessage(status.kind)}
          </p>
        )}
        {status?.kind === "status" && !status.containers.length && (
          <output className="mt-3 block">
            {tr(
              "この作業ツリーを使う Compose コンテナが見つかりません。",
              "No Compose containers use this worktree.",
            )}
          </output>
        )}
        {status?.kind === "status" &&
          Array.from(
            groupServices(status.containers),
            ([project, services]) => (
              <section
                className="mt-4 border-0 border-t border-solid border-grove-line pt-3"
                key={project}
                aria-label={tr(`プロジェクト ${project}`, `Project ${project}`)}
              >
                <h3 className="mb-2! break-all text-[14px] font-semibold">
                  {project}
                </h3>
                {Array.from(services, ([service, containers]) => (
                  <section
                    className="mt-2 rounded border border-solid border-grove-line bg-[#141a17] px-2"
                    key={service}
                    aria-label={tr(`サービス ${service}`, `Service ${service}`)}
                  >
                    <h4 className="m-0 break-all py-2 text-[12px] text-[#d2e4d8]">
                      {service}
                    </h4>
                    <ul className="m-0 list-none p-0">
                      {containers.map((container) => (
                        <li
                          className="flex flex-wrap items-center gap-x-3 gap-y-1 border-0 border-t border-solid border-grove-line py-1.5"
                          key={container.id}
                        >
                          <span className="min-w-0 grow basis-32 wrap-anywhere font-mono text-[12px]">
                            {container.name}
                          </span>
                          <span
                            className={
                              container.state === "running"
                                ? "text-[#a4d8b4]"
                                : "text-[#c6d0ca]"
                            }
                          >
                            {stateLabel(container.state)}
                          </span>
                          <button
                            type="button"
                            aria-label={tr(
                              `${container.name} のログを表示`,
                              `Show logs for ${container.name}`,
                            )}
                            aria-disabled={!!pending}
                            onClick={() => void showLogs(container)}
                          >
                            {tr("ログを表示", "Show logs")}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </section>
            ),
          )}
        {log && (
          <section
            ref={logPanel}
            tabIndex={-1}
            aria-labelledby="compose-logs-title"
            className="mt-4 border-0 border-t border-solid border-grove-line pt-3 focus-visible:outline focus-visible:outline-[#84ba96]"
          >
            <h3
              id="compose-logs-title"
              className="mb-2! wrap-anywhere text-[14px] font-semibold"
            >
              {tr(
                `${log.container.name} の末尾ログ`,
                `Recent logs for ${log.container.name}`,
              )}
            </h3>
            {!result ? (
              <output>{tr("ログを取得中…", "Reading logs…")}</output>
            ) : result.kind !== "logs" ? (
              <p
                role={result.kind === "cancelled" ? "status" : "alert"}
                className="text-[#ffaaa2]!"
              >
                {result.kind === "failed"
                  ? tr(
                      "ログを取得できませんでした。Docker の接続とコンテナのログ設定を確かめてください。",
                      "Could not read the logs. Check the Docker connection and the container’s logging settings.",
                    )
                  : failureMessage(result.kind)}
              </p>
            ) : (
              <>
                {result.truncated && (
                  <p>
                    {tr(
                      "表示上限を超えたため、ログの先頭を省略しました。",
                      "Earlier output was omitted because the display limit was reached.",
                    )}
                  </p>
                )}
                {result.text ? (
                  <pre
                    ref={logText}
                    className="m-0 max-h-64 overflow-auto rounded bg-[#101512] p-2 wrap-anywhere whitespace-pre-wrap text-[12px] text-[#d0dfd6]"
                  >
                    {result.text}
                  </pre>
                ) : (
                  <output>
                    {tr(
                      "出力されたログはありません。",
                      "The container has no logged output.",
                    )}
                  </output>
                )}
              </>
            )}
          </section>
        )}
      </div>
    </section>
  );
}
