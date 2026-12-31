import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import type {
  CallHierarchyNode,
  CallHierarchyQuery,
  CallHierarchyResult,
  Position,
  Snapshot,
} from "../../../src/modules/lsp/contracts.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import {
  CallHierarchyMessage,
  CallHierarchyTree,
  siteLocation,
  type CallBranch,
  type CallDirection,
  type CallSite,
  type SelectedCallSite,
} from "./CallHierarchyTree.tsx";
import { editorAction } from "./editorStyles.ts";

export type HierarchyOrigin = {
  model: editor.ITextModel;
  snapshot: Snapshot;
  position: Position;
};

type PendingQuery = { token: string; branch?: string };
type Cancelled = { kind: "cancelled" };

export function hierarchyTitle() {
  return tr("呼び出し階層", "Call hierarchy");
}

export function CallHierarchy({
  session,
  connection,
  origin,
  readOrigin,
  pane,
  saved,
  openLocation,
  close,
}: {
  session: string;
  connection: string;
  origin: HierarchyOrigin;
  readOrigin: () => HierarchyOrigin | undefined;
  pane: RefObject<editor.IStandaloneCodeEditor | null>;
  saved: boolean;
  openLocation: OpenEditorLocation;
  close: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const opening = useRef<AbortController>(undefined);
  const active = useRef<PendingQuery>(undefined);
  const [source, setSource] = useState(origin);
  const [pending, setPending] = useState<PendingQuery>();
  const [roots, setRoots] = useState<CallHierarchyResult | Cancelled>();
  const [direction, setDirection] = useState<CallDirection>("incoming");
  const [branches, setBranches] = useState(new Map<string, CallBranch>());
  const [selected, setSelected] = useState<SelectedCallSite>();
  const [navigating, setNavigating] = useState(false);
  const [failure, setFailure] = useState("");

  function current(document = source) {
    return (
      pane.current?.getModel() === document.model &&
      !document.model.isDisposed() &&
      document.model.getVersionId() === document.snapshot.version
    );
  }

  function cancelQuery() {
    const request = active.current;
    active.current = undefined;
    if (request)
      void call(
        "languageServerCancelQuery",
        session,
        connection,
        request.token,
      ).catch(() => {});
    return request;
  }

  function clearPreview() {
    opening.current?.abort();
    opening.current = undefined;
    setNavigating(false);
    setFailure("");
    setSelected(undefined);
  }

  function invalidate() {
    cancelQuery();
    setPending(undefined);
    setBranches(new Map());
    clearPreview();
    if (panel.current?.contains(globalThis.document.activeElement))
      panel.current.focus();
    setRoots({ kind: "stale" });
  }

  async function query(
    document: HierarchyOrigin,
    operation: CallHierarchyQuery,
    accept: (answer: CallHierarchyResult) => void,
    branch?: string,
  ) {
    if (active.current || !current(document) || pane.current?.inComposition)
      return;
    const request = { token: crypto.randomUUID(), branch };
    active.current = request;
    setPending(request);
    const answer = await call(
      "languageServerCallHierarchy",
      session,
      connection,
      document.snapshot,
      operation,
      request.token,
    ).catch(() => ({ kind: "failed" as const }));
    if (active.current !== request) return;
    active.current = undefined;
    setPending(undefined);
    if (!current(document) || answer.kind === "stale") invalidate();
    else accept(answer);
  }

  function prepare(document: HierarchyOrigin) {
    return query(
      document,
      { kind: "prepare", position: document.position },
      setRoots,
    );
  }

  const begin = useEffectEvent(() => void prepare(origin));
  const dismiss = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key !== "Escape" ||
      isCompositionKey(event) ||
      pane.current?.inComposition
    )
      return;
    event.stopPropagation();
    close();
  });
  const cancelOnClose = useEffectEvent((section: HTMLElement | null) => {
    opening.current?.abort();
    cancelQuery();
    if (section?.contains(globalThis.document.activeElement))
      pane.current?.focus();
  });
  useLayoutEffect(() => {
    let mounted = true;
    const section = panel.current;
    section?.focus();
    section?.addEventListener("keydown", dismiss);
    // React can replay this effect before showing the panel.
    queueMicrotask(() => {
      if (mounted) begin();
    });
    return () => {
      mounted = false;
      section?.removeEventListener("keydown", dismiss);
      cancelOnClose(section);
    };
  }, []);

  const originChanged = useEffectEvent(invalidate);
  useLayoutEffect(() => {
    const text = source.model.onDidChangeContent(originChanged);
    const model = pane.current?.onDidChangeModel(originChanged);
    return () => {
      text.dispose();
      model?.dispose();
    };
  }, [pane, source]);

  function cancelPending() {
    const request = cancelQuery();
    if (!request) return;
    setPending(undefined);
    if (request.branch === undefined) setRoots({ kind: "cancelled" });
    else {
      const key = request.branch;
      setBranches((previous) => {
        const next = new Map(previous);
        next.delete(key);
        return next;
      });
    }
  }

  function toggle(branch: string, node: CallHierarchyNode) {
    if (!current() || pane.current?.inComposition) return;
    const existing = branches.get(branch);
    const update = (value: CallBranch) =>
      setBranches((previous) => new Map(previous).set(branch, value));
    if (existing?.expanded) {
      const requestedBranch = active.current?.branch;
      if (
        requestedBranch === branch ||
        requestedBranch?.startsWith(`${branch}/`)
      )
        cancelPending();
      update({ ...existing, expanded: false });
      if (selected?.branch.startsWith(`${branch}/`)) clearPreview();
      return;
    }
    if (existing?.answer?.kind === "calls") {
      update({ ...existing, expanded: true });
      return;
    }
    if (active.current) return;
    update({ expanded: true });
    void query(
      source,
      { kind: direction, id: node.id },
      (answer) => update({ expanded: true, answer }),
      branch,
    );
  }

  function changeDirection(next: CallDirection) {
    if (next === direction || pane.current?.inComposition) return;
    cancelPending();
    clearPreview();
    setDirection(next);
  }

  function refresh() {
    if (active.current || pane.current?.inComposition) return;
    clearPreview();
    setBranches(new Map());
    const fresh = readOrigin();
    if (!fresh) return setRoots({ kind: "limit" });
    setSource(fresh);
    setRoots(undefined);
    void prepare(fresh);
  }

  async function openSite(site: CallSite) {
    const { path, range, version } = site.target;
    if (
      !saved ||
      !version ||
      opening.current ||
      !current() ||
      pane.current?.inComposition
    )
      return;
    const navigation = new AbortController();
    opening.current = navigation;
    setNavigating(true);
    setFailure("");
    const report = (message: string) => {
      if (!navigation.signal.aborted && current()) setFailure(message);
    };
    try {
      if (
        await openLocation(
          {
            session,
            path,
            line: range.start.line + 1,
            column: range.start.character + 1,
            version,
          },
          undefined,
          navigation.signal,
          report,
        )
      ) {
        if (!navigation.signal.aborted && current()) pane.current?.focus();
      }
    } catch {
      report(
        tr(
          "呼び出し箇所を開けませんでした。作業ツリーを確認し、呼び出し階層を更新してください。",
          "Could not open this call site. Check the worktree and refresh the call hierarchy.",
        ),
      );
    } finally {
      if (opening.current === navigation) {
        opening.current = undefined;
        setNavigating(false);
      }
    }
  }

  return (
    <section
      aria-label={hierarchyTitle()}
      className="my-2 min-w-0 rounded border border-grove-line bg-[#121514] p-2"
      ref={panel}
      tabIndex={-1}
    >
      <header className="flex flex-wrap items-center justify-between gap-x-2">
        <h2 className="m-0 text-inherit font-semibold text-[#c3d2cb]">
          {hierarchyTitle()}
        </h2>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            ref={refreshButton}
            className={editorAction}
            aria-disabled={!!pending}
            onClick={refresh}
          >
            {tr("更新", "Refresh")}
          </button>
          {pending && (
            <button
              type="button"
              className={editorAction}
              onClick={() => {
                cancelPending();
                refreshButton.current?.focus();
              }}
            >
              {tr("中止", "Cancel")}
            </button>
          )}
          <button type="button" className={editorAction} onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
      </header>
      {roots?.kind === "calls" ? (
        <>
          <fieldset
            className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0"
            aria-label={tr("呼び出し方向", "Call direction")}
          >
            <button
              type="button"
              className={`${editorAction} aria-pressed:bg-[#285244]`}
              aria-pressed={direction === "incoming"}
              onClick={() => changeDirection("incoming")}
            >
              {tr("呼び出し元", "Callers")}
            </button>
            <button
              type="button"
              className={`${editorAction} aria-pressed:bg-[#285244]`}
              aria-pressed={direction === "outgoing"}
              onClick={() => changeDirection("outgoing")}
            >
              {tr("呼び出し先", "Callees")}
            </button>
          </fieldset>
          <CallHierarchyMessage answer={roots} root />
          <CallHierarchyTree
            roots={roots}
            direction={direction}
            branches={branches}
            pendingBranch={pending?.branch}
            selected={selected}
            toggle={toggle}
            select={(branch, site) => {
              if (pane.current?.inComposition || !current()) return;
              clearPreview();
              setSelected({ branch, site });
            }}
            preview={
              selected && (
                <CallSitePreview
                  key={siteLocation(selected.site)}
                  site={selected.site}
                  saved={saved}
                  navigating={navigating}
                  failure={failure}
                  open={() => void openSite(selected.site)}
                />
              )
            }
          />
        </>
      ) : roots?.kind === "cancelled" ? (
        <output>
          {tr(
            "照会を中止しました。更新すると再検索します。",
            "Request cancelled. Refresh to search again.",
          )}
        </output>
      ) : (
        <CallHierarchyMessage answer={roots} root />
      )}
    </section>
  );
}

function CallSitePreview({
  site,
  saved,
  navigating,
  failure,
  open,
}: {
  site: CallSite;
  saved: boolean;
  navigating: boolean;
  failure: string;
  open: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const preview = panel.current;
    preview?.focus({ preventScroll: true });
    preview?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const highlight = preview?.querySelector("mark");
    const code = highlight?.closest("pre");
    if (
      highlight &&
      code &&
      highlight.offsetLeft + highlight.offsetWidth > code.clientWidth
    )
      code.scrollLeft = Math.max(
        0,
        highlight.offsetLeft - code.clientWidth / 4,
      );
  }, [site]);
  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={tr("呼び出し行のプレビュー", "Call line preview")}
      className="mb-1 min-w-0 rounded border border-grove-line p-2"
    >
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="font-mono wrap-anywhere">{siteLocation(site)}</span>
        <span>{tr("読み取り専用", "Read-only")}</span>
      </div>
      <pre className="relative my-1 overflow-x-auto">
        <code>
          {site.previewRange ? (
            <>
              {site.text.slice(0, site.previewRange.start)}
              <mark className="rounded bg-[#3c735d] text-[#eff7f2]">
                {site.text.slice(
                  site.previewRange.start,
                  site.previewRange.end,
                )}
              </mark>
              {site.text.slice(site.previewRange.end)}
            </>
          ) : (
            site.text
          )}
        </code>
      </pre>
      {!saved && (
        <p className="m-0">
          {tr(
            "現在のファイルを保存してから呼び出し箇所を開いてください。",
            "Save the current file before opening a call site.",
          )}
        </p>
      )}
      {saved && !site.target.version && (
        <p className="m-0">
          {tr(
            "移動先の版を確認できません。保存後に呼び出し階層を更新してください。",
            "The target version could not be verified. Save the file and refresh the call hierarchy.",
          )}
        </p>
      )}
      <button
        type="button"
        className={editorAction}
        disabled={!saved || !site.target.version}
        aria-disabled={navigating || undefined}
        onClick={open}
      >
        {tr("呼び出し箇所を開く", "Open call site")}
      </button>
      {failure && (
        <p className="my-1 text-[#ffaaa2]" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}
