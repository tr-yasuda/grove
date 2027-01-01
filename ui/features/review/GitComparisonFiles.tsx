import { lazy, Suspense, useState } from "react";
import type { call, Change } from "../../shared/bridge.ts";
import { english, tr } from "../../shared/ja.ts";
import { UnsupportedPaths } from "./UnsupportedPaths.tsx";

const GitRevisionDiff = lazy(async () => {
  if (!english) await import("monaco-editor/nls/lang/ja.js");
  return { default: (await import("./GitRevisionDiff.tsx")).GitRevisionDiff };
});

export type Comparison = Awaited<
  ReturnType<typeof call<"gitRevisionComparison">>
>;
const fieldStyle =
  "w-full max-w-full min-w-0 rounded border border-grove-line bg-grove-dark p-1.5";

export function GitComparisonFiles({
  session,
  comparison,
  baseLabel,
  filter,
  history,
  setFilter,
}: {
  session: string;
  comparison: Comparison;
  baseLabel?: string;
  filter: string;
  history?: { root: boolean };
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
          {history?.root ? (
            tr("比較元は空のツリー", "Base is the empty tree")
          ) : (
            <>
              {baseLabel ??
                (history
                  ? tr("第一親", "First parent")
                  : tr("比較元のコミット", "Base commit"))}
              <code className="block wrap-anywhere">{comparison.before}</code>
            </>
          )}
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
              key={JSON.stringify([
                session,
                selected.oldPath,
                selected.status,
                comparison.before,
                comparison.after,
                selected.path,
              ])}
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
          {history && !history.root && scope && scope !== "."
            ? tr(
                "この絞り込みでは第一親との差分を表示できません。「ファイルまたはフォルダー」を空にすると、ほかの変更を確認できます。",
                "No displayable changes against the first parent match this filter. Clear File or folder to see the other changes.",
              )
            : tr(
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
