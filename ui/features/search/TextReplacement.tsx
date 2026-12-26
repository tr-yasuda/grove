import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TextMatch } from "../../../src/modules/workspace/searchText.ts";
import type { ReplacementResult } from "../../../src/modules/workspace/projectReplace.ts";
import type { TextReplacementRequest } from "../../../src/modules/workspace/replacementPlan.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { getDraft } from "../editor/drafts.ts";
import { ReplacementReview } from "./ReplacementReview.tsx";
import { ReplacementHistory } from "./ReplacementHistory.tsx";
import { ReplacementBackup } from "./ReplacementBackup.tsx";

type Row = TextReplacementRequest["rows"][number];
type Preview = Awaited<ReturnType<typeof call<"previewTextReplacement">>>;
type Restore = { key: string; path: string; restoreKey: string };
const MAX_SELECTED_LINES = 100;
const MAX_REPLACEMENT_LENGTH = 4096;

export function TextReplacement({
  session,
  worktree,
  query,
  rows,
  searchPending,
  searchGeneration,
  last,
  setLast,
  writable,
  editedPath,
  filesChanged,
  onBusy,
}: {
  session: string;
  worktree: string;
  query: string;
  rows: TextMatch[];
  searchPending: boolean;
  searchGeneration: number;
  last?: ReplacementResult;
  setLast: (result: ReplacementResult | undefined) => void;
  writable: boolean;
  editedPath: (paths: string[]) => string | undefined;
  filesChanged: (paths: string[]) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [replacement, setReplacement] = useState("");
  const [selected, setSelected] = useState<Map<string, Row>>(() => new Map());
  const [preview, setPreview] = useState<Preview>();
  const [backup, setBackup] =
    useState<Awaited<ReturnType<typeof call<"readTextReplacementBackup">>>>();
  const [selectionQuery, setSelectionQuery] = useState({
    query,
    searchGeneration,
  });
  const [restore, setRestore] = useState<Restore>();
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState("");
  const request = useRef(0);
  const inFlight = useRef(false);
  const replacementInput = useRef<HTMLInputElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const focusResult = useRef(false);
  const keyOf = ({ path, line }: Pick<Row, "path" | "line">) =>
    JSON.stringify([path, line]);

  if (
    selectionQuery.query !== query ||
    selectionQuery.searchGeneration !== searchGeneration
  ) {
    setSelectionQuery({ query, searchGeneration });
    setSelected(new Map());
    setPreview(undefined);
    setRestore(undefined);
    setBackup(undefined);
  } else if (searchPending && preview) setPreview(undefined);
  useEffect(
    () => () => {
      request.current++;
    },
    [session],
  );
  useEffect(() => {
    if (preview)
      return () => {
        void call("cancelTextReplacementPreview", session, preview.key).catch(
          () => {},
        );
      };
  }, [session, preview]);

  useLayoutEffect(() => {
    if (preview || restore) reviewHeading.current?.focus();
    else if (focusResult.current && last) {
      focusResult.current = false;
      resultHeading.current?.focus();
    }
  }, [preview, restore, last]);

  function toggle(matches: TextMatch[], checked: boolean) {
    const next = new Map(selected);
    for (const { path, line, version, identity } of matches) {
      const key = keyOf({ path, line });
      if (checked) next.set(key, { path, line, version, identity });
      else next.delete(key);
    }
    if (next.size > MAX_SELECTED_LINES) {
      setFailure(
        tr(
          "一度に選べるのは100行です。選んだ行を減らしてください。",
          "Select up to 100 lines at a time.",
        ),
      );
      return;
    }
    setFailure("");
    setSelected(next);
  }

  async function run(task: (current: () => boolean) => Promise<void>) {
    if (inFlight.current) return;
    const sequence = ++request.current;
    const current = () => sequence === request.current;
    inFlight.current = true;
    setWorking(true);
    onBusy(true);
    setFailure("");
    try {
      await task(current);
    } finally {
      inFlight.current = false;
      onBusy(false);
      if (current()) setWorking(false);
    }
  }

  async function review() {
    return run(async (current) => {
      try {
        const plan = await call("previewTextReplacement", session, {
          query,
          replacement,
          rows: [...selected.values()],
        });
        if (current()) setPreview(plan);
        else
          void call("cancelTextReplacementPreview", session, plan.key).catch(
            () => {},
          );
      } catch {
        if (current())
          setFailure(
            tr(
              "差分を作れませんでした。選んだファイルと変更内容を確認し、検索し直してください。",
              "Couldn't preview the changes. Check the selected files and search again.",
            ),
          );
      }
    });
  }

  async function draftConflict(paths: string[]) {
    const active = editedPath(paths);
    if (active)
      return tr(
        `未保存の編集があります。先にファイルを保存してください。 ${active}`,
        `Save the unsaved edits before continuing. ${active}`,
      );
    try {
      const saved = await Promise.all(
        paths.map((path) => getDraft(JSON.stringify([session, path]))),
      );
      const draft = paths.find((_path, index) => saved[index]);
      const blocked = draft ?? editedPath(paths);
      if (blocked)
        return tr(
          `未保存の編集があります。ファイルを開いて下書きを確認してください。 ${blocked}`,
          `Open the file and check its unsaved edits before continuing. ${blocked}`,
        );
    } catch {
      return tr(
        "未保存の編集の有無を確認できませんでした。ファイルを開いて確認してください。",
        "Couldn't check for unsaved edits. Open the files to verify them.",
      );
    }
  }

  async function commit(change: {
    key: string;
    paths: string[];
    restoreKey?: string;
  }) {
    return run(async (current) => {
      const { key, paths, restoreKey } = change;
      const blocked = await draftConflict(paths);
      if (!current()) return;
      if (blocked) {
        setFailure(blocked);
        return;
      }
      let result: ReplacementResult | undefined;
      let uncertain = false;
      try {
        result = restoreKey
          ? await call("restoreTextReplacement", session, key, restoreKey)
          : await call("applyTextReplacement", session, key);
      } catch {
        uncertain = true;
        result = await call("textReplacementStatus", session).catch(
          () => undefined,
        );
      }
      if (!current()) return;
      filesChanged(paths);
      setPreview(undefined);
      setRestore(undefined);
      if (result) {
        focusResult.current = true;
        setLast(result);
      } else replacementInput.current?.focus();
      if (!restoreKey) setSelected(new Map());
      if (uncertain)
        setFailure(
          tr(
            "書き込みの応答を確認できませんでした。置換結果と現在のファイルを確認してから、必要な行を検索し直してください。",
            "Couldn't confirm the write response. Check the result and current files before searching again.",
          ),
        );
    });
  }

  async function readBackup(key: string, backupKey: string) {
    return run(async (current) => {
      try {
        const contents = await call(
          "readTextReplacementBackup",
          session,
          key,
          backupKey,
        );
        if (current()) setBackup(contents);
      } catch {
        if (current())
          setFailure(
            tr("退避内容を読み込めませんでした。", "Couldn't read the backup."),
          );
      }
    });
  }

  const unavailable = !writable || working || searchPending;
  const visibleFiles = new Map<string, TextMatch[]>();
  for (const row of rows) {
    const matches = visibleFiles.get(row.path);
    if (matches) matches.push(row);
    else visibleFiles.set(row.path, [row]);
  }

  return (
    <section className="text-replacement min-w-0" aria-busy={working}>
      {failure && (
        <div role="alert" className="hint break-words text-[#ffd4c9]!">
          {failure}
        </div>
      )}
      {backup ? (
        <ReplacementBackup
          {...backup}
          back={() => {
            setBackup(undefined);
            requestAnimationFrame(() => resultHeading.current?.focus());
          }}
        />
      ) : preview || restore ? (
        <ReplacementReview
          heading={reviewHeading}
          worktree={worktree}
          files={preview?.files}
          restorePath={restore?.path}
          waiting={working}
          applyDisabled={unavailable}
          back={() => {
            setPreview(undefined);
            setRestore(undefined);
            setFailure("");
            requestAnimationFrame(() => {
              if (restore) {
                const button = document.querySelector<HTMLButtonElement>(
                  `[data-restore-key="${CSS.escape(restore.restoreKey)}"]`,
                );
                (button ?? resultHeading.current)?.focus();
              } else replacementInput.current?.focus();
            });
          }}
          apply={() => {
            if (preview)
              void commit({
                key: preview.key,
                paths: preview.files.map(({ path }) => path),
              });
            else if (restore)
              void commit({
                key: restore.key,
                paths: [restore.path],
                restoreKey: restore.restoreKey,
              });
          }}
        />
      ) : (
        <>
          {(rows.length > 0 || selected.size > 0) && (
            <>
              <label className="grid gap-1 border-b border-grove-line px-4 py-2 text-xs">
                {tr("置換する文字列", "Replace with")}
                <input
                  ref={replacementInput}
                  className="min-w-0 border border-grove-line bg-[#101412]"
                  spellCheck={false}
                  autoComplete="off"
                  maxLength={MAX_REPLACEMENT_LENGTH}
                  disabled={working}
                  value={replacement}
                  onChange={(event) => {
                    setReplacement(event.currentTarget.value);
                    setFailure("");
                  }}
                />
              </label>
              <div className="max-h-[32vh] overflow-auto px-3 py-1">
                {[...visibleFiles].map(([path, matches]) => {
                  const count = matches.filter((match) =>
                    selected.has(keyOf(match)),
                  ).length;
                  return (
                    <fieldset key={path} className="min-w-0">
                      <legend className="sr-only">{path}</legend>
                      <label className="flex min-w-0 items-center gap-2 py-2 text-xs font-medium">
                        <input
                          type="checkbox"
                          aria-label={tr(
                            `${path} の表示中の一致行`,
                            `Visible matches in ${path}`,
                          )}
                          ref={(node) => {
                            if (node)
                              node.indeterminate =
                                count > 0 && count < matches.length;
                          }}
                          checked={count === matches.length}
                          disabled={unavailable}
                          onChange={(event) =>
                            toggle(matches, event.currentTarget.checked)
                          }
                        />
                        <span className="min-w-0 break-all">{path}</span>
                      </label>
                      {matches.map((row) => (
                        <label
                          key={row.line}
                          className="flex gap-2 pl-6 text-xs"
                        >
                          <input
                            type="checkbox"
                            aria-label={`${path}:${row.line}`}
                            checked={selected.has(keyOf(row))}
                            disabled={unavailable}
                            onChange={(event) =>
                              toggle([row], event.currentTarget.checked)
                            }
                          />
                          <span className="shrink-0 text-[#acbcb2]">
                            {row.line}
                          </span>
                          <code className="min-w-0 truncate whitespace-pre">
                            {row.before}
                            <mark className="bg-[#bad99d] text-[#142015]">
                              {row.match}
                            </mark>
                            {row.after}
                          </code>
                        </label>
                      ))}
                    </fieldset>
                  );
                })}
              </div>
            </>
          )}
          {selected.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-t border-grove-line px-3 py-2 text-xs">
              <span>
                {tr(
                  `${selected.size} 行を選択`,
                  `${selected.size} selected lines`,
                )}
              </span>
              <button
                type="button"
                disabled={working}
                onClick={() => setSelected(new Map())}
              >
                {tr("選択を解除", "Clear selection")}
              </button>
              <button
                type="button"
                className="ml-auto"
                disabled={unavailable || query === replacement}
                onClick={() => void review()}
              >
                {tr("差分を確認", "Preview changes")}
              </button>
            </div>
          )}
          {last && (
            <ReplacementHistory
              result={last}
              heading={resultHeading}
              unavailable={working || searchPending}
              canRestore={writable}
              readBackup={(key, backupKey) => void readBackup(key, backupKey)}
              review={(choice) => {
                setRestore(choice);
                setFailure("");
              }}
            />
          )}
        </>
      )}
    </section>
  );
}
