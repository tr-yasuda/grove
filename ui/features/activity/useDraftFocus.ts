import { useLayoutEffect, useRef } from "react";

// The IPC reply and the refreshed note list can arrive in either order.
export function useDraftFocus(
  session: string,
  revision: string,
  until: number | undefined,
  filter: string,
) {
  const draftLinks = useRef(new Map<string, HTMLButtonElement>());
  const pending = useRef<{ id?: string; cancel: () => void } | undefined>(
    undefined,
  );
  useLayoutEffect(
    () => () => pending.current?.cancel(),
    [session, revision, until, filter],
  );

  function restore() {
    const request = pending.current;
    if (!request?.id) return;
    const link = draftLinks.current.get(request.id);
    if (!link) return;
    request.cancel();
    if (document.activeElement === document.body) link.focus();
  }
  useLayoutEffect(restore);

  function followMove(response: Promise<string>) {
    pending.current?.cancel();
    const cancel = () => {
      document.removeEventListener("focusin", cancel, true);
      if (pending.current?.cancel === cancel) pending.current = undefined;
    };
    pending.current = { cancel };
    document.addEventListener("focusin", cancel, true);
    void response.then((id) => {
      if (pending.current?.cancel !== cancel) return;
      pending.current.id = id;
      restore();
    }, cancel);
  }
  return { draftLinks, followMove };
}
