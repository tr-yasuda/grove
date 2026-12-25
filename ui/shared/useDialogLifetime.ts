import { useLayoutEffect, useRef } from "react";

// Dismissing a dialog cannot undo a request already accepted by the main
// process. Keep its eventual reply from navigating or closing a newer dialog.
export function useDialogLifetime() {
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  return active;
}
