import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import type { GradleCatalogResult } from "../../../src/modules/gradleCatalog/navigation.ts";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import { call } from "../../shared/bridge.ts";
import { Code } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import {
  editorAction,
  editorError,
  editorLocationRow,
  editorPanel,
} from "./editorStyles.ts";
import { textVersion } from "./textVersion.ts";

export function useGradleCatalog(
  session: string,
  path: string,
  source: string,
  enabled: boolean,
  dirty: boolean,
  pane: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const context = useMemo(
    () => ({ session, path, source, enabled, dirty }),
    [session, path, source, enabled, dirty],
  );
  const pending = useRef<AbortController | undefined>(undefined);
  const region = useRef<HTMLElement>(null);
  const primaryButton = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState<{
    context: typeof context;
    result?: GradleCatalogResult;
    error?: string;
  }>();
  const shown = search?.context === context ? search : undefined;
  const result = shown?.result;
  const stage = shown ? (result?.kind ?? "loading") : undefined;
  const title = tr("Gradle カタログを探す", "Find in Gradle catalog");

  const close = useCallback(() => {
    pending.current?.abort();
    setSearch(undefined);
    pane.current?.focus();
  }, [pane]);
  useLayoutEffect(() => () => pending.current?.abort(), [context]);
  useLayoutEffect(() => {
    const panel = region.current;
    if (!panel) return;
    if (stage === "loading") panel.focus();
    if (stage === "found" && document.activeElement === panel)
      primaryButton.current?.focus();
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || isCompositionKey(event)) return;
      event.stopPropagation();
      close();
    }
    panel.addEventListener("keydown", escape);
    return () => panel.removeEventListener("keydown", escape);
  }, [close, stage]);

  async function find() {
    const editor = pane.current;
    const position = editor?.getPosition();
    if (
      !editor ||
      !position ||
      editor.getDomNode()?.closest("[data-editor-composing]")
    )
      return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setSearch({ context });
    try {
      const version = await textVersion(source);
      if (request.signal.aborted) return;
      const result = await call(
        "gradleCatalog",
        session,
        path,
        version,
        position.lineNumber,
        position.column,
      );
      if (!request.signal.aborted) setSearch({ context, result });
    } catch {
      if (!request.signal.aborted)
        setSearch({ context, result: { kind: "unreadable" } });
    }
  }

  async function open(location: WorktreeLocation) {
    const request = pending.current;
    if (!request || request.signal.aborted || location.session !== session)
      return;
    const report = (error: string) => {
      if (!request.signal.aborted)
        setSearch((current) =>
          current?.context === context ? { ...current, error } : current,
        );
    };
    try {
      if (
        (await openLocation(location, undefined, request.signal, report)) &&
        !request.signal.aborted
      )
        setSearch(undefined);
    } catch {
      report(
        tr(
          "カタログの宣言行を確認できませんでした。",
          "Could not verify the catalog declaration.",
        ),
      );
    }
  }

  if (!enabled || !/(?:^|\/)build\.gradle(?:\.kts)?$/.test(path)) return {};
  const messages = {
    noReference: tr(
      "ビルドスクリプト内の libs. で始まるライブラリ、プラグイン、バンドルの別名にカーソルを置いてください。",
      "Place the cursor in a library, plugin, or bundle alias starting with libs. in the build script.",
    ),
    stale: tr(
      "ビルドスクリプトが変わりました。「変更を再読み込み」を押してから探し直してください。",
      "The build script changed. Refresh changes and search again.",
    ),
    unknownBuild: tr(
      "このスクリプトのビルドを作業ツリー内の settings.gradle または settings.gradle.kts で確認できませんでした。",
      "Could not identify the script’s build from settings.gradle or settings.gradle.kts in this working tree.",
    ),
    customCatalog: tr(
      "ビルド設定でカタログの拡張名を指定しています。libs に対応する既定カタログを確認できませんでした。",
      "The build settings specify a catalog extension name. Could not verify the default catalog for libs.",
    ),
    missingCatalog: tr(
      "既定のカタログがありません。",
      "The default catalog is missing.",
    ),
    unreadable: tr(
      "ビルドスクリプトかカタログを読み込めませんでした。",
      "Could not read the build script or catalog.",
    ),
    invalidCatalog: tr(
      "カタログの TOML を解析できませんでした。",
      "Could not parse the catalog TOML.",
    ),
    missingAlias: tr(
      "カタログに別名が見つかりませんでした。",
      "No matching catalog alias was found.",
    ),
    ambiguousAlias: tr(
      "同じ別名に一致する宣言が複数あります。",
      "Multiple declarations match this alias.",
    ),
    unsupportedAlias: tr(
      "別名の宣言の位置を確認できませんでした。",
      "Could not verify the alias declaration.",
    ),
  };
  const declarationLabels = {
    libraries: tr("ライブラリ宣言を開く", "Open library declaration"),
    plugins: tr("プラグイン宣言を開く", "Open plugin declaration"),
    bundles: tr("バンドル宣言を開く", "Open bundle declaration"),
  };
  const versionMessages = {
    missing: tr(
      "版キーの宣言がありません。",
      "No declaration was found for this version key.",
    ),
    ambiguous: tr(
      "版キーに一致する宣言が複数あります。",
      "Multiple declarations match this version key.",
    ),
    unsupported: tr(
      "版キーの宣言を確認できませんでした。",
      "Could not verify the version key declaration.",
    ),
  };

  function declarationButton(
    label: string,
    key: string,
    location: WorktreeLocation,
    primary = false,
  ) {
    return (
      <button
        ref={primary ? primaryButton : undefined}
        type="button"
        className={`${editorLocationRow} focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-grove-green`}
        onClick={() => void open(location)}
      >
        {label} <code>{key}</code>{" "}
        <span className="block text-grove-dim">
          {location.path}:{location.line}:{location.column}
        </span>
      </button>
    );
  }

  return {
    toolbar: (
      <button
        type="button"
        className={editorAction}
        aria-label={title}
        aria-expanded={!!shown}
        title={
          dirty
            ? tr(
                "カタログを探すにはファイルを保存してください。",
                "Save the file before searching the catalog.",
              )
            : title
        }
        disabled={dirty}
        onClick={shown ? close : () => void find()}
      >
        <Code size={14} aria-hidden="true" />
        <span data-file-action-label className="@max-[640px]:sr-only">
          {title}
        </span>
      </button>
    ),
    panel: shown && (
      <section
        ref={region}
        aria-label={title}
        aria-busy={stage === "loading"}
        className={editorPanel}
        tabIndex={-1}
      >
        <p>
          {tr(
            "既定の TOML を検索します。Gradle での参照解決や採用版は確認していません。",
            "Searches the default TOML. Gradle’s reference resolution and selected version are unverified.",
          )}
        </p>
        <div aria-live="polite">
          {!result ? (
            <output>
              {tr("カタログを探しています…", "Searching the catalog…")}
            </output>
          ) : result.kind === "found" ? (
            <>
              {declarationButton(
                declarationLabels[result.section],
                result.declaration.key,
                result.declaration.location,
                true,
              )}
              {result.version?.kind === "found"
                ? declarationButton(
                    tr("版キーの宣言を開く", "Open version key declaration"),
                    result.version.key,
                    result.version.location,
                  )
                : result.version && (
                    <p>
                      <code>
                        version.ref
                        {result.version.key ? ` = ${result.version.key}` : ""}
                      </code>{" "}
                      {versionMessages[result.version.kind]}
                    </p>
                  )}
            </>
          ) : (
            <p>
              {result.path && (
                <>
                  <code>{result.path}</code>{" "}
                </>
              )}
              {messages[result.kind]}
            </p>
          )}
          {shown.error && (
            <p role="alert" className={editorError}>
              {shown.error}
            </p>
          )}
        </div>
        <div className="bar justify-end">
          <button type="button" className={editorAction} onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
      </section>
    ),
  };
}
