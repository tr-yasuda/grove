import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type {
  TomcatWarApproval,
  TomcatWarFailure,
  TomcatWarStatus,
} from "../../../src/modules/tomcatWar/contract.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";

const STATUS_REFRESH_MS = 350;
const PATH_INPUT =
  "min-w-0 w-full rounded border border-grove-line bg-grove-dark px-2 py-1";

function failureText(kind: TomcatWarFailure) {
  switch (kind) {
    case "war":
      return tr(
        "作業ツリー内に保存した 256 MiB 以下の WAR を指定してください。",
        "Specify a WAR of up to 256 MiB saved in this worktree.",
      );
    case "tomcat":
      return tr(
        "Apache Tomcat 10.1 の Core 配布を展開したディレクトリーの絶対パスを指定してください。",
        "Specify the absolute path to the extracted Apache Tomcat 10.1 Core distribution.",
      );
    case "jdk":
      return tr(
        "コンパイラーと JDI を含む JDK 17 以降を Grove の PATH または JAVA_HOME で指定してください。",
        "Point Grove’s PATH or JAVA_HOME to JDK 17 or later with the compiler and JDI.",
      );
    case "changed":
      return tr(
        "WAR または実行環境が変わりました。起動内容を確認し直してください。",
        "The WAR or runtime changed. Review the launch again.",
      );
    case "busy":
      return tr(
        "このセッションで実行中の Tomcat を先に停止してください。",
        "Stop the Tomcat instance running in this session.",
      );
    case "staging":
      return tr(
        "Tomcat の一時ファイルを作成できませんでした。空き容量と一時ディレクトリーの権限を確認してください。",
        "Could not create Tomcat’s temporary files. Check disk space and permission to write to the temporary directory.",
      );
    case "startup":
      return tr(
        "Tomcat を起動できませんでした。ログを確認してください。",
        "Tomcat could not start. Check the log.",
      );
    case "deployment":
      return tr(
        "WAR のデプロイに失敗しました。ログを確認してください。",
        "WAR deployment failed. Check the log.",
      );
    case "timeout":
      return tr(
        "時間内に起動できなかったため停止しました。",
        "Tomcat was stopped after the launch timed out.",
      );
    case "exited":
      return tr(
        "Tomcat のプロセスが終了しました。",
        "The Tomcat process exited.",
      );
    case "cleanup":
      return tr(
        "Tomcat の終了または一時ファイルの削除を確認できませんでした。",
        "Could not verify that Tomcat stopped and its temporary files were removed.",
      );
  }
}

export function TomcatWarControl({ session }: { session: string }) {
  const [opened, setOpened] = useState(false);
  const title = tr("Tomcat で WAR を確認", "Check WAR in Tomcat");
  return (
    <>
      <button
        type="button"
        title={title}
        aria-label={title}
        aria-haspopup="dialog"
        onClick={() => setOpened(true)}
      >
        Tomcat
      </button>
      {opened && (
        <TomcatDialog
          title={title}
          session={session}
          close={() => setOpened(false)}
        />
      )}
    </>
  );
}

function TomcatDialog({
  session,
  title,
  close,
}: {
  session: string;
  title: string;
  close: () => void;
}) {
  const live = useDialogLifetime();
  const [war, setWar] = useState("");
  const [home, setHome] = useState("");
  const [approval, setApproval] = useState<TomcatWarApproval>();
  const token = useRef<string | undefined>(undefined);
  const [status, setStatus] = useState<TomcatWarStatus>();
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<TomcatWarFailure>();
  const [disconnected, setDisconnected] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const warInput = useRef<HTMLInputElement>(null);
  const active = status !== undefined && status.phase !== "stopped";
  const priorActive = useRef(active);

  useEffect(() => {
    let obsolete = false;
    let timer: number | undefined;
    async function update() {
      try {
        const result = await call("tomcatWarStatus", session);
        if (obsolete) return;
        setStatus(result);
        setLoaded(true);
        setDisconnected(false);
        if (result && result.phase !== "stopped" && result.error !== "cleanup")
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
  }, [session, status?.id]);

  useLayoutEffect(
    () => () => {
      if (token.current)
        void call("cancelTomcatWar", session, token.current).catch(() => {});
    },
    [session],
  );

  useLayoutEffect(() => {
    if (approval || active || priorActive.current) heading.current?.focus();
    priorActive.current = active;
  }, [approval, active]);

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!home.startsWith("/")) {
      setError("tomcat");
      return;
    }
    setError(undefined);
    setPending(true);
    try {
      const result = await call("prepareTomcatWar", session, war, home);
      if (!live.current) {
        if (result.kind === "ready")
          await call("cancelTomcatWar", session, result.token);
        return;
      }
      if (result.kind !== "ready") {
        setError(result.kind);
        return;
      }
      token.current = result.token;
      setApproval(result);
    } catch {
      setError("war");
    } finally {
      setPending(false);
    }
  }

  function back(approval: TomcatWarApproval) {
    token.current = undefined;
    void call("cancelTomcatWar", session, approval.token).catch(() => {});
    setApproval(undefined);
    window.requestAnimationFrame(() => warInput.current?.focus());
  }

  async function start(approval: TomcatWarApproval) {
    setPending(true);
    setError(undefined);
    token.current = undefined;
    setApproval(undefined);
    try {
      const result = await call("startTomcatWar", session, approval.token);
      if (result.kind === "started") {
        setStatus({
          id: result.id,
          phase: "starting",
          war: approval.war,
          log: "",
          clipped: false,
        });
      } else {
        setError(result.kind);
      }
    } catch {
      setError("startup");
    } finally {
      setPending(false);
    }
  }

  async function manage(
    id: string,
    operation: "probeTomcatWar" | "stopTomcatWar",
  ) {
    setPending(true);
    setError(undefined);
    try {
      await call(operation, session, id);
      const result = await call("tomcatWarStatus", session);
      setStatus(result);
    } catch {
      setDisconnected(true);
    } finally {
      setPending(false);
    }
  }

  const failure = error ?? (approval || pending ? undefined : status?.error);
  const deployment =
    status &&
    {
      starting: tr("Tomcat を起動中", "Starting Tomcat"),
      deployed: tr("デプロイ済み", "Deployed"),
      stopping: tr("Tomcat を停止中", "Stopping Tomcat"),
      stopped: tr("停止しました", "Stopped"),
    }[status.phase];
  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(570px,calc(100vw-1rem))]! max-h-[calc(100dvh-2rem)] gap-3 overflow-auto">
        <h3 ref={heading} tabIndex={-1}>
          {title}
        </h3>
        {disconnected && (
          <p role="alert">
            {tr(
              "Tomcat の状態を取得できませんでした。",
              "Could not read Tomcat’s status.",
            )}
          </p>
        )}
        {failure && <p role="alert">{failureText(failure)}</p>}
        {!approval && status && (
          <div className="grid gap-2">
            <output className="break-all">
              <span>{deployment}</span> · {status.war}
            </output>
            {status.url && (
              <label className="grid gap-1">
                {tr("接続先 URL", "Endpoint URL")}
                <input className={PATH_INPUT} readOnly value={status.url} />
              </label>
            )}
            {status.http && (
              <output>
                {status.http.kind === "response"
                  ? `HTTP ${status.http.status}`
                  : tr(
                      "この Tomcat からの HTTP 応答を確認できませんでした。",
                      "Could not verify an HTTP response from this Tomcat instance.",
                    )}
              </output>
            )}
            {active && (
              <div className="flex flex-wrap gap-2">
                {status.phase === "deployed" && (
                  <button
                    type="button"
                    disabled={pending || disconnected}
                    onClick={() => void manage(status.id, "probeTomcatWar")}
                  >
                    {tr("HTTP 応答を確認", "Check HTTP response")}
                  </button>
                )}
                <button
                  type="button"
                  disabled={
                    pending ||
                    (status.phase === "stopping" && status.error !== "cleanup")
                  }
                  onClick={() => void manage(status.id, "stopTomcatWar")}
                >
                  {status.error === "cleanup"
                    ? tr("終了を再確認", "Check exit again")
                    : tr("停止する", "Stop Tomcat")}
                </button>
              </div>
            )}
            {status.log && (
              <details>
                <summary>{tr("Tomcat のログ", "Tomcat log")}</summary>
                {status.clipped && (
                  <p>
                    {tr(
                      "ログの末尾を表示しています。",
                      "Showing the end of the log.",
                    )}
                  </p>
                )}
                <textarea
                  aria-label={tr("ログの内容", "Log output")}
                  className="mt-1 w-full resize-none overflow-auto rounded bg-grove-dark p-2 font-mono text-xs"
                  readOnly
                  rows={8}
                  value={status.log}
                />
              </details>
            )}
          </div>
        )}
        {approval ? (
          <>
            <dl className="m-0 grid min-w-0 gap-x-3 gap-y-2 text-xs sm:grid-cols-[max-content_minmax(0,1fr)] [&_dd]:m-0 [&_dd]:break-all">
              <dt>{tr("作業ツリー", "Worktree")}</dt>
              <dd>{approval.cwd}</dd>
              <dt>WAR</dt>
              <dd>
                {approval.war} · {approval.bytes.toLocaleString()} B
              </dd>
              <dt>SHA-256</dt>
              <dd className="font-mono">{approval.digest}</dd>
              <dt>Tomcat {approval.tomcatVersion}</dt>
              <dd>{approval.tomcatHome}</dd>
              <dt>Java {approval.javaVersion}</dt>
              <dd>{approval.java}</dd>
              <dt>{tr("接続先", "Binding")}</dt>
              <dd>
                127.0.0.1 · {tr("空きポートを自動選択", "automatic port")} · /
              </dd>
            </dl>
            <p>
              {tr(
                "一時ディレクトリーで WAR をユーザー権限で実行します。信頼できる WAR と Tomcat を選んでください。",
                "The WAR runs with your user permissions in a temporary directory. Use only a Tomcat installation and WAR you trust.",
              )}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="primary"
                onClick={() => void start(approval)}
              >
                {tr("起動する", "Start Tomcat")}
              </button>
              <button type="button" onClick={() => back(approval)}>
                {tr("入力へ戻る", "Back to inputs")}
              </button>
            </div>
          </>
        ) : (
          !active && (
            <form
              className="grid min-w-0 gap-2"
              onSubmit={(event) => void review(event)}
            >
              <label className="grid gap-1">
                {tr("作業ツリー内の WAR", "WAR in worktree")}
                <input
                  ref={warInput}
                  className={PATH_INPUT}
                  value={war}
                  onChange={(event) => setWar(event.target.value)}
                  required
                />
              </label>
              <label className="grid gap-1">
                {tr("Tomcat の配置先", "Tomcat installation")}
                <input
                  className={PATH_INPUT}
                  value={home}
                  maxLength={4096}
                  onChange={(event) => setHome(event.target.value)}
                  required
                />
              </label>
              <div>
                <button
                  type="submit"
                  className="primary"
                  disabled={!loaded || pending}
                >
                  {tr("起動内容を確認", "Review launch")}
                </button>
              </div>
            </form>
          )
        )}
        <div>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
      </section>
    </Modal>
  );
}
