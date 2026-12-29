import { restoreFileActionFocus } from "./FileActionBar.tsx";
import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";

const MAX_SAVED_SOURCE_CODE_UNITS = 512 * 1024;

type Search = Awaited<ReturnType<typeof call<"springKafkaTopics">>>;
type Candidate = Extract<Search, { kind: "topics" }>["candidates"][number];
type Result = Search | { kind: "loading" | "failed" | "unsaved" };
type Request = {
  model: editor.ITextModel;
  version: number;
  pending?: string;
  navigation?: AbortController;
};
type Panel = {
  session: string;
  path: string;
  source: string | undefined;
  result: Result;
};

export function useSpringKafkaTopics(
  session: string,
  path: string,
  enabled: boolean,
  savedSource: string | undefined,
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const [view, setView] = useState<Panel>();
  const [selected, setSelected] = useState(0);
  const [failure, setFailure] = useState("");
  const [opening, setOpening] = useState(false);
  const active = useRef<Request>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const title = tr("Kafka トピック", "Kafka topics");
  const offered =
    enabled &&
    /(?:^|\/)(?!(?:package|module)-info\.java$)[^/]+\.java$/u.test(path);
  const result =
    offered &&
    view?.session === session &&
    view.path === path &&
    view.source === savedSource
      ? view.result
      : undefined;
  const visible = result !== undefined;

  const cancel = useCallback(() => {
    const request = active.current;
    active.current = undefined;
    request?.navigation?.abort();
    if (request?.pending)
      void call("cancelSpringKafkaTopics", session, request.pending).catch(
        () => {},
      );
  }, [session]);

  const close = useCallback(
    (restoreFocus: boolean) => {
      cancel();
      setView(undefined);
      setOpening(false);
      if (restoreFocus) restoreFileActionFocus(opener.current);
    },
    [cancel],
  );

  useLayoutEffect(() => {
    const section = panel.current;
    if (!visible || !section) return;
    const pane = editorRef.current;
    const content = pane?.onDidChangeModelContent(() => close(false));
    const model = pane?.onDidChangeModel(() => close(false));

    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      close(true);
    }
    section.addEventListener("keydown", onEscape);
    section.focus();
    return () => {
      cancel();
      section.removeEventListener("keydown", onEscape);
      content?.dispose();
      model?.dispose();
    };
  }, [cancel, close, editorRef, path, visible]);

  function current(request: Request) {
    return (
      active.current === request &&
      editorRef.current?.getModel() === request.model &&
      request.model.getVersionId() === request.version
    );
  }

  async function search() {
    const pane = editorRef.current;
    const model = pane?.getModel();
    if (!model) return;
    cancel();
    setFailure("");
    setOpening(false);
    const show = (result: Result) =>
      setView({ session, path, source: savedSource, result });
    if (savedSource === undefined) {
      show({ kind: "unsaved" });
      return;
    }
    if (savedSource.length > MAX_SAVED_SOURCE_CODE_UNITS) {
      show({ kind: "tooLarge" });
      return;
    }
    const requestId = crypto.randomUUID();
    const request: Request = {
      model,
      version: model.getVersionId(),
      pending: requestId,
    };
    active.current = request;
    show({ kind: "loading" });
    try {
      const found = await call(
        "springKafkaTopics",
        session,
        path,
        requestId,
        savedSource,
      );
      if (!current(request)) return;
      const cursor = pane?.getPosition();
      setSelected(
        found.kind === "topics" && cursor
          ? closestOrigin(found.origins, cursor)
          : 0,
      );
      show(found);
    } catch {
      if (current(request)) show({ kind: "failed" });
    } finally {
      request.pending = undefined;
    }
  }

  async function go(candidate: Candidate) {
    const request = active.current;
    if (
      !request ||
      !current(request) ||
      request.navigation ||
      result?.kind !== "topics"
    )
      return;
    const navigation = new AbortController();
    request.navigation = navigation;
    setOpening(true);
    setFailure("");
    const report = (message: string) => {
      if (current(request) && !navigation.signal.aborted) setFailure(message);
    };
    try {
      const { path, line, column, version } = candidate;
      const opened = await openLocation(
        {
          session,
          path,
          line,
          column,
          version,
          javaSnapshot: result.javaSnapshot,
        },
        undefined,
        navigation.signal,
        report,
      );
      if (opened && current(request)) close(false);
    } catch {
      report(
        tr(
          "開けませんでした。Kafka トピックを再検索してください。",
          "Could not open the location. Search for Kafka topics again.",
        ),
      );
    } finally {
      request.navigation = undefined;
      if (current(request)) setOpening(false);
    }
  }

  if (!offered) return {};
  const origins = result?.kind === "topics" ? result.origins : [];
  const origin = origins[selected];
  const candidates =
    result?.kind === "topics" && origin?.topic
      ? result.candidates.filter(
          (row) =>
            row.direction !== origin.direction && row.topic === origin.topic,
        )
      : [];

  return {
    toolbar: (
      <button
        ref={opener}
        type="button"
        className={editorAction}
        title={title}
        aria-label={title}
        aria-expanded={visible}
        onClick={() => (visible ? close(true) : void search())}
      >
        <span data-file-action-abbreviation className="@min-[700px]:hidden">
          Kafka
        </span>
        <span data-file-action-label className="hidden @min-[700px]:inline">
          {title}
        </span>
      </button>
    ),
    panel: result && (
      <section
        ref={panel}
        tabIndex={-1}
        aria-label={title}
        className={editorPanel}
      >
        <div className="mb-1 flex flex-wrap items-end gap-2">
          {!!origins.length && (
            <label className="flex min-w-0 max-w-full flex-col gap-1">
              {tr(
                "このファイルの送受信",
                "Send and receive sites in this file",
              )}
              <select
                className="max-w-full rounded border border-grove-line bg-[#111715] px-2 py-1 text-[#d6e0db]"
                value={selected}
                disabled={opening}
                onChange={(event) => {
                  setSelected(Number(event.target.value));
                  setFailure("");
                }}
              >
                {origins.map((row, index) => (
                  <option key={index} value={index}>
                    {direction(row.direction)} ·{" "}
                    {row.topic ?? tr("トピック未解決", "Unresolved topic")}{" "}
                    {position(row)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className={editorAction}
            type="button"
            disabled={result.kind === "loading" || opening}
            onClick={() => void search()}
          >
            {tr("再検索", "Search again")}
          </button>
          <button
            className={editorAction}
            type="button"
            onClick={() => close(true)}
          >
            {tr("閉じる", "Close")}
          </button>
        </div>
        {result.kind !== "topics" ? (
          <output className="block">{message(result.kind)}</output>
        ) : (
          <>
            <p className="my-1 text-grove-dim">
              {tr(
                "Spring Kafka の API シグネチャとコード上のトピック名を照合します。依存ライブラリの版、接続先、実際の配送はこの画面では確認できません。",
                "Matches topic names in source using Spring Kafka API signatures. Dependency versions, broker connections, and delivery are unknown.",
              )}
            </p>
            {candidates.length ? (
              <ul className="list-none space-y-1 ps-0">
                {candidates.map((candidate, index) => (
                  <li key={index}>
                    <button
                      type="button"
                      className={`${editorAction} !block !h-auto min-h-[25px] max-w-full text-left whitespace-normal wrap-anywhere`}
                      aria-disabled={opening}
                      onClick={() => void go(candidate)}
                    >
                      {`${direction(candidate.direction)} · ${candidate.path}${position(candidate)}`}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <output className="block">
                {origin?.topic
                  ? tr(
                      "同じソースルートに相手側の候補が見つかりません。",
                      "No counterpart found in the same source root.",
                    )
                  : origin
                    ? tr(
                        "この箇所のトピック名をコードから確定できません。",
                        "The topic name at this site could not be determined.",
                      )
                    : tr(
                        "このファイルに確認できる Kafka の送受信箇所がありません。",
                        "No Kafka send or receive sites could be identified in this file.",
                      )}
              </output>
            )}
          </>
        )}
        {failure && (
          <p role="alert" className={editorError}>
            {failure}
          </p>
        )}
      </section>
    ),
  };
}

function closestOrigin(
  origins: readonly Candidate[],
  cursor: { lineNumber: number; column: number },
) {
  let closest = 0;
  for (const [index, origin] of origins.entries()) {
    const prior = origins[closest];
    const rowDistance = Math.abs(origin.line - cursor.lineNumber);
    const priorDistance = Math.abs(prior.line - cursor.lineNumber);
    if (
      rowDistance < priorDistance ||
      (rowDistance === priorDistance &&
        Math.abs(origin.column - cursor.column) <
          Math.abs(prior.column - cursor.column))
    )
      closest = index;
  }
  return closest;
}

function direction(value: Candidate["direction"]) {
  return value === "send" ? tr("送信", "Send") : tr("受信", "Receive");
}

function position({ line, column }: Pick<Candidate, "line" | "column">) {
  return tr(`（${line} 行 ${column} 列）`, ` (line ${line}, column ${column})`);
}

function message(kind: Exclude<Result["kind"], "topics">) {
  switch (kind) {
    case "loading":
      return tr("Kafka トピックを調べています…", "Searching for Kafka topics…");
    case "unsaved":
      return tr(
        "このファイルを保存してから検索してください。",
        "Save this file before searching.",
      );
    case "sourceChanged":
      return tr(
        "ファイルの保存版が変わりました。「変更を再読み込み」を押してから検索してください。",
        "The saved file changed. Use Refresh changes before searching.",
      );
    case "outsideJavaRoots":
      return tr(
        "src/main/java または src/test/java にある Java ファイルを開いてください。",
        "Open a Java file under src/main/java or src/test/java.",
      );
    case "tooLarge":
      return tr(
        "512 KiB を超える Java ファイルは検索できません。",
        "Java files over 512 KiB cannot be searched.",
      );
    case "projectTooLarge":
      return tr(
        "検索対象が 1,024 ファイルまたは 16 MiB を超えています。",
        "The search scope exceeds 1,024 files or 16 MiB.",
      );
    case "projectMissingDirectory":
    case "incomplete":
      return tr(
        "対象の Java ファイルを読み込めませんでした。読み取り権限と各ファイルが 512 KiB 以下かを確認し、「変更を再読み込み」を押してください。",
        "Check that the Java sources are readable and no file exceeds 512 KiB, then use Refresh changes.",
      );
    case "syntax":
      return tr(
        "対象の Java ファイルに構文エラーがあります。修正してから検索してください。",
        "The Java sources have syntax errors. Fix them before searching.",
      );
    case "tooMany":
      return tr(
        "検索範囲の Kafka 送受信箇所が 2,048 件を超えています。",
        "The search scope contains more than 2,048 Kafka send and receive sites.",
      );
    case "busy":
      return tr(
        "Kafka の検索が混み合っています。再検索してください。",
        "Kafka search is busy. Search again.",
      );
    case "cancelled":
      return tr("検索を取り消しました。", "Search cancelled.");
    case "failed":
      return tr(
        "検索できませんでした。JDK 17 以降の java と作業ツリーを確認してください。",
        "Search failed. Check Java from JDK 17 or later and the worktree.",
      );
  }
}
