import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import type { nextRoutes } from "../../../src/modules/nextRoutes/routes.ts";
import { call } from "../../shared/bridge.ts";
import { ja, tr } from "../../shared/ja.ts";

type Results = Awaited<ReturnType<typeof nextRoutes>>;

export function NextRoutes({
  session,
  scope,
  open,
  close,
}: {
  session: string;
  scope: string;
  close: () => void;
  open: (
    location: WorktreeLocation,
    signal: AbortSignal,
    report: (message: string) => void,
  ) => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Results>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const pendingOpen = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => pendingOpen.current?.abort(), []);
  useEffect(() => {
    const request = new AbortController();
    const requestId = crypto.randomUUID();
    let pending = true;
    void call("nextRoutes", session, requestId).then(
      (value) => {
        pending = false;
        if (!request.signal.aborted) setResult(value);
      },
      () => {
        pending = false;
        if (!request.signal.aborted) setLoadFailed(true);
      },
    );
    return () => {
      request.abort();
      if (pending)
        void call("cancelNextRoutes", session, requestId).catch(() => {});
    };
  }, [session, revision]);

  async function openRoute(location: WorktreeLocation) {
    if (pendingOpen.current) return;
    const request = new AbortController();
    pendingOpen.current = request;
    setOpening(true);
    setError("");
    try {
      await open(location, request.signal, (message) => {
        if (!request.signal.aborted) setError(message);
      });
    } finally {
      pendingOpen.current = undefined;
      if (!request.signal.aborted) setOpening(false);
    }
  }

  const needle = query.trim().toLowerCase();
  const routes = result?.routes.filter(({ pattern, location }) =>
    [pattern, location.path].some((label) =>
      label.toLowerCase().includes(needle),
    ),
  );
  const loading = !result && !loadFailed;
  return (
    <section className="palette max-w-[680px]">
      <header className="flex items-center justify-between gap-3 border-b border-grove-line px-4 py-2">
        <h3 className="m-0 text-sm font-medium">
          {ja("Open Next.js file routes")}
        </h3>
        <button type="button" onClick={close}>
          {tr("閉じる", "Close")}
        </button>
      </header>
      <div className="px-4 pt-3 text-sm text-grove-dim">
        <p className="m-0 wrap-anywhere">{scope}</p>
        <p className="my-2">
          {tr(
            "App Router の既定のファイル規約に基づく候補です。",
            "Candidates use the default App Router file conventions.",
          )}
        </p>
      </div>
      <div className="flex items-center gap-2 border-b border-grove-line px-4 pb-3">
        <input
          className="min-w-0 flex-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-grove-green"
          aria-label={tr("ルートやパスを絞り込む", "Filter routes or paths")}
          placeholder={tr("例 /orders", "Example /orders")}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <button
          type="button"
          disabled={loading || opening}
          onClick={() => {
            setResult(undefined);
            setLoadFailed(false);
            setError("");
            setRevision((current) => current + 1);
          }}
        >
          {tr("再読み込み", "Refresh")}
        </button>
      </div>
      {(loadFailed || error) && (
        <p role="alert" className="m-0 px-4 py-3 text-sm text-[#ffd7ce]">
          {error ||
            tr(
              "候補を読み込めませんでした。作業ツリーを確認して再読み込みしてください。",
              "Could not load candidates. Check the worktree and refresh.",
            )}
        </p>
      )}
      {loading && (
        <output className="block px-4 py-3 text-sm text-grove-dim">
          {tr("候補を読み込み中…", "Loading candidates…")}
        </output>
      )}
      {result?.incomplete && (
        <output className="block px-4 py-2 text-sm text-grove-dim">
          {tr(
            "上限に達したか読み込めないファイルがあり、表示は一部です。",
            "Some candidates are unavailable because of scan limits or unreadable files.",
          )}
        </output>
      )}
      {routes &&
        (routes.length ? (
          <ul
            className="results m-0 max-h-[45vh] list-none overflow-y-auto"
            aria-busy={opening}
          >
            {routes.map(({ kind, pattern, location }) => (
              <li key={location.path}>
                <button
                  type="button"
                  aria-disabled={opening || undefined}
                  className="items-start gap-3 text-left"
                  onClick={() => void openRoute(location)}
                >
                  <span className="min-w-0 flex-1 wrap-anywhere font-mono whitespace-normal">
                    <span className="block">{pattern}</span>
                    <small className="block text-grove-dim">
                      {location.path}
                    </small>
                  </span>
                  <small className="shrink-0 text-grove-dim">{kind}</small>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <output className="block px-4 py-3 text-sm text-grove-dim">
            {tr(
              "一致するファイルルートがありません。",
              "No matching file routes.",
            )}
          </output>
        ))}
    </section>
  );
}
