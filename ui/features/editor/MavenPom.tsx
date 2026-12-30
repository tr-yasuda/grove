import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import type {
  MavenPomDeclaration,
  MavenPomResult,
} from "../../../src/modules/mavenPom/navigation.ts";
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

function declarationLabel(declaration: MavenPomDeclaration) {
  switch (declaration.kind) {
    case "parent":
      return tr("親 POM を開く", "Open parent POM");
    case "property":
      return tr("プロパティ宣言を開く", "Open property declaration");
    case "profile":
      return tr("profile 内の宣言を開く", "Open declaration in profile");
  }
}

export function useMavenPom(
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
  const firstDeclaration = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState<{
    context: typeof context;
    result?: MavenPomResult;
    error?: string;
  }>();
  const shown = search?.context === context ? search : undefined;
  const result = shown?.result;
  const stage = shown ? (result?.kind ?? "loading") : undefined;
  const title = tr("Maven の宣言を探す", "Find Maven declaration");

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
      firstDeclaration.current?.focus();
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
        "mavenPom",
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
          "POM の宣言を確認できませんでした。",
          "Could not verify the POM declaration.",
        ),
      );
    }
  }

  if (!enabled || !/(?:^|\/)pom\.xml$/.test(path)) return {};
  const messages = {
    noReference: tr(
      "pom.xml の <parent> または ${プロパティ名} にカーソルを置いてください。",
      "Place the cursor on <parent> or ${property.name} in pom.xml.",
    ),
    stale: tr(
      "pom.xml が変わりました。「変更を再読み込み」を押してから探し直してください。",
      "pom.xml changed. Refresh changes and search again.",
    ),
    unreadable: tr("POM を読み込めませんでした。", "Could not read the POM."),
    invalidPom: tr(
      "POM の XML を解析できませんでした。",
      "Could not parse the POM XML.",
    ),
    unsupportedModel: tr(
      "Maven 3 の UTF-8 POM として確認できませんでした。",
      "Could not verify a UTF-8 Maven 3 POM.",
    ),
    doctype: tr(
      "DOCTYPE を含む POM は解析できません。",
      "POMs containing a DOCTYPE cannot be parsed.",
    ),
    duplicate: tr(
      "POM に重複した宣言があります。",
      "The POM contains duplicate declarations.",
    ),
    cycle: tr(
      "親 POM の参照が循環しています。",
      "The parent POMs form a cycle.",
    ),
    tooMany: tr(
      "親 POM または同名宣言が検索上限を超えています。",
      "The number of parent POMs or matching declarations exceeds the search limit.",
    ),
    modelExpression: tr(
      "Maven のモデル式と同じ名前です。",
      "This name also identifies a Maven model expression.",
    ),
    missingProperty: tr(
      "確認できた POM に同名のプロパティ宣言はありません。",
      "No matching property declaration was found in the verified POMs.",
    ),
    parentDisabled: tr(
      "空の relativePath によりローカルの親 POM の検索が無効です。",
      "An empty relativePath disables local parent POM lookup.",
    ),
    parentOutside: tr(
      "親 POM のパスが作業ツリーの外を指しています。",
      "The parent POM path points outside the working tree.",
    ),
    parentUnavailable: tr(
      "親 POM のパスに作業ツリー内の通常ファイルを確認できませんでした。",
      "Could not verify a regular parent POM file in the working tree.",
    ),
    unverifiedParent: tr(
      "親 POM の groupId、artifactId、version、または packaging を照合できませんでした。式やバージョン範囲は解決できません。",
      "Could not verify the parent POM’s groupId, artifactId, version, or packaging. Expressions and version ranges are not resolved.",
    ),
  };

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
                "Maven の宣言を探すにはファイルを保存してください。",
                "Save the file before looking for a Maven declaration.",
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
        <div aria-live="polite">
          {!result ? (
            <output>
              {tr("宣言を探しています…", "Looking for declarations…")}
            </output>
          ) : result.kind === "found" ? (
            <>
              {result.declarations[0]?.kind !== "parent" && (
                <p>
                  {tr(
                    "POM に書かれた宣言を表示します。実効値や profile の有効状態は確認していません。",
                    "Shows declarations in POM files. Effective values and profile activation are unverified.",
                  )}
                </p>
              )}
              {result.declarations.map((declaration, index) => {
                const { path, line, column } = declaration.location;
                return (
                  <button
                    key={JSON.stringify([path, line, column])}
                    ref={index === 0 ? firstDeclaration : undefined}
                    type="button"
                    className={editorLocationRow}
                    onClick={() => void open(declaration.location)}
                  >
                    {declarationLabel(declaration)}{" "}
                    {declaration.kind === "profile" && (
                      <code>{declaration.profile}</code>
                    )}{" "}
                    <code>{declaration.name}</code>
                    <span className="block wrap-anywhere text-grove-dim">
                      {path}:{line}:{column}
                    </span>
                  </button>
                );
              })}
              {result.boundary && <p>{messages[result.boundary]}</p>}
            </>
          ) : (
            <p>{messages[result.kind]}</p>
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
