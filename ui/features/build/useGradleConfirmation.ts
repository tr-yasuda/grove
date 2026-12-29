import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { gradleLaunchUnavailableMessage } from "./taskMessages.ts";

type Preview = NonNullable<
  Awaited<ReturnType<typeof call<"previewGradleDependencies">>>
>;

export function useGradleConfirmation(id: string, done: () => void) {
  const active = useDialogLifetime();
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

  async function review(request: () => Promise<Preview | undefined>) {
    clearConfirmation();
    setPending(true);
    try {
      const result = await request();
      if (!active.current) {
        if (result)
          void call("cancelGradleConfirmation", id, result.confirmation).catch(
            () => {},
          );
        return;
      }
      if (result) setConfirmation(result);
      else setError(gradleLaunchUnavailableMessage());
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

  async function run(operation: "runGradleDependencies" | "runGradleTask") {
    if (!confirmation || pending) return;
    setPending(true);
    try {
      await call(operation, id, confirmation.confirmation);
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

  return {
    clearConfirmation,
    confirmation,
    confirmationPanel,
    error,
    pending,
    review,
    run,
    setError,
  };
}
