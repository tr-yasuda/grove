import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import type {
  JavaBundleReference as BundleReference,
  JavaBundleSource,
} from "../../../src/modules/resourceBundles/contracts.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import type { OpenEditorLocation } from "../editor/FileEditor.tsx";
import { editorAction } from "../editor/editorStyles.ts";
import { textVersion } from "../editor/textVersion.ts";
import { BundleDialog } from "./ResourceBundles.tsx";

type Search =
  | { kind: "loading" | "dirty" }
  | Exclude<BundleReference, { kind: "found" }>
  | (Extract<BundleReference, { kind: "found" }> & {
      source: JavaBundleSource;
    });

const title = tr("翻訳の定義を探す", "Find translation definitions");

function message(view: Exclude<Search, { kind: "found" }>) {
  return {
    loading: tr(
      "Java のキー参照を確認しています…",
      "Checking the Java key reference…",
    ),
    dirty: tr(
      "Java ファイルを保存してから探してください。",
      "Save the Java file before searching.",
    ),
    none: tr(
      "ResourceBundle の getString に渡すキー文字列にカーソルを置いてください。",
      "Place the cursor on the key string passed to ResourceBundle.getString.",
    ),
    syntax: tr(
      "Java の構文エラーを直してください。",
      "Fix the Java syntax errors.",
    ),
    jdk: tr(
      "JDK 17 以降の java を PATH に追加してください。",
      "Add Java from JDK 17 or later to PATH.",
    ),
    layout: tr(
      "src/main/java または src/test/java にある Java ファイルを開いてください。",
      "Open a Java file under src/main/java or src/test/java.",
    ),
    "base-name": tr(
      "バンドル名をファイルパスに変換できません。",
      "The bundle name cannot be mapped to a file path.",
    ),
    limit: tr(
      "解析できる Java ファイルは 512 KiB までです。",
      "Java analysis supports files up to 512 KiB.",
    ),
    changed: tr(
      "保存済みの Java ファイルが変わりました。変更を再読み込みしてから探してください。",
      "The saved Java file changed. Refresh changes and search again.",
    ),
    cancelled: tr("検索を中止しました。", "Search cancelled."),
    unreadable: tr(
      "Java ファイルを解析できませんでした。",
      "Could not analyze the Java file.",
    ),
    busy: tr(
      "別の Java の翻訳参照を解析しています。",
      "Another Java translation reference is being checked.",
    ),
  }[view.kind];
}

export function JavaBundleReference({
  session,
  path,
  saved,
  dirty,
  pane,
  openLocation,
}: {
  session: string;
  path: string;
  saved: string;
  dirty: boolean;
  pane: RefObject<editor.IStandaloneCodeEditor | null>;
  openLocation: OpenEditorLocation;
}) {
  const [view, setView] = useState<Search>();
  const pending = useRef<AbortController | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  function close() {
    pending.current?.abort();
    setView(undefined);
    trigger.current?.focus();
  }
  useLayoutEffect(() => () => pending.current?.abort(), []);

  async function find() {
    const position = pane.current?.getPosition();
    if (!position) return;
    if (dirty) {
      setView({ kind: "dirty" });
      return;
    }
    const request = new AbortController();
    pending.current = request;
    setView({ kind: "loading" });
    const requestId = crypto.randomUUID();
    function cancel() {
      void call("cancelJavaBundleReference", session, requestId).catch(
        () => {},
      );
    }
    try {
      const version = await textVersion(saved);
      if (request.signal.aborted) return;
      const source = {
        path,
        version,
        line: position.lineNumber,
        column: position.column,
      };
      request.signal.addEventListener("abort", cancel, { once: true });
      const result = await call(
        "javaBundleReference",
        session,
        source,
        requestId,
      );
      if (request.signal.aborted) return;
      setView(result.kind === "found" ? { ...result, source } : result);
    } catch {
      if (!request.signal.aborted) setView({ kind: "unreadable" });
    } finally {
      request.signal.removeEventListener("abort", cancel);
    }
  }

  return (
    <>
      <button
        className={editorAction}
        type="button"
        ref={trigger}
        aria-haspopup="dialog"
        onClick={() => void find()}
      >
        {title}
      </button>
      {view?.kind === "found" ? (
        <BundleDialog
          session={session}
          path={view.basePath}
          reference={{
            key: view.key,
            resourceRoot: view.resourceRoot,
            sourceFile: { path, version: view.source.version },
          }}
          openLocation={(location, signal, report) =>
            openLocation(location, undefined, signal, report)
          }
          close={close}
        />
      ) : (
        view && (
          <Modal title={title} close={close}>
            <section className="dialog flex w-[min(460px,calc(100vw-1.5rem))] flex-col gap-3 p-4 whitespace-normal">
              <h2 className="m-0 text-base font-semibold">{title}</h2>
              <output>{message(view)}</output>
              <button
                className={`${editorAction} self-end`}
                type="button"
                onClick={close}
              >
                {tr("完了", "Done")}
              </button>
            </section>
          </Modal>
        )
      )}
    </>
  );
}
