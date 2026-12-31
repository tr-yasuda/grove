import { useEffect, useState } from "react";
import { Modal } from "../../shared/Modal.tsx";
import { call } from "../../shared/bridge.ts";
import { Run } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import {
  gradleTaskExecutionMessage,
  gradleTaskStopScopeMessage,
  mavenDependencyExecutionMessage,
  mavenDependencyScopeMessage,
  mavenPomPath,
  taskDefinitionChangedMessage,
  taskSnapshotScopeMessage,
} from "./taskMessages.ts";

type Preview = NonNullable<
  Awaited<ReturnType<typeof call<"previewTaskRerun">>>
>;

export function RerunTask({
  session,
  sequence,
  blocked,
  onStarted,
}: {
  session: string;
  sequence: number;
  blocked: boolean;
  onStarted: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="mt-2">
      <button type="button" disabled={blocked} onClick={() => setOpen(true)}>
        <Run /> {tr("再実行を確認", "Review rerun")}
      </button>
      {open && (
        <RerunConfirmation
          session={session}
          sequence={sequence}
          blocked={blocked}
          close={() => setOpen(false)}
          onStarted={onStarted}
        />
      )}
    </div>
  );
}

function RerunConfirmation({
  session,
  sequence,
  blocked,
  close,
  onStarted,
}: {
  session: string;
  sequence: number;
  blocked: boolean;
  close: () => void;
  onStarted: () => void;
}) {
  const active = useDialogLifetime();
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const title = tr("現在の作業ツリーで再実行", "Rerun in the current worktree");

  useEffect(() => {
    let current = true;
    let gradleConfirmation: string | undefined;
    void call("previewTaskRerun", session, sequence)
      .then((result) => {
        gradleConfirmation = result?.confirmation;
        if (!current) {
          if (gradleConfirmation)
            void call(
              "cancelGradleConfirmation",
              session,
              gradleConfirmation,
            ).catch(() => {});
          return;
        }
        if (result) setPreview(result);
        else setError(taskDefinitionChangedMessage());
      })
      .catch(() => {
        if (current)
          setError(
            tr(
              "タスクを確認できませんでした。セッションの状態と作業ツリーを確認してください。",
              "Could not check the task. Check the session status and worktree.",
            ),
          );
      });
    return () => {
      current = false;
      if (gradleConfirmation)
        void call(
          "cancelGradleConfirmation",
          session,
          gradleConfirmation,
        ).catch(() => {});
    };
  }, [session, sequence]);

  async function start() {
    if (!preview || starting || blocked) return;
    setStarting(true);
    try {
      const confirmation = [
        session,
        sequence,
        preview.job.key,
        preview.tree,
      ] as const;
      if (preview.confirmation)
        await call(
          "rerunTask",
          ...confirmation,
          preview.job.moduleVersion,
          preview.confirmation,
        );
      else if (preview.job.moduleVersion)
        await call("rerunTask", ...confirmation, preview.job.moduleVersion);
      else await call("rerunTask", ...confirmation);
      if (!active.current) return;
      close();
      onStarted();
    } catch {
      if (!active.current) return;
      setPreview(undefined);
      setError(
        tr(
          "開始を確認できませんでした。履歴で実行状況を確認してから、もう一度操作してください。",
          "Could not confirm the rerun started. Check the activity before trying again.",
        ),
      );
      setStarting(false);
    }
  }

  return (
    <Modal title={title} close={close}>
      <section className="dialog max-w-[calc(100vw-1.5rem)]">
        <h3>{title}</h3>
        {error && (
          <p role="alert" className="wrap-anywhere">
            {error}
          </p>
        )}
        {!error && !preview && (
          <output className="block">
            {tr("タスクを確認中…", "Checking task…")}
          </output>
        )}
        {preview && (
          <>
            <dl className="wrap-anywhere">
              <dt>{tr("作業ツリー", "Worktree")}</dt>
              <dd>
                <code>{preview.cwd}</code>
              </dd>
              {preview.job.modulePath && (
                <>
                  <dt>{tr("作業先", "Working directory")}</dt>
                  <dd>
                    <code>{preview.job.modulePath}</code>
                  </dd>
                </>
              )}
              {preview.job.mavenDependencies && (
                <>
                  <dt>{tr("対象 POM", "Selected POM")}</dt>
                  <dd>
                    <code>{mavenPomPath(preview.job.modulePath)}</code>
                  </dd>
                </>
              )}
              <dt>{tr("コマンド", "Command")}</dt>
              <dd>
                <pre className="whitespace-pre-wrap wrap-anywhere">
                  {preview.job.command}
                  {preview.job.script ? "\n" + preview.job.script : ""}
                </pre>
              </dd>
            </dl>
            {preview.karma && (
              <p>
                {tr(
                  "この再実行でも Karma の JUnit 結果を取り込みます。テスト名や失敗の詳細は一時保存します。",
                  "This rerun also collects Karma JUnit results. Test names and failure details are held temporarily.",
                )}
              </p>
            )}
            {preview.job.mavenDependencies && (
              <p>{mavenDependencyScopeMessage()}</p>
            )}
            <p>
              {preview.gradleTask
                ? gradleTaskExecutionMessage()
                : preview.job.mavenDependencies
                  ? mavenDependencyExecutionMessage()
                  : tr(
                      "ローカルユーザーの権限で実行します。フックやビルド定義も確認してください。",
                      "Runs with your local user permissions. Check the build files and hooks too.",
                    )}
            </p>
            <p>{taskSnapshotScopeMessage()}</p>
            {preview.gradleTask && <p>{gradleTaskStopScopeMessage()}</p>}
          </>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!preview || starting || blocked}
            onClick={start}
          >
            <Run /> {tr("再実行する", "Rerun task")}
          </button>
        </div>
      </section>
    </Modal>
  );
}
