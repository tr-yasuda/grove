import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { getDraft } from "../editor/drafts.ts";
import { editorAction } from "../editor/editorStyles.ts";
import type { SymbolRenameWorkspace } from "../editor/SymbolRenameDialog.tsx";
import { textVersion } from "../editor/textVersion.ts";
import { ReplacementReview } from "../search/ReplacementReview.tsx";

type Review = Extract<
  Awaited<ReturnType<typeof call<"previewJavaExternalization">>>,
  { status: "ready" }
>;

const title = tr("文字列を翻訳へ移す", "Externalize string");

function discardReview(session: string, key: string) {
  void call("cancelTextReplacementPreview", session, key).catch(() => {});
}

function failureText(
  status: Exclude<
    Awaited<ReturnType<typeof call<"previewJavaExternalization">>>,
    Review
  >["status"],
) {
  return {
    none: tr(
      "対応する表示メソッドの引数にある、引用符を含む文字列リテラルを一つ選んでください。バンドルと表示に使う JDK の型は個別にインポートしてください。",
      "Select one complete string literal, including quotes, in a supported display call. Use explicit imports for the bundle and JDK display types.",
    ),
    jdk: tr(
      "JDK 17 以降の java を PATH に追加してください。",
      "Add Java from JDK 17 or later to PATH.",
    ),
    cancelled: tr("差分の確認を中止しました。", "Preview cancelled."),
    syntax: tr(
      "Java の構文エラーを直してください。",
      "Fix the Java syntax errors.",
    ),
    layout: tr(
      "同じモジュール内の標準 Java ソースとリソースの配置を確認してください。",
      "Check the standard Java source and resource directories in this module.",
    ),
    limit: tr(
      "変更内容または翻訳ファイルが解析の上限を超えています。",
      "The changes or bundle files exceed the analysis limits.",
    ),
    missingBundle: tr(
      "既存の既定ロケールの .properties ファイルが必要です。",
      "An existing default-locale .properties file is required.",
    ),
    bundleClass: tr(
      "同じ名前のバンドルクラスが翻訳ファイルより優先されるため、移せません。",
      "A bundle class with the same name takes precedence over the translation file.",
    ),
    duplicateKey: tr(
      "このキーは翻訳に存在します。別のキーを入力してください。",
      "This key exists in the bundle. Enter a different key.",
    ),
    stale: tr(
      "保存済みファイルが変わりました。再読み込みして差分を確認し直してください。",
      "Saved files changed. Reload the files and preview the changes again.",
    ),
    unreadable: tr(
      "差分を作れませんでした。作業ツリーとファイルの読み取り権限を確認してください。",
      "Couldn't preview changes. Check the worktree and file permissions.",
    ),
  }[status];
}

function selectedOffsets(
  pane: editor.IStandaloneCodeEditor | null,
  saved: string,
) {
  const selections = pane?.getSelections();
  const selection = selections?.[0];
  if (
    !selection ||
    selections.length !== 1 ||
    selection.isEmpty() ||
    pane?.getDomNode()?.closest("[data-editor-composing]")
  )
    return;
  const rows = saved.split(/(\r\n|\r|\n)/);
  const offset = (line: number, column: number) =>
    rows.slice(0, (line - 1) * 2).join("").length +
    (line === 1 && saved.startsWith("\uFEFF") ? 1 : 0) +
    column -
    1;
  return {
    start: offset(selection.startLineNumber, selection.startColumn),
    end: offset(selection.endLineNumber, selection.endColumn),
  };
}

export function JavaExternalization({
  session,
  path,
  saved,
  dirty,
  pane,
  workspace,
}: {
  session: string;
  path: string;
  saved: string;
  dirty: boolean;
  pane: RefObject<editor.IStandaloneCodeEditor | null>;
  workspace: SymbolRenameWorkspace;
}) {
  const [selection, setSelection] =
    useState<ReturnType<typeof selectedOffsets>>();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [review, setReview] = useState<Review>();
  const [failure, setFailure] = useState("");
  const [waiting, setWaiting] = useState<"preview" | "apply">();
  const [changed, setChanged] = useState<string[]>();
  const operation = useRef<AbortController | undefined>(undefined);
  const applying = useRef(false);
  const previewKey = useRef<string | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLInputElement>(null);

  function cancelPreview(id = previewKey.current) {
    if (id === previewKey.current) previewKey.current = undefined;
    if (id) discardReview(session, id);
  }

  useLayoutEffect(
    () => () => {
      operation.current?.abort();
      const id = previewKey.current;
      if (id) discardReview(session, id);
    },
    [session, path],
  );
  useLayoutEffect(() => {
    if (review) heading.current?.focus();
    else if (open) field.current?.focus();
  }, [review, open]);

  function close() {
    if (applying.current) return;
    operation.current?.abort();
    operation.current = undefined;
    cancelPreview();
    setOpen(false);
    setReview(undefined);
    setWaiting(undefined);
    if (changed) {
      setChanged(undefined);
      void workspace.filesChanged(changed);
    }
  }

  async function ensureSaved(paths: string[]) {
    const drafts = await Promise.all(
      paths.map((file) => getDraft(JSON.stringify([session, file]))),
    );
    const unsaved =
      workspace.editedPath(paths) ?? paths.find((_, index) => drafts[index]);
    if (unsaved)
      throw Error(
        tr(
          `編集を保存してから差分を確認し直してください。 ${unsaved}`,
          `Save edits and preview the changes again. ${unsaved}`,
        ),
      );
  }

  async function run(
    task: (signal: AbortSignal) => Promise<void>,
    apply = false,
  ) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    applying.current = apply;
    setWaiting(apply ? "apply" : "preview");
    setFailure("");
    try {
      await task(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted)
        setFailure(
          error instanceof Error ? error.message : failureText("unreadable"),
        );
    } finally {
      if (operation.current === controller) {
        operation.current = undefined;
        applying.current = false;
        setWaiting(undefined);
      }
    }
  }

  async function preview(
    selection: NonNullable<ReturnType<typeof selectedOffsets>>,
    signal: AbortSignal,
  ) {
    await ensureSaved([path]);
    const version = await textVersion(saved);
    signal.throwIfAborted();
    const requestId = crypto.randomUUID();
    const cancel = () => {
      void call("cancelJavaExternalizationPreview", session, requestId).catch(
        () => {},
      );
    };
    signal.addEventListener("abort", cancel, { once: true });
    const result = await call(
      "previewJavaExternalization",
      session,
      {
        path,
        version,
        ...selection,
        key,
      },
      requestId,
    ).finally(() => signal.removeEventListener("abort", cancel));
    if (signal.aborted) {
      if (result.status === "ready") discardReview(session, result.key);
      return;
    }
    if (result.status !== "ready") {
      setFailure(failureText(result.status));
      return;
    }
    previewKey.current = result.key;
    try {
      await ensureSaved([
        ...result.files.map((file) => file.path),
        ...result.inspected,
      ]);
    } catch (error) {
      cancelPreview(result.key);
      throw error;
    }
    if (!signal.aborted) setReview(result);
  }

  async function apply(review: Review, signal: AbortSignal) {
    const paths = review.files.map((file) => file.path);
    await ensureSaved([...paths, ...review.inspected]);
    signal.throwIfAborted();
    previewKey.current = undefined;
    const receipt = await call(
      "applyJavaExternalization",
      session,
      review.key,
    ).catch(() => undefined);
    if (signal.aborted) return;
    setReview(undefined);
    if (receipt?.status === "stale" || receipt?.status === "notStarted") {
      setFailure(
        receipt.status === "stale"
          ? failureText("stale")
          : tr(
              "書き込む前に停止しました。作業ツリーと書き込み権限を確認してください。",
              "Stopped before writing. Check the worktree and write permissions.",
            ),
      );
      return;
    }
    if (
      receipt?.result.files.every(({ state }) => state === "applied") &&
      !receipt.result.stopped
    ) {
      setOpen(false);
      await workspace.filesChanged(paths);
      return;
    }
    setChanged(paths);
    setFailure(
      tr(
        "適用を確認できませんでした。作業ツリー内の検索を開き、置換対象を選ぶ → 前回の置換結果で、保存済みのファイルと復元方法を確認してください。",
        "Couldn't confirm the update. In Find in worktree, open Select replacements and check the last replacement for saved files and recovery.",
      ),
    );
  }

  return (
    <>
      <button
        className={editorAction}
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          const offsets = selectedOffsets(pane.current, saved);
          setSelection(offsets);
          setKey("");
          setFailure(
            dirty
              ? tr("Java ファイルを保存してください。", "Save the Java file.")
              : offsets
                ? ""
                : tr(
                    "引用符を含む文字列リテラルを一つ選んでください。",
                    "Select one complete string literal, including quotes.",
                  ),
          );
          setOpen(true);
        }}
      >
        {title}
      </button>
      {open && (
        <Modal title={title} close={close}>
          <section className="dialog w-[min(54rem,calc(100vw-1.5rem))] overflow-auto whitespace-normal">
            <div className="flex items-center justify-between gap-2 px-4 py-2">
              <h2 className="text-sm font-medium">{title}</h2>
              <button
                type="button"
                disabled={waiting === "apply"}
                onClick={close}
              >
                {tr("閉じる", "Close")}
              </button>
            </div>
            {review ? (
              <ReplacementReview
                heading={heading}
                worktree={workspace.worktree}
                files={review.files}
                externalization
                waiting={!!waiting}
                applyDisabled={!!waiting || dirty}
                back={() => {
                  cancelPreview();
                  setReview(undefined);
                }}
                apply={() => void run((signal) => apply(review, signal), true)}
              />
            ) : selection && !dirty && !changed ? (
              <form
                className="flex flex-wrap items-end gap-2 px-4 py-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run((signal) => preview(selection, signal));
                }}
              >
                <label className="flex min-w-0 flex-1 flex-col gap-1">
                  {tr("新しい翻訳キー", "New translation key")}
                  <input
                    ref={field}
                    value={key}
                    onChange={(event) => setKey(event.target.value)}
                    disabled={!!waiting}
                    required
                    maxLength={128}
                    pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]*"
                    placeholder="screen.title"
                  />
                </label>
                <button type="submit" disabled={!!waiting}>
                  {tr("差分を確認", "Preview changes")}
                </button>
              </form>
            ) : null}
            {waiting && (
              <output className="block px-4 py-2">
                {tr("確認しています…", "Checking…")}
              </output>
            )}
            {failure && (
              <p role="alert" className="px-4 py-2">
                {failure}
              </p>
            )}
          </section>
        </Modal>
      )}
    </>
  );
}
