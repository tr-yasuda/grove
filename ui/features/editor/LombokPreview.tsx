import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { LombokResult } from "../../../src/modules/java/lombokSources.ts";
import { call } from "../../shared/bridge.ts";
import { FileCode2 } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { editorAction } from "./editorStyles.ts";
import { ReadOnlyDiff } from "./ReadOnlyDiff.tsx";
import { textVersion } from "./textVersion.ts";

const MAX_JAVA_SOURCE_BYTES = 512 * 1024;
type Preview = { saved: string; result: LombokResult | { kind: "loading" } };
type Request = { id: string; sent: boolean };

export function LombokPreview({
  session,
  path,
  saved,
  dirty,
  editing,
}: {
  session: string;
  path: string;
  saved: string;
  dirty: boolean;
  editing: RefObject<editor.IStandaloneCodeEditor | null>;
}) {
  const [preview, setPreview] = useState<Preview>();
  const active = useRef<Request>(undefined);
  if (preview && preview.saved !== saved) setPreview(undefined);
  const result = preview?.saved === saved ? preview.result : undefined;
  const visible = result !== undefined;
  const versions =
    result?.kind === "expanded" || result?.kind === "unchanged"
      ? `Lombok ${result.lombokVersion} · JDK ${result.javaVersion}`
      : undefined;
  const title = tr("Lombok の生成結果", "Lombok generated source");
  const cancel = useCallback(() => {
    const request = active.current;
    active.current = undefined;
    if (request?.sent)
      void call("cancelLombokSource", request.id).catch(() => {});
  }, []);
  const close = useCallback(() => {
    cancel();
    setPreview(undefined);
  }, [cancel]);

  useLayoutEffect(() => {
    if (!visible) return;
    const content = editing.current?.onDidChangeModelContent(close);
    const model = editing.current?.onDidChangeModel(close);
    return () => {
      content?.dispose();
      model?.dispose();
      cancel();
    };
  }, [cancel, close, editing, visible]);

  async function open() {
    const model = editing.current?.getModel();
    if (!model) return;
    const version = model.getVersionId();
    const original = dirty ? model.getValue(undefined, true) : saved;
    if (new TextEncoder().encode(original).byteLength > MAX_JAVA_SOURCE_BYTES) {
      setPreview({ saved, result: { kind: "tooLarge" } });
      return;
    }
    const request = { id: crypto.randomUUID(), sent: false };
    active.current = request;
    setPreview({ saved, result: { kind: "loading" } });
    const current = () =>
      active.current === request &&
      editing.current?.getModel() === model &&
      model.getVersionId() === version;
    try {
      const savedVersion = await textVersion(saved);
      if (!current()) return;
      request.sent = true;
      const result = await call(
        "lombokSource",
        session,
        path,
        request.id,
        original,
        savedVersion,
      );
      if (current()) setPreview({ saved, result });
    } catch {
      if (current()) setPreview({ saved, result: { kind: "failed" } });
    } finally {
      if (active.current === request) active.current = undefined;
    }
  }

  return (
    <>
      <button
        type="button"
        className={editorAction}
        title={title}
        aria-label={title}
        aria-haspopup="dialog"
        onClick={() => void open()}
      >
        <FileCode2 size={14} aria-hidden="true" />
        <span>Lombok</span>
      </button>
      {result && (
        <Modal title={title} close={close}>
          <section className="dialog relative flex h-[min(40rem,76dvh)] w-[min(72rem,calc(100vw-1.5rem))]! min-w-0 flex-col gap-3 overflow-hidden! whitespace-normal p-3! sm:p-4!">
            <header className="flex min-w-0 items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="m-0! text-sm">{title}</h3>
                <div
                  className="mt-1 truncate text-xs text-grove-dim"
                  title={path}
                >
                  {path}
                </div>
                {versions && (
                  <div className="mt-1 text-xs text-grove-dim">{versions}</div>
                )}
              </div>
              <button
                type="button"
                className="shrink-0"
                aria-label={tr("プレビューを閉じる", "Close preview")}
                onClick={close}
              >
                {tr("閉じる", "Close")}
              </button>
            </header>
            {result.kind === "expanded" ? (
              <ReadOnlyDiff
                before={result.before}
                after={result.after}
                language="java"
                originalLabel={tr("生成前", "Source before generation")}
                modifiedLabel={tr("生成後", "Generated source")}
              />
            ) : (
              <p
                className="m-0 wrap-anywhere"
                role={
                  result.kind === "loading" || result.kind === "unchanged"
                    ? "status"
                    : "alert"
                }
              >
                {previewMessage(result)}
              </p>
            )}
          </section>
        </Modal>
      )}
    </>
  );
}

function previewMessage(
  result: Exclude<Preview["result"], { kind: "expanded" }>,
) {
  switch (result.kind) {
    case "loading":
      return tr(
        "Lombok の生成結果を読み込んでいます…",
        "Generating source with Lombok…",
      );
    case "unchanged":
      return tr("Lombok による変更はありません。", "Lombok made no changes.");
    case "jarMissing":
      return tr(
        `公式 Lombok ${result.version} JAR の絶対パスを起動環境の GROVE_LOMBOK_JAR に指定してください。`,
        `Set GROVE_LOMBOK_JAR in the launch environment to the absolute path of the official Lombok ${result.version} JAR.`,
      );
    case "jarInvalid":
      return tr(
        `Lombok JAR を確認できません。公式 Lombok ${result.version} の JAR を指定して Grove を起動し直してください。`,
        `Could not verify the Lombok JAR. Set the path to the official Lombok ${result.version} JAR and restart Grove.`,
      );
    case "jdk":
      return tr(
        "Grove の起動環境に JDK 17 以降を用意してください。",
        "Make JDK 17 or later available in the Grove launch environment.",
      );
    case "diagnostics":
      return tr(
        "Lombok が診断を報告しました。Java の構文、作業ツリーの lombok.config、外部の型への参照を確認してください。",
        "Lombok reported diagnostics. Check Java syntax, the worktree’s lombok.config, and references to external types.",
      );
    case "configImport":
      return tr(
        "lombok.config に import があるため、プレビューを作成できません。プロジェクトの環境で delombok を実行してください。",
        "lombok.config uses an import. Run delombok in the project environment to see the generated source.",
      );
    case "configOutside":
      return tr(
        "作業ツリーの外に適用される lombok.config があります。プロジェクトの環境で delombok を実行してください。",
        "A lombok.config outside the worktree applies. Run delombok in the project environment to see the generated source.",
      );
    case "configUnreadable":
      return tr(
        "適用する lombok.config を読み取れません。サイズ、文字コード、ファイルの種類を確認してください。",
        "Could not read an applicable lombok.config. Check its size, encoding, and file type.",
      );
    case "changed":
      return tr(
        "保存版または lombok.config が変わりました。ファイルを開き直して比較してください。",
        "The saved source or lombok.config changed. Reopen the file and compare again.",
      );
    case "tooLarge":
      return tr(
        "Java の本文は 512 KiB まで比較できます。",
        "The Java source can be up to 512 KiB.",
      );
    case "busy":
      return tr(
        "別の比較を実行中です。完了後に開き直してください。",
        "Other comparisons are running. Reopen the preview when they finish.",
      );
    case "cancelled":
      return tr(
        "生成を中止しました。開き直すと再試行できます。",
        "Generation was canceled. Reopen the preview to try again.",
      );
    case "failed":
      return tr(
        "生成に失敗しました。JDK、Java ソースと lombok.config を確認してください。",
        "Generation failed. Check the JDK, Java source, and lombok.config.",
      );
  }
}
