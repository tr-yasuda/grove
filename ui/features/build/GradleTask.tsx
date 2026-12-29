import { useId } from "react";
import { call } from "../../shared/bridge.ts";
import { Run } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import {
  gradleTaskExecutionMessage,
  gradleTaskStopScopeMessage,
  taskSnapshotScopeMessage,
} from "./taskMessages.ts";
import { useGradleConfirmation } from "./useGradleConfirmation.ts";

export function GradleTask({
  id,
  modulePath,
  busy,
  done,
  taskPath,
  setTaskPath,
}: {
  id: string;
  modulePath?: string;
  busy: boolean;
  done: () => void;
  taskPath: string;
  setTaskPath: (taskPath: string) => void;
}) {
  const help = useId();
  const {
    clearConfirmation,
    confirmation,
    confirmationPanel,
    error,
    pending,
    review,
    run,
  } = useGradleConfirmation(id, done);

  return (
    <>
      <form
        className="mt-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending && !busy && taskPath)
            void review(() =>
              call("previewGradleTask", id, { modulePath, taskPath }),
            );
        }}
      >
        <label className="block">
          {tr("完全修飾タスクパス", "Full task path")}
          <input
            value={taskPath}
            placeholder=":app:verifyRules"
            aria-describedby={help}
            required
            spellCheck={false}
            readOnly={pending}
            onKeyDown={(event) => {
              if (event.key === "Enter" && isCompositionKey(event.nativeEvent))
                event.preventDefault();
            }}
            onChange={(event) => {
              setTaskPath(event.target.value);
              clearConfirmation();
            }}
          />
        </label>
        <p id={help}>
          {tr(
            "選んだ Gradle ビルドのルートとサブプロジェクトのタスクを指定できます。ルートなら :check、サブプロジェクトなら :app:verifyRules の形式で入力します。",
            "Choose a task in the selected Gradle build. Use :check for its root project or :app:verifyRules for one of its subprojects.",
          )}
        </p>
        <button type="submit" disabled={pending || busy || !taskPath}>
          {tr("実行内容を確認", "Review command")}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {confirmation && (
        <div
          ref={confirmationPanel}
          className="mt-3 border-t border-grove-line pt-2"
        >
          <p className="wrap-anywhere">
            {tr("作業ツリー", "Worktree")} · <code>{confirmation.cwd}</code>
          </p>
          {confirmation.job.modulePath && (
            <p className="wrap-anywhere">
              {tr("作業先", "Working directory")} ·{" "}
              <code>{confirmation.job.modulePath}</code>
            </p>
          )}
          <pre className="whitespace-pre-wrap wrap-anywhere">
            {confirmation.job.command}
          </pre>
          <p>{gradleTaskExecutionMessage()}</p>
          <p>{taskSnapshotScopeMessage()}</p>
          <p>{gradleTaskStopScopeMessage()}</p>
          <button
            type="button"
            className="primary"
            disabled={pending || busy}
            onClick={() => void run("runGradleTask")}
          >
            <Run />
            {tr("Gradle タスクを実行", "Run Gradle task")}
          </button>
        </div>
      )}
    </>
  );
}
