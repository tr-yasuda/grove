import { type KeyboardEvent } from "react";
import type { GradleDependencyQuery } from "../../../src/modules/build/gradleDependencies.ts";
import { call } from "../../shared/bridge.ts";
import { Run } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { useGradleConfirmation } from "./useGradleConfirmation.ts";

function ignoreCompositionEnter(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === "Enter" && isCompositionKey(event.nativeEvent))
    event.preventDefault();
}

type DependencyDraft = { configuration: string; dependency: string };

export function GradleDependencies({
  id,
  modulePath,
  busy,
  done,
  draft,
  setDraft,
}: {
  id: string;
  modulePath?: string;
  busy: boolean;
  done: () => void;
  draft: DependencyDraft;
  setDraft: (draft: DependencyDraft) => void;
}) {
  const { configuration, dependency } = draft;
  const {
    clearConfirmation,
    confirmation,
    confirmationPanel,
    error,
    pending,
    review,
    run,
    setError,
  } = useGradleConfirmation(id, done);

  function preview() {
    const query: GradleDependencyQuery = {
      modulePath,
      configuration: configuration.trim() || undefined,
      dependency: dependency.trim() || undefined,
    };
    if (query.dependency && !query.configuration) {
      clearConfirmation();
      setError(
        tr(
          "依存関係を指定した場合は Configuration も入力してください。",
          "Enter a configuration to investigate a dependency.",
        ),
      );
      return;
    }
    void review(() => call("previewGradleDependencies", id, query));
  }

  return (
    <>
      <form
        className="mt-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending && !busy) preview();
        }}
      >
        <label className="block">
          Configuration
          <input
            value={configuration}
            placeholder="runtimeClasspath"
            spellCheck={false}
            readOnly={pending}
            onKeyDown={ignoreCompositionEnter}
            onChange={(event) => {
              setDraft({ ...draft, configuration: event.target.value });
              clearConfirmation();
            }}
          />
        </label>
        <label className="block">
          {tr("依存関係", "Dependency")}
          <input
            value={dependency}
            placeholder="group:name"
            spellCheck={false}
            readOnly={pending}
            onKeyDown={ignoreCompositionEnter}
            onChange={(event) => {
              setDraft({ ...draft, dependency: event.target.value });
              clearConfirmation();
            }}
          />
        </label>
        <p>
          {tr(
            "依存関係を空欄にするとツリーを表示します。両方を空欄にすると Gradle がすべての Configuration を一覧にします。",
            "Leave Dependency blank to see the tree. Leave both fields blank to list all configurations.",
          )}
        </p>
        <button type="submit" disabled={pending || busy}>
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
          <p>
            {tr(
              "Gradle Wrapper とビルド定義はローカルユーザーの権限で動きます。信頼できるプロジェクトで実行してください。Gradle は依存関係をオフラインで解決します。Wrapper の初回起動やビルドの処理は通信することがあります。",
              "The Gradle Wrapper and build files run with your user permissions. Only run a trusted project. Dependency resolution is offline. The Wrapper and build scripts may still access the network.",
            )}
          </p>
          <button
            type="button"
            className="primary"
            disabled={pending || busy}
            onClick={() => void run("runGradleDependencies")}
          >
            <Run />
            {tr("Gradle を実行する", "Run Gradle")}
          </button>
        </div>
      )}
    </>
  );
}
