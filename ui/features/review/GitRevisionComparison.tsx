import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { call, type Change } from "../../shared/bridge.ts";
import { english, ja, tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { editorError } from "../editor/editorStyles.ts";
import { compareGitCommits, isCompositionKey } from "../settings/keyboard.ts";
import { CherryPickConfirmation } from "./CherryPickConfirmation.tsx";
import { UnsupportedPaths } from "./UnsupportedPaths.tsx";

const GitRevisionDiff = lazy(async () => {
  if (!english) await import("monaco-editor/nls/lang/ja.js");
  return { default: (await import("./GitRevisionDiff.tsx")).GitRevisionDiff };
});

type RefChoice = { value: string; oid: string };
type Comparison = Awaited<ReturnType<typeof call<"gitRevisionComparison">>>;
type ComparisonState =
  | { loading: true }
  | {
      comparison: Comparison;
      cherryPick?: { base: string; token: string; subject: string };
    }
  | { error: "compare" | "parent" | "replacements" };

const fieldStyle =
  "w-full max-w-full min-w-0 rounded border border-grove-line bg-grove-dark p-1.5";
const refGroups = [
  ["refs/heads/", tr("ローカルブランチ", "Local branches")],
  ["refs/remotes/", tr("リモート追跡ブランチ", "Remote-tracking branches")],
  ["refs/tags/", tr("タグ", "Tags")],
];

export function GitRevisionComparison({
  session,
  sessionName,
  base,
  repository,
  close,
  openSession,
  openRecovery,
}: {
  session: string;
  sessionName: string;
  base: string;
  repository: string;
  close: () => void;
  openSession: (id: string) => void;
  openRecovery: () => void;
}) {
  const [before, setBefore] = useState<RefChoice>({ value: "oid", oid: base });
  const [after, setAfter] = useState<RefChoice>({ value: "HEAD", oid: "" });
  const [refs, setRefs] = useState<string[] | "error">();
  const [filter, setFilter] = useState("");
  const [result, setResult] = useState<ComparisonState>();
  const [confirming, setConfirming] = useState(false);
  const [parentMode, showParentMode] = useState(false);
  const previewToken = useRef<string>(undefined);
  const parentCompare = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const comparison = result && "comparison" in result ? result : undefined;
  const active = useDialogLifetime();
  const pending = result !== undefined && "loading" in result;
  const availableRefs = refs === "error" ? undefined : refs;
  const beforeSelection =
    before.value === "oid" ? before.oid.trim() : before.value;
  const afterSelection = after.value === "oid" ? after.oid.trim() : after.value;

  useEffect(() => {
    let current = true;
    void call("gitRevisionRefs", session).then(
      (items) => {
        if (current) setRefs(items);
      },
      () => {
        if (current) setRefs("error");
      },
    );
    return () => {
      current = false;
      if (previewToken.current)
        void call("cancelCherryPick", session, previewToken.current).catch(
          () => {},
        );
    };
  }, [session]);

  useEffect(() => {
    if (!confirming && returnFocus.current) {
      returnFocus.current = false;
      parentCompare.current?.focus();
    }
  }, [confirming]);

  function clearPreview() {
    if (!previewToken.current) return;
    void call("cancelCherryPick", session, previewToken.current).catch(
      () => {},
    );
    previewToken.current = undefined;
  }

  async function compare() {
    if (pending || !beforeSelection || !afterSelection) return;
    clearPreview();
    setResult({ loading: true });
    try {
      const comparison = await call(
        "gitRevisionComparison",
        session,
        beforeSelection,
        afterSelection,
      );
      if (active.current) setResult({ comparison });
    } catch {
      if (active.current) setResult({ error: "compare" });
    }
  }

  async function compareWithParent() {
    if (pending || !afterSelection) return;
    clearPreview();
    showParentMode(true);
    const token = crypto.randomUUID();
    previewToken.current = token;
    setResult({ loading: true });
    try {
      const preview = await call(
        "previewCherryPick",
        session,
        afterSelection,
        token,
      );
      if (!active.current) return;
      if (preview.status === "replacements")
        setResult({ error: preview.status });
      else {
        setResult({
          comparison: preview.comparison,
          cherryPick: { base: preview.base, subject: preview.subject, token },
        });
      }
    } catch {
      if (active.current) setResult({ error: "parent" });
    }
  }

  return (
    <section
      className={`dialog relative flex flex-col gap-3 p-3 sm:p-4 ${
        confirming
          ? "max-h-[78vh] w-[min(570px,95vw)]"
          : "h-[min(650px,78vh)] w-[min(1100px,95vw)]"
      }`}
    >
      <header className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m-0 text-sm font-semibold">{ja(compareGitCommits)}</h2>
          <div className="ellipsis text-xs text-grove-dim" title={repository}>
            {repository}
          </div>
        </div>
        <button type="button" className="shrink-0" onClick={close}>
          {tr("閉じる", "Close")}
        </button>
      </header>
      {confirming && comparison?.cherryPick ? (
        <CherryPickConfirmation
          session={session}
          sessionName={sessionName}
          commit={comparison.comparison.after}
          {...comparison.cherryPick}
          back={() => {
            clearPreview();
            setResult({ comparison: comparison.comparison });
            returnFocus.current = true;
            setConfirming(false);
          }}
          openSession={openSession}
          openRecovery={openRecovery}
        />
      ) : (
        <>
          <form
            className="grid grid-cols-2 items-start gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
            onSubmit={(event) => {
              event.preventDefault();
              if (parentMode) void compareWithParent();
              else void compare();
            }}
          >
            {parentMode ? (
              <p className="m-0">
                <span className="block text-grove-dim">
                  {tr("比較元", "Base")}
                </span>
                {tr("比較先の第1親", "First parent of target")}
              </p>
            ) : (
              <RevisionChoice
                label={tr("比較元", "Base")}
                oidLabel={tr("比較元のコミット ID", "Base commit ID")}
                choice={before}
                setChoice={setBefore}
                refs={availableRefs}
                pending={pending}
              />
            )}
            <RevisionChoice
              label={tr("比較先", "Target")}
              oidLabel={tr("比較先のコミット ID", "Target commit ID")}
              choice={after}
              setChoice={(choice) => {
                if (parentMode) setResult(undefined);
                clearPreview();
                setAfter(choice);
              }}
              refs={availableRefs}
              pending={pending}
            />
            <div className="col-span-2 flex flex-wrap justify-end gap-2 sm:col-span-1 sm:mt-5">
              {parentMode ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    clearPreview();
                    setResult(undefined);
                    showParentMode(false);
                  }}
                >
                  {tr("比較元を選ぶ", "Choose a base")}
                </button>
              ) : (
                <button
                  type="submit"
                  className="border border-grove-line text-grove-green"
                  aria-disabled={pending}
                  disabled={!beforeSelection || !afterSelection}
                >
                  {tr("比較する", "Compare")}
                </button>
              )}
              <button
                type="button"
                ref={parentCompare}
                className="border border-grove-line"
                disabled={pending || !afterSelection}
                onClick={() => void compareWithParent()}
              >
                {tr("親と比較する", "Compare with parent")}
              </button>
            </div>
          </form>
          {refs === "error" && (
            <output className="text-grove-dim">
              {tr(
                "ブランチとタグを取得できませんでした。コミット ID で比較するか、開き直してください。",
                "Branches and tags couldn’t be loaded. Use commit IDs or reopen the comparison.",
              )}
            </output>
          )}
          {!refs && (
            <output className="text-grove-dim">
              {tr("ブランチとタグを読み込み中…", "Loading branches and tags…")}
            </output>
          )}
          {pending && (
            <output>{tr("コミットを比較中…", "Comparing commits…")}</output>
          )}
          {result && "error" in result && (
            <div role="alert" className={editorError}>
              {result.error === "replacements"
                ? tr(
                    "Git の置換参照があるため取り込めません。置換参照のないリポジトリでやり直してください。",
                    "This repository has Git replacement refs. Use a repository without replacement refs to cherry-pick.",
                  )
                : result.error === "parent"
                  ? tr(
                      "親との差分を読み込めませんでした。親が1つあるコミットを選び、必要な Git オブジェクトがローカルにあるか確認してください。",
                      "Couldn’t compare with the parent. Choose a commit with one parent and check that the Git objects are available locally.",
                    )
                  : tr(
                      "比較を読み込めませんでした。コミット ID、ブランチとタグ、および必要な Git オブジェクトがローカルにあるかを確認してください。",
                      "Couldn’t load the comparison. Check the commit IDs, branches and tags, and whether the Git objects are available locally.",
                    )}
            </div>
          )}
          {comparison && (
            <>
              {comparison.cherryPick && (
                <button
                  type="button"
                  className="self-end border border-grove-line text-grove-green"
                  onClick={() => setConfirming(true)}
                >
                  {tr(
                    "新規セッションに取り込む",
                    "Cherry-pick into new session",
                  )}
                </button>
              )}
              <ComparisonFiles
                session={session}
                comparison={comparison.comparison}
                parentMode={parentMode}
                filter={filter}
                setFilter={setFilter}
              />
            </>
          )}
        </>
      )}
    </section>
  );
}

function RevisionChoice({
  label,
  oidLabel,
  choice,
  setChoice,
  refs,
  pending,
}: {
  label: string;
  oidLabel: string;
  choice: RefChoice;
  setChoice: (choice: RefChoice) => void;
  refs?: string[];
  pending: boolean;
}) {
  return (
    <div className="grid min-w-0 gap-1">
      <label className="grid min-w-0 gap-1">
        <span>{label}</span>
        <select
          className={fieldStyle}
          disabled={pending}
          value={choice.value}
          onChange={(event) =>
            setChoice({ ...choice, value: event.target.value })
          }
        >
          <option value="oid">{tr("コミット ID", "Commit ID")}</option>
          <option value="HEAD">
            {tr("セッションの HEAD", "Session HEAD")}
          </option>
          {refGroups.map(([prefix, groupLabel]) => {
            const options = refs?.filter((name) => name.startsWith(prefix));
            return options?.length ? (
              <optgroup key={prefix} label={groupLabel}>
                {options.map((name) => (
                  <option key={name} value={name}>
                    {name.slice(prefix.length)}
                  </option>
                ))}
              </optgroup>
            ) : null;
          })}
        </select>
      </label>
      {choice.value === "oid" && (
        <input
          aria-label={oidLabel}
          className="m-0 min-w-0 rounded font-mono"
          spellCheck={false}
          autoComplete="off"
          disabled={pending}
          value={choice.oid}
          onKeyDown={(event) => {
            if (event.key === "Enter" && isCompositionKey(event.nativeEvent))
              event.preventDefault();
          }}
          onChange={(event) =>
            setChoice({ ...choice, oid: event.target.value })
          }
        />
      )}
    </div>
  );
}

function ComparisonFiles({
  session,
  comparison,
  parentMode,
  filter,
  setFilter,
}: {
  session: string;
  comparison: Comparison;
  parentMode: boolean;
  filter: string;
  setFilter: (filter: string) => void;
}) {
  const [selectedPath, selectPath] = useState("");
  const scope = filter.replace(/^\.\//, "");
  const directory = scope.endsWith("/") ? scope : scope + "/";
  const unsupported = comparison.files.flatMap(({ unsupportedLabel }) =>
    unsupportedLabel ? [unsupportedLabel] : [],
  );
  const files = comparison.files.filter(
    ({ path, oldPath }) =>
      path !== "" &&
      (!scope ||
        scope === "." ||
        [path, oldPath].some(
          (candidate) => candidate === scope || candidate.startsWith(directory),
        )),
  );
  const selected = files.find((file) => file.path === selectedPath) ?? files[0];
  return (
    <>
      <div className="grid grid-cols-2 gap-2 text-xs text-grove-dim">
        <div>
          {parentMode
            ? tr("第1親コミット", "First parent commit")
            : tr("比較元のコミット", "Base commit")}
          <code className="block wrap-anywhere">{comparison.before}</code>
        </div>
        <div>
          {tr("比較先のコミット", "Target commit")}
          <code className="block wrap-anywhere">{comparison.after}</code>
        </div>
      </div>
      <div className="grid grid-cols-2 items-start gap-2">
        <label className="grid min-w-0 gap-1">
          <span>{tr("ファイルまたはフォルダー", "File or folder")}</span>
          <input
            className="m-0 min-w-0 rounded font-mono"
            value={filter}
            placeholder="src/"
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setFilter(event.target.value)}
          />
        </label>
        {selected && (
          <label className="grid min-w-0 gap-1">
            <span>{tr("変更ファイル", "Changed file")}</span>
            <select
              className={fieldStyle}
              value={selected.path}
              onChange={(event) => selectPath(event.target.value)}
            >
              {files.map((file) => (
                <option key={file.path} value={file.path}>
                  {changeLabel(file)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {comparison.renameDetectionUnavailable && (
        <output className="text-grove-dim">
          {tr(
            "改名を判定できませんでした。改名されたファイルは追加と削除として表示します。",
            "Renames couldn’t be detected. Renamed files appear as additions and deletions.",
          )}
        </output>
      )}
      <UnsupportedPaths paths={unsupported} />
      {selected ? (
        <>
          <div className="max-h-16 overflow-auto text-xs text-grove-dim wrap-anywhere">
            <code className="whitespace-pre-wrap">{changeLabel(selected)}</code>
            {selected.modeChange && (
              <code className="ml-2">
                {selected.modeChange.before} → {selected.modeChange.after}
              </code>
            )}
          </div>
          <Suspense fallback={<output>{tr("読み込み中…", "Loading…")}</output>}>
            <GitRevisionDiff
              key={selected.path}
              session={session}
              before={comparison.before}
              after={comparison.after}
              file={selected}
            />
          </Suspense>
        </>
      ) : comparison.files.length === 0 ? (
        <output>
          {tr(
            "コミット間に差分はありません。",
            "The commits have no differences.",
          )}
        </output>
      ) : (
        <output>
          {tr(
            "表示できる変更ファイルがありません。",
            "No displayable changed files match.",
          )}
        </output>
      )}
    </>
  );
}

const statusLabels: Record<string, string> = {
  A: tr("追加", "Added"),
  D: tr("削除", "Deleted"),
  R: tr("改名", "Renamed"),
  C: tr("コピー", "Copied"),
  M: tr("変更", "Modified"),
  T: tr("種類変更", "Type changed"),
};

function changeLabel({ path, oldPath, status }: Change) {
  return `${statusLabels[status] ?? status} · ${oldPath === path ? path : `${oldPath} → ${path}`}`;
}
