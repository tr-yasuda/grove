import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { call } from "../../shared/bridge.ts";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { ReplacementReview } from "../search/ReplacementReview.tsx";
import { getDraft } from "./drafts.ts";
import { analyzeConfiguredProject } from "./symbolProjectClient.ts";
import { pathsWithCaseConflicts } from "./symbolSourcePath.ts";

export const symbolRenameNames = [
  "TypeScript の名前を変更",
  "Rename TypeScript symbol",
] as const;
export const symbolRenameLabel = tr(...symbolRenameNames);

type Preview = Awaited<ReturnType<typeof call<"previewSymbolRename">>>;
export type SymbolRenameWorkspace = {
  worktree: string;
  editedPath: (paths: string[]) => string | undefined;
  filesChanged: (paths: string[]) => Promise<void> | undefined;
};

export function SymbolRenameDialog({
  session,
  path,
  offset,
  source,
  usable,
  close,
  workspace,
}: {
  session: string;
  path: string;
  offset: number;
  source: string;
  usable: () => boolean;
  close: () => void;
  workspace: SymbolRenameWorkspace;
}) {
  const [name, setName] = useState("");
  const [preview, setPreview] = useState<{
    review: Preview;
    paths: string[];
    configPath: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const changedFiles = useRef<string[]>([]);
  const operation = useRef<
    { controller: AbortController; applying: boolean } | undefined
  >(undefined);
  const pendingPreview = useRef<string | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const cancelPreview = useCallback(() => {
    const key = pendingPreview.current;
    if (key) {
      pendingPreview.current = undefined;
      void call("cancelTextReplacementPreview", session, key).catch(() => {});
    }
  }, [session]);

  useEffect(
    () => () => {
      operation.current?.controller.abort();
      cancelPreview();
    },
    [cancelPreview],
  );

  useLayoutEffect(() => {
    if (preview) heading.current?.focus();
    else input.current?.focus();
  }, [preview]);

  async function run(
    task: (signal: AbortSignal) => Promise<void>,
    applying = false,
  ) {
    if (operation.current) return;
    const active = new AbortController();
    operation.current = { controller: active, applying };
    setBusy(true);
    setFailure("");
    try {
      await task(active.signal);
    } catch (error) {
      if (!active.signal.aborted)
        setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      operation.current = undefined;
      if (!active.signal.aborted) setBusy(false);
    }
  }

  async function ensureSaved(paths: string[]) {
    const drafts = await Promise.all(
      paths.map((file) => getDraft(JSON.stringify([session, file]))),
    ).catch(() => {
      throw Error(
        tr(
          "下書きを確認できませんでした。ファイルを開いて確認してください。",
          "Couldn't check for drafts. Open the files to verify them.",
        ),
      );
    });
    const blocked =
      workspace.editedPath(paths) ?? paths.find((_, index) => drafts[index]);
    if (blocked || !usable())
      throw Error(
        tr(
          `未保存の編集があります。保存して差分を確認し直してください。 ${blocked ?? path}`,
          `Save unsaved edits and preview the changes again. ${blocked ?? path}`,
        ),
      );
  }

  async function review(signal: AbortSignal) {
    await ensureSaved([path]);
    signal.throwIfAborted();
    const inventory = await call("symbolRenameInventory", session).catch(() => {
      throw Error(
        tr(
          "調査対象を確認できませんでした。作業ツリーとファイル数を確認してください。",
          "Couldn't determine the rename scope. Check the worktree and number of files.",
        ),
      );
    });
    const current = await call("readSymbolSource", session, path);
    if (current.status !== "file" || current.content !== source)
      throw Error(
        tr(
          "表示後にファイルが変わりました。ファイルを開き直してください。",
          "The file changed after it was opened. Reopen the file.",
        ),
      );
    const result = await analyzeConfiguredProject(
      session,
      {
        lookup: "rename",
        name,
        path,
        offset,
        text: source,
        sourceVersion: current.version,
        files: inventory.files,
        configPaths: inventory.configPaths,
        conflictingPaths: pathsWithCaseConflicts(inventory.files),
      },
      signal,
      (path) => call("readSymbolSource", session, path),
    );
    if (result.status === "renameInvalidName")
      throw Error(
        tr(
          "現在と異なる TypeScript の名前を入力してください。",
          "Enter a different TypeScript name.",
        ),
      );
    if (result.status === "renameProperty")
      throw Error(
        tr(
          "プロパティやメンバーの名前は、スプレッドなどを経由した参照まで確認できないため変更できません。",
          "Property and member names cannot be changed because references through spreads and similar uses cannot be verified.",
        ),
      );
    if (result.status === "renameOutsideProject")
      throw Error(
        tr(
          "別の TypeScript プロジェクトにも参照があるか、同じ変更を確認できません。名前の変更を中止しました。",
          "Another TypeScript project has references or the same changes could not be verified. The rename was stopped.",
        ),
      );
    if (result.status === "renameConflict")
      throw Error(
        tr(
          "この名前では参照先が変わるか、型検査に失敗します。別の名前を入力してください。",
          "This name would change a binding or introduce a TypeScript error. Choose a different name.",
        ),
      );
    if (result.status === "tooLarge" || result.status === "membershipUnknown")
      throw Error(
        tr(
          "対象のファイル数、本文サイズ、または変更箇所数が名前の変更の上限を超えています。",
          "The project exceeds the rename limit for files, source size, or edit locations.",
        ),
      );
    if (result.status !== "rename")
      throw Error(
        tr(
          "名前を変更できません。カーソル位置と作業ツリーの tsconfig.json を確認してください。",
          "Couldn't rename this symbol. Check the cursor and the worktree's tsconfig.json.",
        ),
      );
    const paths = [
      ...new Set([
        ...result.sources.map(({ path }) => path),
        ...result.versions
          .filter(({ version }) => version !== null)
          .map(({ path }) => path),
      ]),
    ];
    await ensureSaved(paths);
    signal.throwIfAborted();
    const review = await call("previewSymbolRename", session, {
      inventory: inventory.version,
      files: result.files,
      configs: result.versions,
      sources: result.sources,
    }).catch(() => {
      throw Error(
        tr(
          "差分を作れませんでした。ファイルの版と変更範囲を確認してください。",
          "Couldn't preview the rename. Check the file versions and the scope of the changes.",
        ),
      );
    });
    pendingPreview.current = review.key;
    if (signal.aborted) cancelPreview();
    else setPreview({ review, paths, configPath: result.configPath });
  }

  async function apply(signal: AbortSignal) {
    if (!preview) return;
    await ensureSaved(preview.paths);
    signal.throwIfAborted();
    const { key, files } = preview.review;
    const paths = files.map(({ path }) => path);
    pendingPreview.current = undefined;
    const receipt = await call("applySymbolRename", session, key).catch(
      () => undefined,
    );
    if (signal.aborted) return;
    if (receipt?.status === "stale" || receipt?.status === "notStarted") {
      setPreview(undefined);
      setFailure(
        tr(
          receipt.status === "stale"
            ? "確認後にファイルや設定が変わりました。差分を確認し直してください。"
            : "ファイルに書き込む前に停止しました。作業ツリー、書き込み権限、実行中の作業を確認してください。",
          receipt.status === "stale"
            ? "Files or settings changed after the preview. Preview the changes again."
            : "The rename stopped before writing any files. Check the worktree, write permissions, and active work.",
        ),
      );
      return;
    }
    changedFiles.current = paths;
    const result = receipt?.result;
    if (
      result &&
      result.files.every(({ state }) => state === "applied") &&
      !result.stopped
    ) {
      await workspace.filesChanged(paths);
      if (!signal.aborted) close();
    } else {
      setPreview(undefined);
      setFailure(
        tr(
          "適用完了を確認できませんでした。「作業ツリー内を検索」の「置換対象を選ぶ」にある「前回の置換結果」で処理状況と復元方法を確認してください。",
          "Couldn't confirm completion. Check the last replacement under Select replacements in Find in worktree for the result and recovery actions.",
        ),
      );
    }
  }

  const closeDialog = () => {
    if (operation.current?.applying) return;
    operation.current?.controller.abort();
    if (changedFiles.current.length) {
      void run(async (signal) => {
        await workspace.filesChanged(changedFiles.current);
        if (!signal.aborted) close();
      }, true);
    } else close();
  };

  return (
    <Modal title={symbolRenameLabel} close={closeDialog}>
      <section className="dialog relative w-[min(44rem,calc(100vw-1.5rem))]">
        {!preview && (
          <h2 className="text-sm font-medium">{symbolRenameLabel}</h2>
        )}
        {failure && (
          <p role="alert" className="wrap-anywhere text-[#ffd4c9]">
            {failure}
          </p>
        )}
        {preview ? (
          <ReplacementReview
            renameConfig={preview.configPath}
            heading={heading}
            worktree={workspace.worktree}
            files={preview.review.files}
            waiting={busy}
            applyDisabled={busy}
            back={() => {
              cancelPreview();
              setPreview(undefined);
              setFailure("");
            }}
            apply={() => void run(apply, true)}
          />
        ) : changedFiles.current.length ? (
          <div className="bar flex justify-end">
            <button type="button" onClick={closeDialog}>
              {tr("閉じる", "Close")}
            </button>
          </div>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (name && !busy) void run(review);
            }}
          >
            <p className="wrap-anywhere text-grove-dim">{path}</p>
            <label className="grid gap-1">
              {tr("新しい名前", "New name")}
              <input
                ref={input}
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    (event.nativeEvent.isComposing || event.keyCode === 229)
                  )
                    event.preventDefault();
                }}

                spellCheck={false}
                autoComplete="off"
                maxLength={256}
                readOnly={busy}
              />
            </label>
            <div className="bar mt-3 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={closeDialog}>
                {tr("キャンセル", "Cancel")}
              </button>
              <button
                type="submit"
                className="primary"
                disabled={busy || !name}
              >
                {busy
                  ? tr("調査中…", "Analyzing…")
                  : tr("差分を確認", "Preview changes")}
              </button>
            </div>
          </form>
        )}
      </section>
    </Modal>
  );
}
