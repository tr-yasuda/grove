import { useEffect, useState } from "react";
import type { SpringProjects } from "../../../src/modules/springInitializr/requests.ts";
import type { springInitializrOptions } from "../../../src/modules/springInitializr/client.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import {
  SpringProjectForm,
  springProjectProblem,
} from "./SpringProjectForm.tsx";

type Options = Awaited<ReturnType<typeof springInitializrOptions>>;
type PreviousProject = Awaited<ReturnType<SpringProjects["view"]>>;
const STATUS_REFRESH_MS = 300;

type Props = {
  close: () => void;
  onCreating: (creating: boolean) => void;
  selectRepository: (path: string) => void;
};

export function SpringInitializrPanel(props: Props) {
  const active = useDialogLifetime();
  const [options, setOptions] = useState<Options>();
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [previous, setPrevious] = useState<PreviousProject>();
  const [statusFailed, setStatusFailed] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let canceled = false;
    async function refreshStatus() {
      try {
        const next = await call("springProjectStatus");
        if (canceled) return;
        setPrevious(next);
        if (next.status?.kind === "running")
          timer = setTimeout(() => void refreshStatus(), STATUS_REFRESH_MS);
      } catch {
        if (!canceled) setStatusFailed(true);
      }
    }
    void refreshStatus();
    return () => {
      canceled = true;
      clearTimeout(timer);
    };
  }, []);

  async function dismissPrevious() {
    try {
      await call("dismissSpringProjectResult");
      setPrevious({
        supported: true,
        engineAvailable: true,
        status: undefined,
      });
    } catch {
      setStatusFailed(true);
    }
  }

  const outcome = previous?.status;

  async function loadOptions() {
    setLoading(true);
    setLoadFailed(false);
    try {
      const received = await call("springInitializrOptions");
      if (active.current) setOptions(received);
    } catch {
      if (active.current) setLoadFailed(true);
    } finally {
      if (active.current) setLoading(false);
    }
  }

  return (
    <section className="dialog grid w-[min(600px,calc(100vw-1rem))]! gap-3">
      <h3 className="mb-0!">Spring Initializr</h3>
      {options ? (
        <SpringProjectForm {...props} options={options} />
      ) : statusFailed ? (
        <p role="alert">
          {tr(
            "作成状態を確認できませんでした。",
            "Couldn't check project creation status.",
          )}
        </p>
      ) : !previous ? (
        <output>
          {tr("作成状態を確認中…", "Checking project creation status…")}
        </output>
      ) : !previous.supported ? (
        <p>{springProjectProblem({ kind: "unsupported" })}</p>
      ) : !previous.engineAvailable ? (
        <p>
          {tr(
            "Linux で利用できる Python 3 と renameat2 が必要です。",
            "Project creation needs Python 3 and Linux renameat2.",
          )}
        </p>
      ) : outcome?.kind === "running" ? (
        <output>
          {tr("Spring プロジェクトを作成中…", "Creating the Spring project…")}
        </output>
      ) : outcome ? (
        <>
          <output>
            {outcome.kind === "created"
              ? tr(
                  "プロジェクトと初期コミットを作成しました。",
                  "Project created with its initial commit.",
                )
              : springProjectProblem(outcome)}
          </output>
          {"path" in outcome && (
            <code className="wrap-anywhere">{outcome.path}</code>
          )}
          <div className="bar">
            <button type="button" onClick={() => void dismissPrevious()}>
              {tr("別のプロジェクトを作成", "Create another project")}
            </button>
            {outcome.kind === "created" && (
              <button
                type="button"
                className="primary push"
                onClick={() => props.selectRepository(outcome.path)}
              >
                {tr("新規セッションに使う", "Use in a new session")}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <p>
            {tr(
              "start.spring.io から Spring Boot と Java の版、依存関係の一覧を取得します。",
              "Load available Spring Boot versions, Java versions, and dependencies from start.spring.io.",
            )}
          </p>
          {loadFailed && (
            <p role="alert">
              {tr(
                "作成オプションを取得できませんでした。接続を確認して再試行してください。",
                "Couldn't load project options. Check your connection and try again.",
              )}
            </p>
          )}
          <div className="bar">
            <button type="button" onClick={props.close}>
              {tr("閉じる", "Close")}
            </button>
            <button
              type="button"
              className="primary push"
              onClick={loadOptions}
              disabled={loading}
            >
              {loading
                ? tr("読み込み中…", "Loading…")
                : tr("作成オプションを読み込む", "Load project options")}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
