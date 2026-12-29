import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  QuarkusDevApproval,
  QuarkusDevFailure,
  QuarkusDevStatus,
} from "../../../src/modules/quarkusDev/contract.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";

const STATUS_REFRESH_MS = 350;

function failureText(error: QuarkusDevFailure) {
  switch (error) {
    case "platform":
      return tr(
        "Quarkus 開発モードは Linux で利用できます。",
        "Quarkus dev mode is available on Linux.",
      );
    case "pom":
      return tr(
        "作業ツリーのルートに、Quarkus Maven プラグインを宣言した単一モジュールの pom.xml が必要です。",
        "The worktree root needs a single-module pom.xml declaring the Quarkus Maven plugin.",
      );
    case "parentPom":
      return tr(
        "親 POM をリポジトリーから解決するには、pom.xml の parent に <relativePath/> を指定してください。",
        "To resolve the parent POM from a repository, specify <relativePath/> in the pom.xml parent element.",
      );
    case "maven":
      return tr(
        "実行できる mvnw を作業ツリーに置くか、Grove の PATH に Maven を追加してください。",
        "Add an executable mvnw to the worktree or add Maven to Grove’s PATH.",
      );
    case "inputs":
      return tr(
        ".mvn の設定を読み取れませんでした。作業ツリー内の通常ファイルか確認してください。",
        "Could not read the .mvn settings. Check that they are regular files in the worktree.",
      );
    case "jdk":
      return tr(
        "JDK 17 以降を Grove の PATH または JAVA_HOME に指定してください。",
        "Point Grove’s PATH or JAVA_HOME to JDK 17 or later.",
      );
    case "changed":
      return tr(
        "作業ツリーまたは起動ファイルが変わりました。起動内容を確認し直してください。",
        "The worktree or launch files changed. Review the launch again.",
      );
    case "busy":
      return tr(
        "このセッションの開発プロセスを先に停止してください。",
        "Stop the dev process in this session first.",
      );
    case "launch":
      return tr(
        "Maven を起動できませんでした。実行環境とログを確認してください。",
        "Could not launch Maven. Check the runtime and log.",
      );
    case "exited":
      return tr(
        "開発プロセスの監視が途中で終了しました。ログを確認してください。",
        "The dev process monitor exited unexpectedly. Check the log.",
      );
    case "cleanup":
      return tr(
        "開発プロセスの終了を確認できませんでした。",
        "Could not confirm that the dev process stopped.",
      );
  }
}

export function QuarkusDevControl({ session }: { session: string }) {
  const [open, setOpen] = useState(false);
  const title = tr("Quarkus 開発モード", "Quarkus dev mode");
  return (
    <>
      <button
        type="button"
        title={title}
        aria-label={title}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        Quarkus
      </button>
      {open && (
        <QuarkusDevDialog
          session={session}
          title={title}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

function QuarkusDevDialog({
  session,
  title,
  close,
}: {
  session: string;
  title: string;
  close: () => void;
}) {
  const live = useDialogLifetime();
  const [status, setStatus] = useState<QuarkusDevStatus>();
  const [loaded, setLoaded] = useState(false);
  const [approval, setApproval] = useState<QuarkusDevApproval>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<QuarkusDevFailure>();
  const [disconnected, setDisconnected] = useState(false);
  const [checkingStart, setCheckingStart] = useState(false);
  const [cancelUnconfirmed, setCancelUnconfirmed] = useState(false);
  const token = useRef<string>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const logView = useRef<HTMLTextAreaElement>(null);
  const followLog = useRef(true);

  useEffect(() => {
    let obsolete = false;
    let timer: number | undefined;
    async function update() {
      try {
        const result = await call("quarkusDevStatus", session);
        if (obsolete) return;
        setStatus(result);
        setLoaded(true);
        setDisconnected(false);
        if (checkingStart) {
          setCheckingStart(false);
          if (result?.id === status?.id) setError("launch");
        }
        if (result && result.phase !== "stopped")
          timer = window.setTimeout(update, STATUS_REFRESH_MS);
      } catch {
        if (obsolete) return;
        setDisconnected(true);
        timer = window.setTimeout(update, STATUS_REFRESH_MS);
      }
    }
    void update();
    return () => {
      obsolete = true;
      window.clearTimeout(timer);
    };
  }, [session, status?.id, checkingStart]);

  useLayoutEffect(
    () => () => {
      if (token.current)
        void call("cancelQuarkusDev", session, token.current).catch(() => {});
    },
    [session],
  );

  const active = status !== undefined && status.phase !== "stopped";
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [approval, active]);

  useLayoutEffect(() => {
    if (logView.current && followLog.current)
      logView.current.scrollTop = logView.current.scrollHeight;
  }, [status?.log]);

  async function review() {
    setPending(true);
    setError(undefined);
    try {
      const result = await call("prepareQuarkusDev", session);
      if (!live.current) {
        if (result.kind === "ready")
          await call("cancelQuarkusDev", session, result.token);
        return;
      }
      if (result.kind === "ready") {
        token.current = result.token;
        setApproval(result);
      } else setError(result.kind);
    } catch {
      setError("launch");
    } finally {
      setPending(false);
    }
  }

  async function cancelReview(
    confirmed: QuarkusDevApproval,
    closeAfter = false,
  ) {
    if (pending) return;
    setPending(true);
    try {
      await call("cancelQuarkusDev", session, confirmed.token);
      token.current = undefined;
      setCancelUnconfirmed(false);
      setApproval(undefined);
      if (closeAfter) close();
    } catch {
      setCancelUnconfirmed(true);
    } finally {
      setPending(false);
    }
  }

  function closeDialog() {
    if (approval) void cancelReview(approval, true);
    else close();
  }

  async function start(confirmed: QuarkusDevApproval) {
    setPending(true);
    setError(undefined);
    token.current = undefined;
    setApproval(undefined);
    followLog.current = true;
    try {
      const result = await call("startQuarkusDev", session, confirmed.token);
      if (result.kind === "started") {
        setStatus({
          id: result.id,
          phase: "starting",
          log: "",
          clipped: false,
        });
      } else {
        setError(result.kind);
      }
    } catch {
      setCheckingStart(true);
    } finally {
      setPending(false);
    }
  }

  async function stop(runId: string) {
    setPending(true);
    setError(undefined);
    try {
      await call("stopQuarkusDev", session, runId);
    } catch {
      setDisconnected(true);
    } finally {
      setPending(false);
    }
  }

  const failure = error ?? (approval || pending ? undefined : status?.error);
  return (
    <Modal title={title} close={closeDialog}>
      <section className="dialog grid w-[min(620px,calc(100vw-1rem))]! max-h-[calc(100dvh-2rem)] min-w-0 gap-3 overflow-auto">
        <h3 ref={heading} tabIndex={-1} data-dialog-initial-focus>
          {title}
        </h3>
        {disconnected && (
          <p role="alert">
            {tr(
              "開発プロセスの状態を取得できませんでした。",
              "Could not read the dev process status.",
            )}
          </p>
        )}
        {failure && <p role="alert">{failureText(failure)}</p>}
        {cancelUnconfirmed && (
          <p role="alert">
            {tr(
              "取消を確認できませんでした。取消をもう一度実行してください。",
              "Could not confirm the cancellation. Retry it.",
            )}
          </p>
        )}
        {checkingStart && (
          <output>
            {tr("起動結果を確認中", "Checking the launch result")}
          </output>
        )}
        {approval ? (
          <>
            <dl className="m-0 grid min-w-0 gap-x-3 gap-y-2 text-xs sm:grid-cols-[max-content_minmax(0,1fr)] [&_dd]:m-0 [&_dd]:break-all">
              <dt>{tr("作業ツリー", "Worktree")}</dt>
              <dd>{approval.cwd}</dd>
              <dt>Java {approval.javaVersion}</dt>
              <dd>{approval.java}</dd>
              <dt>{tr("コマンド", "Command")}</dt>
              <dd>
                <pre className="m-0 whitespace-pre-wrap rounded bg-grove-dark p-2">
                  {[approval.executable, ...approval.args].join("\n")}
                </pre>
              </dd>
              <dt>{tr("確認ファイル", "Reviewed files")}</dt>
              <dd>{approval.inputs.join(" · ")}</dd>
            </dl>
            <p>
              {tr(
                "信頼できるプロジェクトを起動してください。Maven とプロジェクトのコードはユーザー権限で動作し、依存のダウンロードなどの通信を行う場合があります。起動中の保存も反映されるため、設定変更の前に停止してください。",
                "Start a project you trust. Maven and project code run with your user permissions and can access the network, including to download dependencies. Stop dev mode before changing settings. Maven may read changes saved during startup.",
              )}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="primary"
                disabled={pending || cancelUnconfirmed}
                onClick={() => void start(approval)}
              >
                {tr("起動する", "Start dev mode")}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => void cancelReview(approval)}
              >
                {cancelUnconfirmed
                  ? tr("取消を再試行", "Retry cancellation")
                  : tr("確認を取り消す", "Cancel review")}
              </button>
            </div>
          </>
        ) : (
          <>
            {status && (
              <>
                <output>
                  {
                    {
                      starting: tr("Maven を起動中", "Starting Maven"),
                      running: tr(
                        "Maven コマンドを実行中",
                        "Maven command running",
                      ),
                      stopping: tr(
                        "開発プロセスを停止中",
                        "Stopping the dev process",
                      ),
                      stopped: tr("停止しました", "Stopped"),
                    }[status.phase]
                  }
                  {status.exit && (
                    <span>
                      {" · "}
                      {tr("Maven の終了結果", "Maven exit result")}{" "}
                      {status.exit.code ?? status.exit.signal}
                    </span>
                  )}
                </output>
                {status.clipped && (
                  <p>
                    {tr(
                      "ログの末尾を表示しています。",
                      "Showing the end of the log.",
                    )}
                  </p>
                )}
                <label className="grid min-w-0 gap-1">
                  {tr("Maven のログ", "Maven log")}
                  <textarea
                    ref={logView}
                    className="w-full resize-none rounded bg-grove-dark p-2 font-mono text-xs"
                    readOnly
                    rows={12}
                    value={status.log}
                    onScroll={({ currentTarget }) => {
                      const { scrollHeight, scrollTop, clientHeight } =
                        currentTarget;
                      followLog.current =
                        scrollHeight - scrollTop - clientHeight <= 1;
                    }}
                  />
                </label>
              </>
            )}
            <div>
              {active ? (
                <button
                  type="button"
                  disabled={
                    pending ||
                    (status.phase === "stopping" && status.error !== "cleanup")
                  }
                  onClick={() => void stop(status.id)}
                >
                  {status.error === "cleanup"
                    ? tr("終了を再確認", "Check exit again")
                    : tr("停止する", "Stop dev mode")}
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  disabled={!loaded || pending || disconnected || checkingStart}
                  onClick={() => void review()}
                >
                  {tr("起動内容を確認", "Review launch")}
                </button>
              )}
            </div>
          </>
        )}
        <div>
          <button type="button" onClick={closeDialog}>
            {tr("閉じる", "Close")}
          </button>
        </div>
      </section>
    </Modal>
  );
}
