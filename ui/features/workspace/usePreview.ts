import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";

// 比較モデルと同じく、変更前後の本文を合わせて8 MiBまで保持する。
const PREVIOUS_DIFF_LIMIT_UTF16 = (8 * 1024 * 1024) / 2;
type PreviewContent =
  | {
      after: string;
      before?: string;
      imageDecoded?: boolean;
      sqlite?: undefined;
    }
  | {
      sqlite: ArrayBuffer;
      sqliteOpened?: boolean;
      after?: undefined;
      before?: undefined;
      imageDecoded?: undefined;
    };
type Preview = { key: string } & PreviewContent;

type PreviewSource = {
  id: string;
  current?: string;
  previous?: string;
  editing: boolean;
  base: string;
  rev: string;
  canReload: () => boolean;
  onFileOpened: (path: string) => void;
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
  onFileOpened,
  reportError,
}: PreviewSource) {
  const [preview, setPreview] = useState<Preview>();
  const previousDiff = useRef<Preview | undefined>(undefined);
  useLayoutEffect(() => {
    previousDiff.current = undefined;
  }, [id, base, rev, editing]);
  const [failure, setFailure] = useState<{ key: string; message: string }>();
  const [attempt, setAttempt] = useState(0);
  const [generation, setGeneration] = useState(0);
  const reloadRequest = useRef(0);
  const pendingSnapshot = useRef<{ key: string } | undefined>(undefined);
  const [snapshotReadKey, setSnapshotReadKey] = useState<string>();
  // 編集中に Git の版だけが変わっても、未保存のエディターを作り直さない。
  const keyAt = (
    fileGeneration: number,
    path = current,
    oldPath = previous,
    editable = editing,
  ) =>
    JSON.stringify([
      id,
      path,
      oldPath,
      editable ? fileGeneration : [base, rev],
    ]);
  const key = keyAt(generation);
  const isImage = editing && /\.(png|jpe?g|gif|webp|ico)$/i.test(current || "");
  const compiled = editing && /\.class$/i.test(current || "");
  const isJavaArchive = editing && /\.jar$/i.test(current || "");
  const isJfr = editing && /\.jfr$/i.test(current || "");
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
  async function readContent(path: string): Promise<PreviewContent> {
    if (!editing) return call("diff", id, base, rev, path, previous ?? path);
    if (/\.(db|sqlite3?)$/i.test(path)) {
      const request = { key };
      pendingSnapshot.current = request;
      setSnapshotReadKey(key);
      try {
        const result = await call("sqliteSnapshot", id, path);
        switch (result.kind) {
          case "sqlite":
            return { sqlite: result.bytes };
          case "text":
            return { after: result.text };
          case "unsafe":
            throw Error(
              tr(
                "WAL やジャーナルを使うデータベースです。補助ファイルが不要な静止コピーを開いてください。",
                "This database uses WAL or a journal. Open a standalone snapshot instead.",
              ),
            );
          case "changed":
            throw Error(
              tr(
                "読み込み中にファイルが変更されました。静止コピーを開き直してください。",
                "The file changed while reading. Reopen a standalone snapshot.",
              ),
            );
          case "invalid":
            throw Error(
              tr(
                "SQLite のスナップショットを認識できませんでした。",
                "The file is not a recognized SQLite snapshot.",
              ),
            );
        }
      } finally {
        if (pendingSnapshot.current === request) {
          pendingSnapshot.current = undefined;
          setSnapshotReadKey(undefined);
        }
      }
    }
    const method = isImage ? "image" : "read";
    return { after: await call(method, id, path) };
  }
  function reloadPreview(onReloaded?: () => void) {
    if (isJfr || isJavaArchive || compiled) {
      setGeneration((previousGeneration) => previousGeneration + 1);
      return;
    }
    if (!editing || warning || !current) {
      retryPreview();
      return;
    }
    if (!canReload() || pendingSnapshot.current?.key === key) return;
    if (preview?.key !== key) {
      // A pending initial read can already hold stale disk content.
      // Invalidate its response immediately, then start a fresh load.
      cancelReload();
      setGeneration((previousGeneration) => previousGeneration + 1);
      return;
    }
    const request = ++reloadRequest.current;
    const stillClean = () => request === reloadRequest.current && canReload();
    return readContent(current)
      .then((content) => {
        // Monaco initializes its model on mount. Keep cursor and undo history
        // unless disk content changed while the editor remained clean.
        if (
          !stillClean() ||
          (!content.sqlite && content.after === preview.after)
        )
          return;
        if (content.sqlite && preview.sqlite) {
          setPreview({ ...content, key, sqliteOpened: preview.sqliteOpened });
          return;
        }
        const nextGeneration = generation + 1;
        // Commit before the next keystroke can dirty the old model.
        flushSync(() => {
          setGeneration(nextGeneration);
          setPreview({ ...content, key: keyAt(nextGeneration) });
        });
        onReloaded?.();
      })
      .catch((error) => {
        if (!stillClean()) return;
        if (onReloaded) setGeneration((previous) => previous + 1);
        else reportError(String(error));
      });
  }
  function replacePreview(next: Preview) {
    const canRetain =
      !editing &&
      preview?.before !== undefined &&
      preview.before.length + preview.after.length <= PREVIOUS_DIFF_LIMIT_UTF16;
    previousDiff.current = canRetain ? preview : undefined;
    setPreview(next);
  }
  const loadPreview = useEffectEvent(() => {
    const request = ++reloadRequest.current;
    if (!current || isJfr || isJavaArchive || compiled || preview?.key === key)
      return;
    const cached = previousDiff.current;
    if (!editing && cached?.key === key) {
      replacePreview(cached);
      return;
    }
    void readContent(current)
      .then((content) => {
        if (request !== reloadRequest.current) return;
        replacePreview({ ...content, key });
        if (editing && id && !isImage && !content.sqlite) onFileOpened(current);
      })
      .catch((error) => {
        if (request === reloadRequest.current) setWarning(String(error));
      });
  });
  useEffect(() => {
    loadPreview();
  }, [key, attempt]);
  function openTextPreview(path: string, after: string) {
    cancelReload();
    if (
      editing &&
      current === path &&
      preview?.key === key &&
      preview.after === after &&
      !warning &&
      !isImage &&
      !compiled &&
      !isJavaArchive
    )
      return key;
    const nextGeneration = generation + 1;
    const nextKey = keyAt(nextGeneration, path, "", true);
    setGeneration(nextGeneration);
    setPreview({ key: nextKey, after });
    return nextKey;
  }

  return {
    openTextPreview,
    preview,
    setPreview,
    key,
    compiled,
    isImage,
    isJfr,
    isJavaArchive,
    readingSnapshot: snapshotReadKey === key,
    warning,
    setWarning,
    retryPreview,
    reloadPreview,
    cancelReload,
  };
}
