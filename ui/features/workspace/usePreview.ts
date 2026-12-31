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
import type { WorktreeTextEncoding } from "../../../src/modules/workspace/textEncoding.ts";

// 比較モデルと同じく、変更前後の本文を合わせて8 MiBまで保持する。
const PREVIOUS_DIFF_LIMIT_UTF16 = (8 * 1024 * 1024) / 2;
type PreviewContent =
  | {
      after: string;
      before?: string;
      imageDecoded?: boolean;
      encoding?: WorktreeTextEncoding;
      sqlite?: undefined;
    }
  | {
      sqlite: ArrayBuffer;
      sqliteOpened?: boolean;
      after?: undefined;
      before?: undefined;
      imageDecoded?: undefined;
      encoding?: undefined;
    };
type Preview = { key: string } & PreviewContent;

class PreviewReadError extends Error {
  readonly reason: "encoding" | "missing";

  constructor(reason: PreviewReadError["reason"], message: string) {
    super(message);
    this.reason = reason;
  }
}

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

export function worktreePreviewKind(path: string) {
  if (/\.(png|jpe?g|gif|webp|ico)$/i.test(path)) return "image";
  if (/\.class$/i.test(path)) return "compiled";
  if (/\.jar$/i.test(path)) return "javaArchive";
  if (/\.jfr$/i.test(path)) return "jfr";
  if (/\.(db|sqlite3?)$/i.test(path)) return "snapshot";
  return "text";
}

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
  const [failure, setFailure] = useState<{
    key: string;
    message: string;
    reason?: PreviewReadError["reason"];
  }>();
  const [encodingFailure, setEncodingFailure] = useState<{
    key: string;
    message: string;
  }>();
  const [attempt, setAttempt] = useState<{
    key: string;
    encoding?: WorktreeTextEncoding;
    restoreFocus: boolean;
  }>();
  const [generation, setGeneration] = useState(0);
  const reloadRequest = useRef(0);
  const encodingRequest = useRef<
    | {
        request: number;
        encoding: WorktreeTextEncoding;
      }
    | undefined
  >(undefined);
  const pendingSnapshot = useRef<{ key: string } | undefined>(undefined);
  const [snapshotReadKey, setSnapshotReadKey] = useState<string>();
  // 編集中に Git の版だけが変わっても、未保存のエディターを作り直さない。
  const keyAt = (
    fileGeneration: number,
    path = current,
    oldPath = previous,
    editable = editing,
    session = id,
  ) =>
    JSON.stringify([
      session,
      path,
      oldPath,
      editable ? fileGeneration : [base, rev],
    ]);
  const key = keyAt(generation);
  const kind = editing && current ? worktreePreviewKind(current) : undefined;
  const isImage = kind === "image";
  const compiled = kind === "compiled";
  const isJavaArchive = kind === "javaArchive";
  const isJfr = kind === "jfr";
  const isSnapshot = kind === "snapshot";
  const isOrdinaryText = !!id && kind === "text";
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
  if (attempt && attempt.key !== key) setAttempt(undefined);
  if (encodingFailure && encodingFailure.key !== key)
    setEncodingFailure(undefined);
  const warning = failure?.key === key ? failure.message : "";
  function setWarning(message: string) {
    setFailure({ key, message });
  }
  const canChooseEncoding =
    isOrdinaryText && failure?.key === key && failure.reason === "encoding";
  function retryPreview(requestedEncoding?: WorktreeTextEncoding) {
    const displayedEncoding =
      preview?.key === key ? preview.encoding : undefined;
    if (
      (!warning && !displayedEncoding) ||
      (requestedEncoding && !canChooseEncoding)
    )
      return;
    const encoding =
      requestedEncoding ??
      (failure?.reason === "missing" ? attempt?.encoding : undefined);
    cancelReload();
    // Only previews without an editable buffer can be dropped on retry.
    if (isImage || displayedEncoding)
      setPreview((loaded) => (loaded?.key === key ? undefined : loaded));
    setFailure(undefined);
    setAttempt({
      key,
      encoding,
      restoreFocus: !!(encoding || displayedEncoding),
    });
  }
  async function readContent(
    path: string,
    encoding?: WorktreeTextEncoding,
  ): Promise<PreviewContent> {
    if (!editing) return call("diff", id, base, rev, path, previous ?? path);
    if (encoding) {
      const result = await call("readWithEncoding", id, path, encoding);
      if (typeof result === "string") return { after: result, encoding };
      if (result?.kind === "missing")
        throw new PreviewReadError(
          "missing",
          tr(
            "ファイルが見つかりません。元の場所に戻してから再試行してください。",
            "File not found. Restore it to its original location and try again.",
          ),
        );
      throw new PreviewReadError(
        "encoding",
        tr(
          "指定した文字コードのテキストとして読み込めません。",
          "Could not read this file as text in the selected encoding.",
        ),
      );
    }
    if (isSnapshot) {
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
    if (isImage) return { after: await call("image", id, path) };
    const after = await call("readEditorText", id, path);
    if (after === undefined)
      throw new PreviewReadError(
        "encoding",
        tr(
          "UTF-8 のテキストとして読み込めません。",
          "Could not read the file as UTF-8 text.",
        ),
      );
    return { after };
  }
  function reloadPreview(
    onReloaded?: () => void,
    requestedEncoding?: WorktreeTextEncoding,
  ) {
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
      if (attempt?.restoreFocus) setAttempt({ ...attempt });
      else setGeneration((previousGeneration) => previousGeneration + 1);
      return;
    }
    const pendingEncoding = encodingRequest.current;
    const encoding =
      requestedEncoding ??
      (pendingEncoding?.request === reloadRequest.current
        ? pendingEncoding.encoding
        : undefined);
    const request = ++reloadRequest.current;
    if (encoding) {
      encodingRequest.current = { request, encoding };
      setEncodingFailure(undefined);
    }
    const stillClean = () => request === reloadRequest.current && canReload();
    return readContent(current, encoding ?? preview.encoding)
      .then((content) => {
        // Monaco initializes its model on mount. Keep cursor and undo history
        // unless disk content changed while the editor remained clean.
        if (
          !stillClean() ||
          (!content.sqlite &&
            content.after === preview.after &&
            content.encoding === preview.encoding)
        )
          return;
        if (content.sqlite && preview.sqlite) {
          setPreview({ ...content, key, sqliteOpened: preview.sqliteOpened });
          return;
        }
        const nextGeneration = generation + 1;
        // Commit before the next keystroke can dirty the old model.
        flushSync(() => {
          const nextKey = keyAt(nextGeneration);
          setGeneration(nextGeneration);
          setPreview({ ...content, key: nextKey });
          if (encoding)
            setAttempt({
              key: nextKey,
              encoding,
              restoreFocus: true,
            });
        });
        onReloaded?.();
      })
      .catch((error) => {
        if (!stillClean()) return;
        if (encoding) {
          setEncodingFailure({
            key,
            message: error instanceof Error ? error.message : String(error),
          });
        } else if (onReloaded) setGeneration((previous) => previous + 1);
        else reportError(String(error));
      })
      .finally(() => {
        if (encodingRequest.current?.request === request)
          encodingRequest.current = undefined;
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
    void readContent(current, attempt?.encoding)
      .then((content) => {
        if (request !== reloadRequest.current) return;
        replacePreview({ ...content, key });
        if (editing && id && !isImage && !content.sqlite) onFileOpened(current);
      })
      .catch((error) => {
        if (request !== reloadRequest.current) return;
        if (error instanceof PreviewReadError)
          setFailure({ key, message: error.message, reason: error.reason });
        else setWarning(String(error));
      });
  });
  useEffect(() => {
    loadPreview();
  }, [key, attempt]);
  function openTextPreview(path: string, after: string, session = id) {
    cancelReload();
    if (
      session === id &&
      editing &&
      current === path &&
      preview?.key === key &&
      preview.after === after &&
      !warning &&
      !preview.encoding &&
      !isImage &&
      !compiled &&
      !isJavaArchive
    )
      return key;
    const nextGeneration = generation + 1;
    const nextKey = keyAt(nextGeneration, path, "", true, session);
    setGeneration(nextGeneration);
    setPreview({ key: nextKey, after });
    return nextKey;
  }

  function openWithEncoding(encoding: WorktreeTextEncoding) {
    if (!isOrdinaryText || !canReload()) return;
    if (warning) retryPreview(encoding);
    else if (preview?.key === key && !preview.encoding)
      return reloadPreview(undefined, encoding);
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
    canChooseEncoding,
    encodingError:
      encodingFailure?.key === key ? encodingFailure.message : undefined,
    openWithEncoding: isOrdinaryText ? openWithEncoding : undefined,
    reopenAttempt: attempt?.restoreFocus ? attempt : undefined,
    setWarning,
    retryPreview,
    reloadPreview,
    cancelReload,
  };
}
