import {
  Fragment,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import type { JavaSourceLocation, parseJavaTrace } from "./parseJavaTrace.ts";
import { JavaTraceSource } from "./JavaTraceSource.tsx";

type Candidates = Exclude<
  Awaited<ReturnType<typeof call<"javaTraceSources">>>,
  { canceled: true }
>;
type Lookup = {
  frameIndex: number;
  location: JavaSourceLocation;
  pinnedCommit?: string;
  result: Candidates | "loading" | "failed" | "canceled";
};

export function JavaTraceAnalysis({
  session,
  analysis,
}: {
  session: string;
  analysis: ReturnType<typeof parseJavaTrace>;
}) {
  const { text: trace, frames, textLimited, linksLimited } = analysis;
  const pendingLookup = useRef<string>(undefined);
  const lookupOrigin = useRef<HTMLElement>(null);
  const candidateRegion = useRef<HTMLElement>(null);
  const commitField = useRef<HTMLInputElement>(null);
  const commitHint = useId();
  const [commitInput, setCommitInput] = useState("");
  const [invalidCommit, setInvalidCommit] = useState(false);
  const [lookup, setLookup] = useState<Lookup>();
  const [sourcePath, setSourcePath] = useState<string>();
  const [sourceRoot, setSourceRoot] = useState<string>();
  const commit = commitInput.trim().toLowerCase();
  useLayoutEffect(() => {
    commitField.current?.focus();
  }, []);

  const cancelLookup = useCallback(() => {
    const request = pendingLookup.current;
    pendingLookup.current = undefined;
    if (request)
      void call("cancelJavaTraceRead", session, request).catch(() => {});
  }, [session]);
  useLayoutEffect(() => cancelLookup, [cancelLookup]);

  async function findSources(
    frameIndex: number,
    location: JavaSourceLocation,
    pinnedCommit?: string,
  ) {
    setSourcePath(undefined);
    if (commit && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) {
      cancelLookup();
      setLookup(undefined);
      setInvalidCommit(true);
      return;
    }
    const request = crypto.randomUUID();
    pendingLookup.current = request;
    setLookup({ frameIndex, location, pinnedCommit, result: "loading" });
    try {
      const result = await call(
        "javaTraceSources",
        session,
        request,
        commit || pinnedCommit,
        location.sourceTail,
        location.module,
        sourceRoot?.trim().replace(/^\.\//, "").replace(/\/$/, "") || undefined,
      );
      if (pendingLookup.current === request)
        setLookup({
          frameIndex,
          location,
          pinnedCommit,
          result: "canceled" in result ? "canceled" : result,
        });
    } catch {
      if (pendingLookup.current === request)
        setLookup({ frameIndex, location, pinnedCommit, result: "failed" });
    } finally {
      if (pendingLookup.current === request) pendingLookup.current = undefined;
    }
  }

  const found = typeof lookup?.result === "object" ? lookup.result : undefined;
  useLayoutEffect(() => {
    const origin = lookupOrigin.current;
    if (
      found &&
      origin &&
      (origin.contains(document.activeElement) ||
        (!origin.isConnected && document.activeElement === document.body))
    )
      candidateRegion.current?.focus();
  }, [found]);
  const candidateGroups = found && [
    { paths: found.sourcePaths, unverified: false },
    { paths: found.unverifiedModulePaths, unverified: true },
  ];
  const refinement = lookup &&
    (found?.truncated ||
      sourceRoot !== undefined ||
      lookup.result === "failed") && (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          lookupOrigin.current = event.currentTarget;
          void findSources(
            lookup.frameIndex,
            lookup.location,
            found?.commit ?? lookup.pinnedCommit,
          );
        }}
      >
        <label>
          {tr(
            "作業ツリーからの相対ディレクトリ",
            "Directory relative to worktree",
          )}
          <input
            value={sourceRoot ?? ""}
            onChange={(event) => setSourceRoot(event.target.value)}
            spellCheck={false}
          />
        </label>
        <button type="submit">{tr("候補を検索", "Search candidates")}</button>
      </form>
    );
  return (
    <section className="mt-2" aria-label={tr("Java の例外", "Java exception")}>
      <label className="block">
        {tr("実行時のコミット ID", "Commit ID at execution")}
        <input
          ref={commitField}
          aria-describedby={commitHint}
          aria-invalid={invalidCommit}
          value={commitInput}
          spellCheck={false}
          onChange={(event) => {
            cancelLookup();
            setLookup(undefined);
            setSourcePath(undefined);
            setInvalidCommit(false);
            setCommitInput(event.target.value);
          }}
        />
      </label>
      <p id={commitHint}>
        {tr(
          "分かる場合は完全なコミット ID を入力します。空欄の場合は現在の HEAD から候補を探します。",
          "Enter the full commit ID if known. Leave it blank to find candidates at the current HEAD.",
        )}
      </p>
      {invalidCommit && (
        <p role="alert">
          {tr(
            "完全なコミット ID を入力してください。",
            "Enter a full commit ID.",
          )}
        </p>
      )}
      <pre className="m-0 max-h-52 overflow-auto rounded border border-grove-line p-2 whitespace-pre-wrap wrap-anywhere text-xs [tab-size:2]">
        {frames.map(({ label, start, location }, index) => (
          <Fragment key={start}>
            {trace.slice(frames[index - 1]?.end ?? 0, start)}
            <button
              type="button"
              aria-pressed={lookup?.frameIndex === index}
              className="inline h-auto max-w-full p-0 text-left font-mono whitespace-pre-wrap wrap-anywhere underline decoration-grove-dim underline-offset-2 aria-pressed:bg-grove-line"
              onClick={(event) => {
                lookupOrigin.current = event.currentTarget;
                void findSources(index, location);
              }}
            >
              {label}
            </button>
          </Fragment>
        ))}
        {trace.slice(frames.at(-1)?.end ?? 0)}
      </pre>
      {textLimited && (
        <output className="block text-grove-dim">
          {tr(
            "本文の先頭 256 Ki UTF-16 単位を表示しました。残りは元のレポートで確認してください。",
            "Showing the first 256 Ki UTF-16 code units. Read the rest in the original report.",
          )}
        </output>
      )}
      {linksLimited && (
        <output className="block text-grove-dim">
          {tr(
            "先頭の 256 件のソース行を開けます。残りを調べるには、対象の部分を貼り付け直してください。",
            "The first 256 source frames can be opened. Paste the relevant section to investigate later frames.",
          )}
        </output>
      )}
      {!frames.length && (
        <p>
          {tr(
            "ソース行を含む Java のフレームはありません。",
            "No Java frames with a source line.",
          )}
        </p>
      )}
      {lookup?.result === "loading" && (
        <output>
          {tr("ソース候補を探しています…", "Finding source candidates…")}
        </output>
      )}
      {lookup?.result === "canceled" && (
        <output className="block text-grove-dim">
          {tr(
            "別の読み込みが始まったため中断しました。フレームを選び直すと再試行できます。",
            "Another read started. Select the frame again to retry.",
          )}
        </output>
      )}
      {lookup?.result === "failed" && (
        <p role="alert">
          {tr(
            "ソース候補を検索できませんでした。コミット ID と作業ツリー内のディレクトリを確認して、フレームを選び直してください。",
            "Couldn't find source candidates. Check the commit ID and worktree directory, then select the frame again.",
          )}
        </p>
      )}
      {!found && refinement}
      {found && lookup && (
        <section
          ref={candidateRegion}
          tabIndex={-1}
          className="mt-2 text-xs"
          aria-label={tr("ソース候補", "Source candidates")}
        >
          {commit ? (
            <output className="block text-grove-dim">
              {tr("指定コミットの候補", "Candidates at the specified commit")}
            </output>
          ) : (
            <output className="block text-grove-dim">
              {tr(
                "検索開始時の HEAD の候補（実行時の版は不明）",
                "Candidates at HEAD when search started (execution version unknown)",
              )}
            </output>
          )}
          <code className="wrap-anywhere">{found.commit}</code>
          <p>
            {tr(
              "パスの末尾をフレームのパッケージ名とファイル名で照合しました。",
              "Candidates are based on path suffixes built from the frame's package and source file name.",
            )}
          </p>
          {found.truncated && (
            <output className="block text-grove-dim">
              {tr(
                "パスが一致するファイルが 256 件を超えました。対象のディレクトリに絞って検索してください。",
                "More than 256 paths matched. Search within a narrower directory.",
              )}
            </output>
          )}
          {refinement}
          {!found.truncated &&
            found.sourcePaths.length === 0 &&
            found.unverifiedModulePaths.length === 0 && (
              <output className="block text-grove-dim">
                {tr(
                  "このコミットに一致するソースがありません。",
                  "No matching source at this commit.",
                )}
              </output>
            )}
          {candidateGroups
            ?.filter(({ paths }) => paths.length > 0)
            .map(({ paths, unverified }) => (
              <div key={String(unverified)}>
                {unverified && (
                  <p>
                    {tr(
                      "モジュール未確認の候補",
                      "Candidates with unverified modules",
                    )}
                  </p>
                )}
                <ul className="m-0 list-none p-0">
                  {paths.map((path) => (
                    <li key={path}>
                      <button
                        type="button"
                        className="h-auto w-full text-left wrap-anywhere"
                        aria-pressed={sourcePath === path}
                        onClick={() => setSourcePath(path)}
                      >
                        {path}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          {sourcePath && (
            <JavaTraceSource
              key={sourcePath}
              session={session}
              commit={found.commit}
              executionCommitKnown={!!commit}
              moduleUnverified={found.unverifiedModulePaths.includes(
                sourcePath,
              )}
              path={sourcePath}
              line={lookup.location.line}
            />
          )}
        </section>
      )}
    </section>
  );
}
