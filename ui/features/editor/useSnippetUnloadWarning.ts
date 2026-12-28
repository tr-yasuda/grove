import { useLayoutEffect } from "react";

export function useSnippetUnloadWarning(pending: boolean) {
  useLayoutEffect(() => {
    if (!pending) return;
    function preventLoss(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [pending]);
}
