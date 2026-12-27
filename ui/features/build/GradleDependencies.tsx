import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { GradleDependencyQuery } from "../../../src/modules/build/gradleDependencies.ts";
import { call } from "../../shared/bridge.ts";
import { ChevronDown, ChevronRight, Run } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { taskDefinitionChangedMessage } from "./taskMessages.ts";

type Preview = NonNullable<
  Awaited<ReturnType<typeof call<"previewGradleDependencies">>>
>;

function ignoreCompositionEnter(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === "Enter" && isCompositionKey(event.nativeEvent))
    event.preventDefault();
}

export function GradleDependencies({
  id,
  modulePath,
  busy,
  done,
}: {
  id: string;
  modulePath?: string;
  busy: boolean;
  done: () => void;
}) {
  const active = useDialogLifetime();
  const panel = useId();
  const [open, setOpen] = useState(false);
  const [configuration, setConfiguration] = useState("");
  const [dependency, setDependency] = useState("");
  const [confirmation, setConfirmation] = useState<Preview>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  const confirmationId = confirmation?.confirmation;
  const confirmationPanel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (confirmationId)
      confirmationPanel.current?.scrollIntoView?.({ block: "nearest" });
  }, [confirmationId]);
  useEffect(() => {
    if (!confirmationId) return;
    return () => {
      void call("cancelGradleConfirmation", id, confirmationId).catch(() => {});
    };
  }, [id, confirmationId]);

  function clearConfirmation() {
    setConfirmation(undefined);
    setError("");
  }

  async function preview() {
    const query: GradleDependencyQuery = {
      modulePath,
      configuration: configuration.trim() || undefined,
      dependency: dependency.trim() || undefined,
    };
    clearConfirmation();
    if (query.dependency && !query.configuration) {
      setError(
        tr(
          "依存関係を指定した場合は Configuration も入力してください。",
          "Enter a configuration to investigate a dependency.",
        ),
      );
      return;
    }
    setPending(true);
    try {
      const result = await call("previewGradleDependencies", id, query);
      if (!active.current) {
        if (result)
          void call("cancelGradleConfirmation", id, result.confirmation).catch(
            () => {},
          );
        return;
      }
      if (result) setConfirmation(result);
      else setError(taskDefinitionChangedMessage());
    } catch {
      if (active.current)
        setError(
          tr(
            "実行内容を確認できませんでした。入力と作業ツリーを確認してください。",
            "Could not preview the command. Check the inputs and worktree.",
          ),
        );
    } finally {
      if (active.current) setPending(false);
    }
  }

  async function run() {
    if (!confirmation || pending || busy) return;
    setPending(true);
    try {
      await call("runGradleDependencies", id, confirmation.confirmation);
      if (active.current) done();
    } catch {
      if (!active.current) return;
      setConfirmation(undefined);
      setError(
        tr(
          "開始を確認できませんでした。履歴で実行状況を確認してください。",
          "Could not confirm that Gradle started. Check the activity.",
        ),
      );
    } finally {
      if (active.current) setPending(false);
    }
  }

  return (
    <section className="mb-3 border-b border-grove-line pb-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        disabled={pending}
        onClick={() => {
          if (open) clearConfirmation();
          setOpen(!open);
        }}
      >
        {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        {tr("Gradle の依存関係", "Gradle dependencies")}
      </button>
      <div id={panel}>
        {open && (
          <>
            <form
              className="mt-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!pending && !busy) void preview();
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
                    setConfiguration(event.target.value);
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
                    setDependency(event.target.value);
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
                  {tr("作業ツリー", "Worktree")} ·{" "}
                  <code>{confirmation.cwd}</code>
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
                  onClick={() => void run()}
                >
                  <Run />
                  {tr("Gradle を実行する", "Run Gradle")}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
