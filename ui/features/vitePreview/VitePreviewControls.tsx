import { useEffect, useRef, useState } from "react";
import type {
  VitePreviewApproval,
  VitePreviewExceptionRequest,
  VitePreviewFailure,
  VitePreviewStatus,
} from "../../../src/modules/vitePreview/contract.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";

function failureText(failure: VitePreviewFailure) {
  switch (failure) {
    case "unsupported":
      return tr(
        "Vite プレビューは Linux で利用できます。",
        "Vite preview is available on Linux.",
      );
    case "unavailable":
      return tr(
        "セッションの node_modules に Vite をインストールし、Node.js を PATH に追加してください。",
        "Install Vite in this session’s node_modules and put Node.js on PATH.",
      );
    case "viteVersion":
      return tr(
        "このプレビューでは Vite 8.1 以上の 8 系が必要です。",
        "This preview requires Vite 8.1 or later in the 8.x series.",
      );
    case "changed":
      return tr(
        "起動対象が変わりました。起動を確認し直してください。",
        "The launch target changed. Review it again.",
      );
    case "busy":
      return tr(
        "このセッションには実行中のプレビューがあります。",
        "This session already has an active preview.",
      );
    case "startup":
      return tr(
        "Vite を起動できませんでした。Node.js、依存関係、Vite 設定を確認してください。",
        "Vite could not start. Check Node.js, the dependencies and the Vite configuration.",
      );
    case "cleanup":
      return tr(
        "Vite の終了を確認できませんでした。終了を再確認してください。",
        "Vite could not be confirmed stopped. Check again.",
      );
    case "renderer":
      return tr(
        "プレビューの表示プロセスが終了しました。",
        "The preview renderer exited.",
      );
    case "exited":
      return tr(
        "Vite プレビューの実行が途中で終了しました。",
        "The Vite preview process exited.",
      );
    case "socketTimeout":
      return tr(
        "Vite への接続を引き渡せませんでした。停止後に起動を確認し直してください。",
        "Vite did not receive the connection. Review the launch after it stops.",
      );
  }
}

const STATUS_REFRESH_MS = 350;

export function VitePreviewControls({
  session,
  expanded = true,
  onRunningSession,
  openException,
}: {
  session: string;
  expanded?: boolean;
  onRunningSession?: (session: string | undefined) => void;
  openException: (request: VitePreviewExceptionRequest) => void;
}) {
  const [status, setStatus] = useState<VitePreviewStatus>();
  const [disconnected, setDisconnected] = useState(false);
  const active =
    status?.phase === "starting" ||
    status?.phase === "ready" ||
    status?.phase === "stopping";
  const phase = status?.phase;
  useEffect(() => {
    let canceled = false;
    let timer: number | undefined;
    async function update() {
      try {
        const state = await call("vitePreviewStatus", session);
        if (canceled) return;
        setStatus(state);
        setDisconnected(false);
        if (state && state.phase !== "finished")
          timer = window.setTimeout(update, STATUS_REFRESH_MS);
      } catch {
        if (canceled) return;
        setDisconnected(true);
        timer = window.setTimeout(update, STATUS_REFRESH_MS);
      }
    }
    void update();
    return () => {
      canceled = true;
      window.clearTimeout(timer);
    };
  }, [session, status?.id, phase]);

  useEffect(() => {
    onRunningSession?.(active ? session : undefined);
  }, [active, session, onRunningSession]);

  return expanded ? (
    <PreviewPanel
      session={session}
      status={status}
      active={active}
      disconnected={disconnected}
      started={setStatus}
      openException={openException}
    />
  ) : null;
}

function PreviewPanel({
  session,
  status,
  active,
  disconnected,
  started,
  openException,
}: {
  session: string;
  status?: VitePreviewStatus;
  active: boolean;
  disconnected: boolean;
  started: (status: VitePreviewStatus) => void;
  openException: (request: VitePreviewExceptionRequest) => void;
}) {
  const [approval, setApproval] = useState<VitePreviewApproval>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<VitePreviewFailure>();
  const current = useRef(false);
  const pendingApproval = useRef<string | undefined>(undefined);
  const title = tr("Vite プレビュー", "Vite preview");

  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
      if (pendingApproval.current)
        void call(
          "cancelVitePreviewApproval",
          session,
          pendingApproval.current,
        ).catch(() => undefined);
    };
  }, [session]);

  async function review() {
    setChecking(true);
    setError(undefined);
    try {
      const result = await call("prepareVitePreview", session);
      if (!current.current) {
        if (result.kind === "ready")
          await call("cancelVitePreviewApproval", session, result.token);
        return;
      }
      if (result.kind === "ready") {
        pendingApproval.current = result.token;
        setApproval(result);
      } else setError(result.kind);
    } catch {
      if (current.current) setError("startup");
    } finally {
      if (current.current) setChecking(false);
    }
  }

  function cancel() {
    if (!approval) return;
    const { token } = approval;
    pendingApproval.current = undefined;
    setApproval(undefined);
    void call("cancelVitePreviewApproval", session, token).catch(() =>
      setError("startup"),
    );
  }

  async function start() {
    if (!approval) return;
    const { token } = approval;
    pendingApproval.current = undefined;
    setApproval(undefined);
    setChecking(true);
    try {
      const result = await call("startVitePreview", session, token);
      if ("kind" in result) setError(result.kind);
      else started(result);
    } catch {
      if (current.current) setError("startup");
    } finally {
      if (current.current) setChecking(false);
    }
  }

  const failure = error ?? status?.failure;
  const approvalTitle = tr("Vite の起動を確認", "Review Vite launch");
  const sourceMessage =
    status?.phase === "ready" && status.exceptionSource === "changed"
      ? tr(
          "ソースを確認できません。再読み込み後に例外を再現してください。",
          "Could not verify the source. Reload and reproduce the exception.",
        )
      : status?.phase === "ready" && status.exceptionSource === "unavailable"
        ? tr(
            "この例外のソースの位置を特定できません。",
            "No source location is available for this exception.",
          )
        : undefined;
  return (
    <section
      aria-label={title}
      className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-y border-white/10 px-2 py-1"
    >
      <span className="text-[12px]">{title}</span>
      {active && status ? (
        <>
          {status.phase === "ready" && (
            <button
              type="button"
              className="soft"
              onClick={() => {
                void call("reloadVitePreview", session, status.id).catch(() =>
                  setError("startup"),
                );
              }}
            >
              {tr("再読み込み", "Reload")}
            </button>
          )}
          <button
            type="button"
            className="soft"
            disabled={
              status.phase === "stopping" && status.failure !== "cleanup"
            }
            onClick={() => {
              void call("stopVitePreview", session, status.id).catch(() =>
                setError("startup"),
              );
            }}
          >
            {status.failure === "cleanup"
              ? tr("終了を再確認", "Check exit again")
              : tr("停止", "Stop")}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="soft aria-disabled:opacity-50"
          aria-disabled={checking}
          onClick={() => {
            if (!checking) void review();
          }}
        >
          {tr("起動を確認", "Review launch")}
        </button>
      )}
      {status && (
        <output className="min-w-0 text-[12px]">
          {status.phase === "starting" && tr("起動中…", "Starting…")}
          {status.phase === "stopping" && tr("停止中…", "Stopping…")}
          {status.phase === "finished" &&
            !status.failure &&
            tr("停止しました。 ", "Stopped. ")}
          {status.phase === "ready" &&
            status.page === "loading" &&
            tr("読込中…", "Loading…")}
          {status.phase === "ready" &&
            status.page === "failed" &&
            tr("ページを読み込めませんでした。", "Page loading failed.")}
          {(status.phase === "ready" || status.phase === "finished") && (
            <>
              {tr(
                `JavaScript 例外 ${status.exceptions} 件 · HTTP エラー ${status.httpErrors} 件`,
                `JavaScript exceptions ${status.exceptions} · HTTP errors ${status.httpErrors}`,
              )}
              {status.lastHttpStatus !== undefined &&
                ` (${status.lastHttpStatus})`}
            </>
          )}
          {sourceMessage && <span className="block">{sourceMessage}</span>}
        </output>
      )}
      {status?.phase === "ready" && status.exceptionSource === "available" && (
        <button
          type="button"
          className="soft"
          onClick={() =>
            openException({
              session,
              previewRun: status.id,
              exception: status.exceptions,
            })
          }
        >
          {tr("例外のソースを開く", "Open exception source")}
        </button>
      )}
      {disconnected ? (
        <small role="alert">
          {tr("実行状態を再確認しています。", "Rechecking preview status.")}
        </small>
      ) : (
        failure && <small role="alert">{failureText(failure)}</small>
      )}
      {approval && (
        <Modal title={approvalTitle} close={cancel}>
          <div className="dialog grid max-h-[85dvh] w-[min(36rem,calc(100vw-1.5rem))] gap-3 overflow-auto whitespace-normal">
            <h2>{approvalTitle}</h2>
            <p>
              {tr(
                "この作業ツリーの Vite、設定、プラグインをユーザー権限で実行します。信頼できる作業ツリーで起動してください。",
                "Run this worktree’s Vite, configuration and plugins with your user permissions. Launch only for worktrees you trust.",
              )}
            </p>
            <dl className="grid gap-1">
              <dt>{tr("作業先", "Worktree")}</dt>
              <dd className="wrap-anywhere font-mono text-xs">
                {approval.cwd}
              </dd>
              <dt>Node.js</dt>
              <dd className="wrap-anywhere font-mono text-xs">
                {approval.node}
              </dd>
              <dt>Vite</dt>
              <dd className="wrap-anywhere font-mono text-xs">
                {approval.vite}
              </dd>
            </dl>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="soft" onClick={cancel}>
                {tr("キャンセル", "Cancel")}
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => void start()}
              >
                {tr("起動する", "Launch")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
