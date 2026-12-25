import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { call } from "../../shared/bridge.ts";

type PreviewSource = {
  id: string;
  current?: string;
  previous?: string;
  editing: boolean;
  base: string;
  rev: string;
  canReload: () => boolean;
  reportError: (message: string) => void;
};

export function usePreview({
  id,
  current,
  previous,
  editing,
  base,
  rev,
  canReload,
  reportError,
}: PreviewSource) {
  const [preview, setPreview] = useState<{
    key: string;
    before?: string;
    after: string;
  }>();
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  const [attempt, setAttempt] = useState(0);
  const isImage = editing && /\.(png|jpe?g|gif|webp|ico)$/i.test(current || "");
  const compiled = editing && /\.class$/i.test(current || "");
  const [generation, setGeneration] = useState(0);
  const reloadRequest = useRef(0);
  const keyAt = (fileGeneration: number) =>
    JSON.stringify([
      id,
      current,
      previous,
      editing ? fileGeneration : [base, rev],
    ]);
  const key = keyAt(generation);
  function cancelReload() {
    reloadRequest.current++;
  }
  // Switching files invalidates all pending reads before the next effect.
  useLayoutEffect(
    () => () => {
      reloadRequest.current++;
    },
    [key],
  );
  if (failure && failure.key !== key) setFailure(undefined);
  const warning = failure?.key === key ? failure.message : "";
  function setWarning(message: string) {
    setFailure({ key, message });
  }
  function retryPreview() {
    if (!warning) return;
    // An image may load from disk but fail to decode. Drop only the
    // affected image; an editable model must never be discarded on retry.
    if (isImage)
      setPreview((loaded) => (loaded?.key === key ? undefined : loaded));
    setFailure(undefined);
    setAttempt((previousAttempt) => previousAttempt + 1);
  }
  function readContent(current: string) {
    return isImage
      ? call("image", id, current).then((after) => ({ after }))
      : compiled
        ? call("bytecode", id, current).then((after) => ({ after }))
        : editing
          ? call("read", id, current).then((after) => ({ after }))
          : call("diff", id, base, rev, current, previous ?? current);
  }
  function reloadPreview() {
    if (!editing || warning || !current) {
      retryPreview();
      return;
    }
    if (!canReload()) return;
    if (preview?.key !== key) {
      // A pending initial read can already hold stale disk content.
      // Invalidate its response immediately, then start a fresh load.
      cancelReload();
      setGeneration((previousGeneration) => previousGeneration + 1);
      return;
    }
    const request = ++reloadRequest.current;
    const stillClean = () => request === reloadRequest.current && canReload();
    void readContent(current)
      .then((content) => {
        // Monaco initializes its model on mount. Keep cursor and undo history
        // unless disk content changed while the editor remained clean.
        if (!stillClean() || content.after === preview.after) return;
        const nextGeneration = generation + 1;
        // Commit before the next keystroke can dirty the old model.
        flushSync(() => {
          setGeneration(nextGeneration);
          setPreview({ ...content, key: keyAt(nextGeneration) });
        });
      })
      .catch((error) => {
        if (stillClean()) reportError(String(error));
      });
  }
  // Git revisions can change while editing. Only the source key and an
  // explicit retry should trigger a load, using the latest preview state.
  const loadPreview = useEffectEvent(() => {
    const request = ++reloadRequest.current;
    if (!current || preview?.key === key) return;
    void readContent(current)
      .then((content) => {
        if (request === reloadRequest.current) setPreview({ ...content, key });
      })
      .catch((error) => {
        if (request === reloadRequest.current) setWarning(String(error));
      });
  });
  useEffect(() => {
    loadPreview();
  }, [key, attempt]);
  return {
    preview,
    setPreview,
    key,
    compiled,
    isImage,
    warning,
    setWarning,
    retryPreview,
    reloadPreview,
    cancelReload,
  };
}
