import { FileAction } from "./FileActionBar.tsx";
import { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { call } from "../../shared/bridge.ts";
import { Square, SquareStack } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { EditPreview } from "./EditPreview.tsx";
import { applyPreviewEdits } from "./formattingEdits.ts";
import { editorAction, editorError } from "./editorStyles.ts";

type Formatter = "Prettier" | "shfmt";
type FormatRun = {
  tool: Formatter;
  model: editor.ITextModel;
  version: number;
  token?: string;
};
type Prepared =
  | Awaited<ReturnType<typeof call<"preparePrettier">>>
  | Awaited<ReturnType<typeof call<"prepareShfmt">>>;
type Confirmation = Extract<Prepared, { token: string }>;
type Failure = Exclude<Prepared, Confirmation>;
type Status =
  | Failure["kind"]
  | "preparing"
  | "running"
  | "ignored"
  | "unchanged"
  | "applied";
type View = { tool: Formatter } & (
  | { kind: "confirm"; target: Confirmation }
  | {
      kind: "preview";
      editableSource: string;
      editableReplacement: string;
      language: string;
      config?: string;
    }
  | { kind: Status }
);

function message(status: Status, tool: Formatter) {
  switch (status) {
    case "preparing":
      return tr(
        `${tool} の実行先を確認中…`,
        `Checking the ${tool} installation…`,
      );
    case "running":
      return tr(`${tool} で整形中…`, `Formatting with ${tool}…`);
    case "busy":
      return tr(
        "この作業ツリーの実行が終わってから再試行してください。",
        "Retry after the current run in this worktree finishes.",
      );
    case "changed":
      return tr(
        `ファイル、${tool} または設定が変わりました。実行先を確認し直してください。`,
        `The file, ${tool}, or its configuration changed. Review the target again.`,
      );
    case "unavailable":
      if (tool === "shfmt")
        return tr(
          "shfmt を読み込めません。Grove の起動時の PATH を確認してください。",
          "Cannot load shfmt. Check the PATH used to start Grove.",
        );
      return tr(
        "この作業ツリーの node_modules/prettier を読み込めません。作業ツリーの依存関係を確認してください。",
        "Cannot load node_modules/prettier in this worktree. Check the worktree’s dependencies.",
      );
    case "configuration":
      if (tool === "shfmt")
        return tr(
          ".editorconfig を確認できません。作業ツリー内の通常ファイルであることを確認してください。",
          "Cannot inspect .editorconfig. Check that it is a regular file in the worktree.",
        );
      return tr(
        "Prettier で整形できませんでした。ファイルの構文、設定、プラグインを作業ツリーの端末で確認してください。",
        "Prettier could not format this file. Check its syntax, configuration and plugins in the worktree’s terminal.",
      );
    case "unsupported":
      return tr(
        "Prettier がこのファイルの形式を判別できませんでした。",
        "Prettier could not infer a parser for this file.",
      );
    case "syntax":
      return tr(
        "shfmt で整形できませんでした。シェルの構文と .editorconfig を確認してください。",
        "shfmt could not format the file. Check its shell syntax and .editorconfig.",
      );
    case "unsupportedVersion":
      if (tool === "shfmt")
        return tr(
          "shfmt 3.14.1 以上の 3 系が必要です。",
          "shfmt 3.14.1 or a later 3.x release is required.",
        );
      return tr(
        "作業ツリーの Prettier は対応範囲外です。3.2.0 以上の 3 系が必要です。",
        "The worktree needs Prettier 3.2.0 or a later 3.x release.",
      );
    case "lineEndings":
      return tr(
        "改行コードが混在しているか、CR が使われています。元の改行を保つには端末で確認してください。",
        "This file contains mixed or CR line endings. Check it in the terminal to preserve them.",
      );
    case "inputLimit":
      return tr(
        "本文が整形の上限（1 MiB）を超えています。",
        "The buffer exceeds the 1 MiB formatting limit.",
      );
    case "metadataLimit":
      if (tool === "shfmt")
        return tr(
          ".editorconfig の合計が確認の上限（1 MiB）を超えています。",
          "The .editorconfig files exceed the 1 MiB inspection limit.",
        );
      return tr(
        "パッケージまたは EditorConfig の確認に必要な設定が 1 MiB を超えています。",
        "Package or EditorConfig metadata exceeds the 1 MiB inspection limit.",
      );
    case "outputLimit":
      return tr(
        `${tool} の出力が上限を超えました。`,
        `${tool} exceeded the output limit.`,
      );
    case "timeout":
      return tr(`${tool} の実行が時間切れになりました。`, `${tool} timed out.`);
    case "failed":
      return tr(`${tool} の実行に失敗しました。`, `Could not run ${tool}.`);
    case "cancelled":
      return tr(`${tool} の実行を中止しました。`, `Stopped ${tool}.`);
    case "ignored":
      return tr(
        `このファイルは ${tool} の無視設定の対象です。`,
        `This file is ignored by ${tool}.`,
      );
    case "unchanged":
      return tr(`${tool} による変更はありません。`, `${tool} made no changes.`);
    case "applied":
      return tr(
        "整形を適用しました。エディターで元に戻せます。",
        "Formatting applied. You can undo it in the editor.",
      );
  }
}

export function supportsShfmt(path: string, firstLine: string) {
  return (
    /\.(?:sh|bash|dash|mksh|bats|zsh)$/u.test(path) ||
    /(?:^|\/)\.(?:bash_profile|bashrc|bash_logout|zshenv|zprofile|zshrc|zlogin|zlogout)$/u.test(
      path,
    ) ||
    /^\uFEFF?#![ \t]*\/(?:usr\/)?bin\/(?:env[ \t]+)?(?:sh|dash|bash|mksh|bats|zsh)(?:\s|$)/u.test(
      firstLine,
    )
  );
}

export function useFileFormatting(
  session: string,
  path: string,
  paneRef: RefObject<editor.IStandaloneCodeEditor | null>,
  mixedOrCr: boolean,
) {
  const active = useRef<FormatRun>(undefined);
  const [view, setView] = useState<View>();
  const cancelToken = useCallback(
    (tool: Formatter, token: string) => {
      void call(
        tool === "shfmt" ? "cancelShfmt" : "cancelPrettier",
        session,
        token,
      ).catch(() => {});
    },
    [session],
  );
  const cancel = useCallback(() => {
    const format = active.current;
    active.current = undefined;
    if (format?.token) cancelToken(format.tool, format.token);
  }, [cancelToken]);
  const clear = useCallback(() => {
    cancel();
    setView(undefined);
  }, [cancel]);
  useLayoutEffect(() => cancel, [cancel, path]);

  function current(format: FormatRun) {
    const pane = paneRef.current;
    return (
      active.current === format &&
      pane?.getModel() === format.model &&
      format.model.getVersionId() === format.version &&
      !pane.getOption(editor.EditorOption.readOnly)
    );
  }

  async function prepare(tool: Formatter) {
    const pane = paneRef.current;
    const model = pane?.getModel();
    if (
      !pane ||
      !model ||
      pane.getOption(editor.EditorOption.readOnly) ||
      active.current
    )
      return;
    if (mixedOrCr) {
      setView({ kind: "lineEndings", tool });
      return;
    }
    const format: FormatRun = { tool, model, version: model.getVersionId() };
    active.current = format;
    setView({ kind: "preparing", tool });
    const result = await call(
      tool === "shfmt" ? "prepareShfmt" : "preparePrettier",
      session,
      path,
    ).catch((): Failure => ({ kind: "failed" }));
    if (!current(format)) {
      if ("token" in result) cancelToken(tool, result.token);
      return;
    }
    if ("token" in result) {
      format.token = result.token;
      setView({ kind: "confirm", tool, target: result });
    } else {
      active.current = undefined;
      setView({ ...result, tool });
    }
  }

  async function run() {
    const format = active.current;
    if (view?.kind !== "confirm" || !format?.token || !current(format)) return;
    const { tool } = format;
    const source = format.model.getValue(undefined, true);
    if (
      new TextEncoder().encode(source).byteLength > view.target.inputLimitBytes
    ) {
      cancel();
      setView({ kind: "inputLimit", tool });
      return;
    }
    setView({ kind: "running", tool });
    const result = await call(
      tool === "shfmt" ? "runShfmt" : "runPrettier",
      session,
      path,
      format.token,
      source,
    ).catch((): Failure => ({ kind: "failed" }));
    if (!current(format)) return;
    if (result.kind === "formatted") {
      const editableSource = format.model.getValue();
      const bomLength = source.length - editableSource.length;
      const editableReplacement = result.text
        .slice(bomLength)
        .replace(/\r\n?|\n/g, format.model.getEOL());
      if (editableReplacement !== editableSource) {
        setView({
          kind: "preview",
          tool,
          editableSource,
          editableReplacement,
          language: format.model.getLanguageId(),
          config: "config" in result ? result.config : undefined,
        });
        return;
      }
      setView({ kind: "unchanged", tool });
    } else setView({ ...result, tool });
    active.current = undefined;
  }

  function apply(edits: editor.IIdentifiedSingleEditOperation[]) {
    const format = active.current;
    const pane = paneRef.current;
    if (view?.kind !== "preview" || !format || !pane || !current(format))
      return;
    const applied = applyPreviewEdits(
      paneRef,
      format.tool === "shfmt" ? "grove.shfmt" : "grove.prettier",
      edits,
      view.editableReplacement,
    );
    clear();
    setView({ kind: applied ? "applied" : "failed", tool: format.tool });
  }

  function toolbar(tool: Formatter) {
    const preparingOrRunning =
      view?.tool === tool &&
      (view.kind === "preparing" || view.kind === "running");
    const formatNames = [`${tool} で整形`, `Format with ${tool}`] as const;
    const stopNames = [`${tool} を中止`, `Stop ${tool}`] as const;
    const [actionJa, actionEn] = preparingOrRunning ? stopNames : formatNames;
    const actionLabel = tr(actionJa, actionEn);
    const searchNames = preparingOrRunning
      ? [...formatNames, ...stopNames]
      : formatNames;
    return (
      <FileAction terms={searchNames.join(" ")}>
        <button
          className={editorAction}
          type="button"
          title={actionLabel}
          aria-label={actionLabel}
          onClick={() => {
            if (preparingOrRunning) {
              cancel();
              setView({ kind: "cancelled", tool });
            } else void prepare(tool);
          }}
        >
          {preparingOrRunning ? (
            <Square aria-hidden="true" />
          ) : (
            <SquareStack aria-hidden="true" />
          )}
          <span data-file-action-label className="@max-[340px]:sr-only">
            {tool}
          </span>
        </button>
      </FileAction>
    );
  }
  const tool = view?.tool ?? "Prettier";
  const shell = tool === "shfmt";
  const runLabel = tr(`${tool} を実行`, `Run ${tool}`);
  const informative =
    view &&
    [
      "preparing",
      "running",
      "ignored",
      "unchanged",
      "applied",
      "cancelled",
    ].includes(view.kind);
  const panel =
    view?.kind === "confirm" ? (
      <Modal title={runLabel} close={clear}>
        <section className="dialog relative max-w-[calc(100vw-1.5rem)]">
          <h3>{runLabel}</h3>
          <p>
            {shell
              ? tr(
                  "shfmt はローカルユーザーの権限で動きます。この実行ファイルを信頼できる場合に実行してください。",
                  "shfmt runs with your local user permissions. Proceed if you trust this executable.",
                )
              : tr(
                  "Prettier と設定はローカルユーザーの権限で動きます。作業ツリーと、設定が読み込む依存関係やプラグインを信頼できる場合に実行してください。",
                  "Prettier and its configuration run with your local user permissions. Proceed if you trust the worktree, dependencies and plugins.",
                )}
          </p>
          <dl className="my-3 grid gap-2 wrap-anywhere">
            {[
              [tr("ファイル", "File"), path],
              [tr("作業ツリー", "Worktree"), view.target.cwd],
              [
                "version" in view.target
                  ? `${tool} ${view.target.version}`
                  : tool,
                view.target.entry,
              ],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-grove-dim">{label}</dt>
                <dd className="m-0">
                  <code>{value}</code>
                </dd>
              </div>
            ))}
            <div>
              <dt className="text-xs text-grove-dim">
                {tr("設定ファイルの候補", "Configuration candidates")}
              </dt>
              {view.target.configPaths.length ? (
                view.target.configPaths.map((path) => (
                  <dd key={path} className="m-0">
                    <code>{path}</code>
                  </dd>
                ))
              ) : (
                <dd className="m-0">
                  {tr(
                    `${tool} の設定ファイルなし`,
                    `No ${tool} configuration file`,
                  )}
                </dd>
              )}
            </div>
          </dl>
          <div className="bar flex flex-wrap justify-end gap-2">
            <button type="button" onClick={clear}>
              {tr("キャンセル", "Cancel")}
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => void run()}
            >
              {runLabel}
            </button>
          </div>
        </section>
      </Modal>
    ) : view?.kind === "preview" ? (
      <EditPreview
        title={tr("整形の差分", "Formatting preview")}
        beforeLabel={tr("整形前", "Before formatting")}
        afterLabel={tr("整形後", "After formatting")}
        path={path}
        language={view.language}
        editableSource={view.editableSource}
        editableReplacement={view.editableReplacement}
        config={view.config}
        close={clear}
        apply={apply}
      />
    ) : view ? (
      <output
        className={
          informative
            ? "block wrap-anywhere px-3 py-1.5"
            : `${editorError} block`
        }
      >
        {message(view.kind, tool)}
      </output>
    ) : undefined;
  return {
    prettier: toolbar("Prettier"),
    shfmt: toolbar("shfmt"),
    panel,
    clear,
  };
}
