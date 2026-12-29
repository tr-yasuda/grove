import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  DependencyTypeError,
  DependencyTypeResult,
} from "../../../src/modules/editor/dependencyTypeContract.ts";
import { call } from "../../shared/bridge.ts";
import { Code } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";

const MAX_LOOKUP_SOURCE_CODE_UNITS = 1024 * 1024;
const title = tr("依存の型宣言", "Dependency type declaration");
const messages: Record<DependencyTypeError, string> = {
  busy: tr(
    "この作業ツリーの型宣言を検索中です。完了してから調べてください。",
    "A declaration lookup is already running for this worktree.",
  ),
  packageBoundary: tr(
    "宣言ファイルが依存パッケージの範囲外にあります。",
    "The declaration is outside its dependency package.",
  ),
  selection: tr(
    "import のモジュール名にカーソルを置いてください。",
    "Place the cursor on an imported module name.",
  ),
  scope: tr(
    "作業ツリー内の許可範囲を超える候補があるため、検索を止めました。",
    "The lookup reached a candidate outside the permitted worktree paths.",
  ),
  unreadable: tr(
    "候補のファイルを安全に読み込めませんでした。",
    "Grove could not safely read a lookup candidate.",
  ),
  hardlink: tr(
    "候補がハードリンクです。pnpm では copy または clone-or-copy で配置した依存を使ってください。",
    "A candidate is hard-linked. With pnpm, install dependencies using copy or clone-or-copy.",
  ),
  timeout: tr(
    "型宣言の検索が時間切れになりました。",
    "The declaration lookup timed out.",
  ),
  changed: tr(
    "対象が変わりました。もう一度調べてください。",
    "The target changed. Inspect it again.",
  ),
  limit: tr(
    "型宣言の検索または読み込みが上限を超えました。",
    "The lookup exceeded the search or file size limit.",
  ),
  configuration: tr(
    "TypeScript の設定を読み取れませんでした。",
    "Grove could not apply the TypeScript configuration.",
  ),
  unresolved: tr(
    "型宣言を解決できませんでした。依存の導入状況と公開されているパスを確認してください。",
    "No declaration was resolved. Check the installed dependency and its exported paths.",
  ),
  local: tr(
    "このモジュールは依存パッケージの型宣言に解決されません。",
    "This module does not resolve to a dependency declaration.",
  ),
  noDeclaration: tr(
    "モジュールは解決できましたが、型宣言ファイルは見つかりませんでした。",
    "The module resolved without a declaration file.",
  ),
};

type View = DependencyTypeResult | { status: "loading" };

export function useDependencyTypes(
  session: string,
  path: string,
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>,
  disabled: boolean,
) {
  const scope = useMemo(() => ({ session, path }), [session, path]);
  const [state, setState] = useState<{ scope: typeof scope; view: View }>();
  const view = state?.scope === scope ? state.view : undefined;
  const active = useRef<{ dispose(): void } | undefined>(undefined);
  const panelId = useId();
  const panel = useRef<HTMLElement>(null);
  const focusPanel = useRef(false);

  useLayoutEffect(
    () => () => {
      active.current?.dispose();
      active.current = undefined;
    },
    [scope],
  );

  const close = useCallback(() => {
    active.current?.dispose();
    active.current = undefined;
    setState(undefined);
    editorRef.current?.focus();
  }, [editorRef]);

  useLayoutEffect(() => {
    const section = panel.current;
    if (!view || !section) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      close();
    }
    section.addEventListener("keydown", dismiss);
    if (focusPanel.current) {
      section.focus();
      focusPanel.current = false;
    }
    return () => section.removeEventListener("keydown", dismiss);
  }, [view, close]);

  async function inspect() {
    const pane = editorRef.current;
    const model = pane?.getModel();
    const position = pane?.getPosition();
    if (!pane || !model || !position || disabled) return;
    const publish = (view: View) => setState({ scope, view });
    active.current?.dispose();
    active.current = undefined;
    focusPanel.current = true;
    if (model.getValueLength() > MAX_LOOKUP_SOURCE_CODE_UNITS) {
      publish({ status: "limit" });
      return;
    }
    const version = model.getVersionId();
    const change = model.onDidChangeContent(() => {
      change.dispose();
      active.current = undefined;
      publish({ status: "changed" });
    });
    active.current = change;
    publish({ status: "loading" });

    let result: DependencyTypeResult;
    try {
      result = await call("dependencyType", session, path, {
        source: model.getValue(),
        offset: model.getOffsetAt(position),
      });
    } catch {
      result = { status: "unreadable" };
    }
    if (active.current !== change) return;
    if (
      pane.getModel() !== model ||
      model.isDisposed() ||
      model.getVersionId() !== version
    ) {
      change.dispose();
      active.current = undefined;
      publish({ status: "changed" });
      return;
    }
    publish(result);
  }

  return {
    toolbar: (
      <button
        type="button"
        title={title}
        aria-label={title}
        aria-expanded={!!view}
        aria-controls={view ? panelId : undefined}
        className={editorAction}
        disabled={disabled || view?.status === "loading"}
        onClick={() => void inspect()}
      >
        <Code size={14} aria-hidden="true" />
        <span data-file-action-label className="@max-[540px]:sr-only">
          {tr("型宣言", "Type declaration")}
        </span>
      </button>
    ),
    panel: view && (
      <section
        aria-label={title}
        id={panelId}
        ref={panel}
        tabIndex={-1}
        className={editorPanel}
      >
        <header className="mb-2 flex items-center justify-between gap-2">
          <h3 className="font-semibold text-[#d7dfdb]">{title}</h3>
          <button type="button" className={editorAction} onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        {view.status === "found" ? (
          <Declaration view={view} />
        ) : (
          <output className="block">
            {view.status === "loading"
              ? tr("型宣言を探しています。", "Looking up the declaration.")
              : messages[view.status]}
          </output>
        )}
      </section>
    ),
  };
}

function Declaration({
  view,
}: {
  view: Extract<DependencyTypeResult, { status: "found" }>;
}) {
  return (
    <>
      <output className="sr-only">
        {tr("型宣言を表示しました。", "The declaration is available.")}
      </output>
      <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1">
        <dt>{tr("モジュール", "Module")}</dt>
        <dd className="m-0 font-mono">
          {view.specifier}
          {view.mode && ` (${view.mode})`}
        </dd>
        <dt>{tr("型の提供元", "Type provider")}</dt>
        <dd className="m-0 font-mono">
          {view.provider
            ? `${view.provider.name}@${view.provider.version}`
            : tr("版を確認できません", "Version unavailable")}
        </dd>
        <dt>{tr("内蔵 TypeScript", "Bundled TypeScript")}</dt>
        <dd className="m-0 font-mono">{view.compilerVersion}</dd>
        <dt>{tr("設定", "Configuration")}</dt>
        <dd className="m-0 font-mono">
          {view.configPath ?? tr("推定 (NodeNext)", "Inferred (NodeNext)")}
        </dd>
        <dt>{tr("宣言ファイル", "Declaration file")}</dt>
        <dd className="m-0 font-mono">{view.declarationPath}</dd>
      </dl>
      <pre
        aria-label={tr(
          "読み取り専用の宣言本文",
          "Read-only declaration source",
        )}
        className="mt-2 whitespace-pre-wrap break-all rounded border border-grove-line bg-[#121514] p-2 text-[#d7dfdb]"
      >
        <code>{view.content}</code>
      </pre>
    </>
  );
}
