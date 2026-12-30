import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import type { Snapshot } from "../../../src/modules/lsp/contracts.ts";
import type { JavaBuildPlan } from "../../../src/modules/lsp/JavaProjectBuild.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { editorAction } from "./editorStyles.ts";

type Preview = Extract<JavaBuildPlan, { kind: "ready" }>;
type Outcome = Exclude<JavaBuildPlan["kind"], "ready">;
type Feedback = Outcome | "reviewing" | "building";

function message(feedback: Feedback) {
  switch (feedback) {
    case "reviewing":
      return tr(
        "所属する Java プロジェクトを確認中…",
        "Checking the Java project…",
      );
    case "building":
      return tr(
        "JDT LS が増分ビルドを実行中…",
        "JDT LS is building incrementally…",
      );
    case "succeeded":
      return tr(
        "JDT LS が増分ビルドの完了を通知しました。",
        "JDT LS reported that the incremental build completed.",
      );
    case "errors":
      return tr(
        "ビルドでエラーが見つかりました。保存した Java とプロジェクト設定を確認してください。",
        "The build reported errors. Check the saved Java and project configuration.",
      );
    case "cancelled":
      return tr(
        "JDT LS がビルドを取り消しました。",
        "JDT LS cancelled the build.",
      );
    case "failed":
      return tr(
        "JDT LS が要求を完了できませんでした。",
        "JDT LS could not complete the request.",
      );
    case "unsupported":
      return tr(
        "この接続では増分ビルドを利用できません。",
        "Incremental builds are unavailable on this connection.",
      );
    case "projectUnavailable":
      return tr(
        "作業ツリー内で Eclipse の Java ビルド設定を確認できません。プロジェクトの読み込みと .project、.classpath を確認してください。",
        "Could not verify an Eclipse Java build in this worktree. Check the project import, .project and .classpath.",
      );
    case "eclipseLoading":
      return tr(
        "JDT LS がプロジェクトを読み込んだ後に増分ビルドできます。",
        "Incremental builds are available once JDT LS loads the projects.",
      );
    case "eclipseLinks":
      return tr(
        ".project に Eclipse のリンクされたリソースがあります。",
        ".project contains Eclipse linked resources.",
      );
    case "eclipseReferences":
      return tr(
        "別の Eclipse プロジェクトを参照しているため、出力先を確認できません。",
        "Could not verify the outputs of referenced Eclipse projects.",
      );
    case "eclipseBuilder":
      return tr(
        "Eclipse 標準の Java ビルダーだけを既定の条件で使うプロジェクトで実行できます。",
        "The project must use only the standard Eclipse Java builder with its default triggers.",
      );
    case "eclipseResources":
      return tr(
        "ソースフォルダーのリソースを合計 64 MiB 以内に収めるか、外部のビルドツールを使ってください。",
        "Keep resources in the source folders within 64 MiB in total, or use an external build tool.",
      );
    case "eclipseClasspath":
      return tr(
        "対象のソース設定を確認できません。ソースフォルダーの絞り込みとクラスパスを確認してください。",
        "Could not verify the file as a build source. Check the source filters and classpath.",
      );
    case "eclipseOutput":
      return tr(
        "クラスの出力先を確認できません。ソースと別の出力先を指定し、リンクやプロジェクト設定を確認してください。",
        "Could not verify the class outputs. Use a directory separate from the sources and check for links and project metadata.",
      );
    case "eclipseExistingOutputs":
      return tr(
        "出力先に生成を確認できないファイルがあります。空の専用出力先を指定してください。",
        "The output contains entries Grove did not observe being generated. Choose an empty output directory.",
      );
    case "eclipseReload":
      return tr(
        "Eclipse の設定が接続時と一致しません。言語サーバーを起動し直してください。",
        "The Eclipse configuration differs from the connected server. Restart the language server.",
      );
    case "eclipseAnnotations":
      return tr(
        "アノテーション処理が有効のため、すべての出力先を確認できません。",
        "Could not verify all outputs with annotation processing enabled.",
      );
    case "stale":
      return tr(
        "保存版、プロジェクト、または接続が変わりました。もう一度確認してください。",
        "The saved file, project, or connection changed. Review the build again.",
      );
    case "changedDuringBuild":
      return tr(
        "ビルド要求後に対象が変わりました。出力を確認してから、次のビルドを確認してください。",
        "The target changed after the build was requested. Check the outputs before reviewing another build.",
      );
    case "unsaved":
      return tr(
        "エディターと保存版が一致しません。保存または開き直しを行ってください。",
        "The editor and saved file differ. Save or reopen the file.",
      );
    case "busy":
      return tr(
        "この接続のビルドが終わるまで待ってください。",
        "Wait for the build on this connection to finish.",
      );
    case "unknown":
      return tr(
        "ビルド結果を確認できません。出力を確認し、言語サーバーを起動し直してください。",
        "Could not confirm the build outcome. Check the outputs and restart the language server.",
      );
  }
}

export function JavaProjectBuild({
  session,
  connection,
  pane,
  saved,
  readSnapshot,
}: {
  session: string;
  connection: string;
  pane: RefObject<editor.IStandaloneCodeEditor | null>;
  saved: boolean;
  readSnapshot: (model: editor.ITextModel) => Snapshot | undefined;
}) {
  const [requiresReconnect, setRequiresReconnect] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [feedback, setFeedback] = useState<Feedback>();
  const operation = useRef<{ revision: number; token?: string }>({
    revision: 0,
  });
  const waiting = feedback === "reviewing" || feedback === "building";
  const cancel = useCallback(
    (token: string) => {
      void call(
        "languageServerCancelJavaBuild",
        session,
        connection,
        token,
      ).catch(() => {});
    },
    [session, connection],
  );

  const discard = useCallback(() => {
    const state = operation.current;
    state.revision++;
    if (state.token) cancel(state.token);
    state.token = undefined;
  }, [cancel]);

  useLayoutEffect(() => {
    const model = pane.current?.getModel();
    const listener = model?.onDidChangeContent(() => {
      discard();
      setPreview(undefined);
      setFeedback((prior) => (prior === "unknown" ? prior : undefined));
    });
    return () => {
      listener?.dispose();
      discard();
    };
  }, [pane, discard]);

  async function review() {
    const active = pane.current;
    const model = active?.getModel();
    if (
      !active ||
      !model ||
      !saved ||
      requiresReconnect ||
      waiting ||
      active.inComposition
    )
      return;
    const snapshot = readSnapshot(model);
    if (!snapshot) return;
    const revision = ++operation.current.revision;
    setFeedback("reviewing");
    try {
      const synced = await call(
        "languageServerSync",
        session,
        connection,
        snapshot,
      );
      if (operation.current.revision !== revision) return;
      if (synced !== "synced") {
        setFeedback("stale");
        return;
      }
      const response = await call(
        "languageServerPrepareJavaBuild",
        session,
        connection,
        snapshot,
      );
      if (operation.current.revision !== revision) {
        if (response.kind === "ready") cancel(response.token);
        return;
      }
      if (response.kind === "ready") {
        operation.current.token = response.token;
        setPreview(response);
        setFeedback(undefined);
      } else setFeedback(response.kind);
    } catch {
      if (operation.current.revision === revision) setFeedback("failed");
    }
  }

  async function build() {
    if (!preview || !saved || operation.current.token !== preview.token) return;
    const revision = ++operation.current.revision;
    operation.current.token = undefined;
    setPreview(undefined);
    setFeedback("building");
    try {
      const outcome = await call(
        "languageServerStartJavaBuild",
        session,
        connection,
        preview.token,
      );
      if (outcome.kind === "unknown") setRequiresReconnect(true);
      if (operation.current.revision === revision) setFeedback(outcome.kind);
    } catch {
      setRequiresReconnect(true);
      if (operation.current.revision === revision) setFeedback("unknown");
    }
  }

  const title = tr("Java の増分ビルドを確認", "Confirm Java incremental build");
  const close = () => {
    discard();
    setPreview(undefined);
  };
  return (
    <section aria-label={tr("Java の増分ビルド", "Java incremental build")}>
      <button
        type="button"
        className={editorAction}
        disabled={!saved || requiresReconnect}
        aria-disabled={waiting}
        onClick={() => void review()}
      >
        {tr("増分ビルドを確認", "Review incremental build")}
      </button>
      {!saved && (
        <p>
          {tr(
            "ファイルを保存してからビルドできます。",
            "Save the file to build it.",
          )}
        </p>
      )}
      {(requiresReconnect || feedback) && (
        <output className="block">
          {message(requiresReconnect ? "unknown" : feedback!)}
        </output>
      )}
      {preview && (
        <Modal title={title} close={close}>
          <section className="dialog max-w-[calc(100vw-1.5rem)]">
            <h3>{title}</h3>
            <dl className="my-3 grid gap-2 wrap-anywhere">
              {[
                [tr("作業ツリー", "Worktree"), preview.cwd],
                [tr("Java ファイル", "Java file"), preview.path],
                [tr("プロジェクト", "Project"), preview.project],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-[#a8b6ae]">{label}</dt>
                  <dd className="m-0">
                    <code>{value}</code>
                  </dd>
                </div>
              ))}
              <div>
                <dt className="text-xs text-[#a8b6ae]">
                  {tr("クラスの出力先", "Class output directories")}
                </dt>
                <dd className="m-0">
                  {preview.outputs.map((path) => (
                    <code key={path} className="block">
                      {path}
                    </code>
                  ))}
                </dd>
              </div>
            </dl>
            <p>
              {tr(
                "編集中の Java の保存版を JDT LS に同期します。ほかのファイルを外部で変更した場合は接続し直してください。増分ビルドでも出力先の全ファイルが削除されることがあります。ビルド中はほかのツールで出力先に書き込まないでください。",
                "Grove syncs the saved version of the open Java file with JDT LS. Reconnect after changing other files outside Grove. Even an incremental build can delete all files in these output directories. Keep other tools from writing there during the build.",
              )}
            </p>
            <footer className="bar mt-3 flex flex-wrap justify-end gap-2">
              <button type="button" data-dialog-initial-focus onClick={close}>
                {tr("キャンセル", "Cancel")}
              </button>
              <button
                type="button"
                className="primary"
                disabled={!saved || requiresReconnect}
                onClick={() => void build()}
              >
                {tr("増分ビルドを実行", "Build incrementally")}
              </button>
            </footer>
          </section>
        </Modal>
      )}
    </section>
  );
}
