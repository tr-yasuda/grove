import { useMemo, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "./editorStyles.ts";
import type {
  ApplicationModule,
  ModulithGraph,
  ModulithProblem,
  ModulithResult,
} from "./modulithResponse.ts";

function problemMessage(problem: ModulithProblem) {
  switch (problem) {
    case "notFound":
      return tr(
        "Modulith Actuator の公開設定とリクエストの URL を確認してください。",
        "Check that the Modulith Actuator endpoint is exposed at the request URL.",
      );
    case "access":
      return tr(
        "Modulith Actuator の認証とエンドポイントへのアクセス権を確認してください。",
        "Check authentication and access to the Modulith Actuator endpoint.",
      );
    case "status":
      return tr(
        "モジュール情報を取得できませんでした。HTTP ステータスと本文を確認してください。",
        "Could not read the module information. Check the HTTP status and response body.",
      );
    case "truncated":
      return tr(
        "依存関係の表示には完全な応答本文が必要です。",
        "The complete response body is required to show dependencies.",
      );
    case "format":
      return tr(
        "Modulith Actuator の URL と応答の JSON の形式を確認してください。",
        "Check the Modulith Actuator URL and the response JSON format.",
      );
    case "limits":
      return tr(
        "依存関係の表示上限を超えました。応答本文を確認してください。",
        "The dependency view limit was exceeded. Check the response body.",
      );
  }
}

export function SpringModulithResponse({ result }: { result: ModulithResult }) {
  const [expanded, setExpanded] = useState(false);
  if (result.kind === "problem")
    return (
      <p role="alert" className="m-0 mt-1 text-[#ffaaa2]">
        {problemMessage(result.problem)}
      </p>
    );
  if (result.kind === "candidate")
    return (
      <details
        className="mt-1"
        onToggle={(event) => setExpanded(event.currentTarget.open)}
      >
        <summary className="cursor-pointer">
          {tr(
            "この応答を Spring Modulith として表示",
            "View this response as Spring Modulith",
          )}
        </summary>
        {expanded && <SpringModulithDependencies graph={result.graph} />}
      </details>
    );
  return <SpringModulithDependencies graph={result.graph} />;
}

function ModuleCell({ module }: { module: ApplicationModule }) {
  return (
    <td className="px-2 py-1.5 align-top">
      <bdi className="block font-mono text-[#dceae2]">{module.id}</bdi>
      <bdi className="block text-[#a8b6ae]">{module.displayName}</bdi>
    </td>
  );
}

const DEPENDENCIES_PER_PAGE = 12;
const filterLabel = "grid min-w-0 content-start gap-0.5";
const filterSelect =
  "h-7 w-full min-w-0 max-w-full rounded border border-grove-line bg-[#111715] px-1.5 text-[#d6e0db] disabled:opacity-55";

function SpringModulithDependencies({ graph }: { graph: ModulithGraph }) {
  const label = tr(
    "応答の Spring Modulith 依存関係",
    "Spring Modulith dependencies in response",
  );
  const [moduleId, setModuleId] = useState("");
  const [direction, setDirection] = useState("both");
  const [dependencyType, setDependencyType] = useState("");
  const [page, setPage] = useState(0);
  const moduleOptions = useMemo(
    () =>
      graph.modules.toSorted((left, right) => left.id.localeCompare(right.id)),
    [graph.modules],
  );
  const typeOptions = useMemo(
    () =>
      [
        ...new Set(
          graph.dependencies.flatMap((dependency) => dependency.types),
        ),
      ].sort(),
    [graph.dependencies],
  );
  const selectedModule = graph.modules.find((module) => module.id === moduleId);
  const matching = graph.dependencies.filter((dependency) => {
    const outgoing =
      direction !== "incoming" && dependency.source.id === moduleId;
    const incoming =
      direction !== "outgoing" && dependency.target.id === moduleId;
    return (
      (!moduleId || outgoing || incoming) &&
      (!dependencyType || dependency.types.includes(dependencyType))
    );
  });
  const pageCount = Math.ceil(matching.length / DEPENDENCIES_PER_PAGE);
  const pageStart = page * DEPENDENCIES_PER_PAGE;

  return (
    <section className="mt-2">
      <h3 className="m-0 text-[13px] font-semibold text-[#dceae2]">{label}</h3>
      {graph.modules.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-x-2 gap-y-1.5">
          <label className={`${filterLabel} flex-[1.2_1_8.5rem]`}>
            {tr("モジュール", "Module")}
            <select
              className={filterSelect}
              value={moduleId}
              onChange={(event) => {
                const nextModule = event.currentTarget.value;
                setModuleId(nextModule);
                if (!nextModule) setDirection("both");
                setPage(0);
              }}
            >
              <option value="">
                {tr("すべてのモジュール", "All modules")}
              </option>
              {moduleOptions.map((module) => (
                <option key={module.id} value={module.id}>
                  {module.id} · {module.displayName}
                </option>
              ))}
            </select>
          </label>
          <label className={`${filterLabel} flex-[0.8_1_6rem]`}>
            {tr("方向", "Direction")}
            <select
              className={filterSelect}
              value={direction}
              disabled={!moduleId}
              onChange={(event) => {
                setDirection(event.currentTarget.value);
                setPage(0);
              }}
            >
              <option value="both">{tr("両方向", "Both directions")}</option>
              <option value="outgoing">{tr("依存元として", "Outgoing")}</option>
              <option value="incoming">{tr("依存先として", "Incoming")}</option>
            </select>
          </label>
          <label className={`${filterLabel} flex-[1.2_1_8.5rem]`}>
            {tr("依存種別", "Dependency type")}
            <select
              className={filterSelect}
              value={dependencyType}
              onChange={(event) => {
                setDependencyType(event.currentTarget.value);
                setPage(0);
              }}
            >
              <option value="">{tr("すべての種別", "All types")}</option>
              {typeOptions.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3">
        <p aria-live="polite" className="m-0">
          {tr(
            `${graph.modules.length} モジュール · ${matching.length} / ${graph.dependencies.length} 件の依存関係`,
            `Modules (${graph.modules.length}) · Dependencies (${matching.length} of ${graph.dependencies.length})`,
          )}
        </p>
        {selectedModule && (
          <p className="m-0 min-w-0 font-mono" dir="auto">
            {selectedModule.basePackage}
          </p>
        )}
        {pageCount > 1 && (
          <div className="flex items-center gap-1">
            <button
              className={editorAction}
              type="button"
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              {tr("前のページ", "Previous page")}
            </button>
            <span>
              {page + 1} / {pageCount}
            </span>
            <button
              className={editorAction}
              type="button"
              disabled={page + 1 === pageCount}
              onClick={() => setPage(page + 1)}
            >
              {tr("次のページ", "Next page")}
            </button>
          </div>
        )}
      </div>
      {matching.length === 0 ? (
        <p className="m-0 mt-1 text-[#dceae2]">
          {graph.dependencies.length === 0
            ? tr("依存関係がありません。", "There are no dependencies.")
            : tr(
                "条件に一致する依存関係がありません。",
                "No dependencies match the filters.",
              )}
        </p>
      ) : (
        <table
          aria-label={label}
          className="mt-1.5 w-full table-fixed border-collapse text-left"
        >
          <thead className="bg-[#25312b] text-[#dceae2]">
            <tr>
              <th scope="col" className="px-2 py-1">
                {tr("依存元", "Source")}
              </th>
              <th scope="col" className="px-2 py-1">
                {tr("依存先", "Target")}
              </th>
              <th scope="col" className="px-2 py-1">
                {tr("依存種別", "Type")}
              </th>
            </tr>
          </thead>
          <tbody>
            {matching
              .slice(pageStart, pageStart + DEPENDENCIES_PER_PAGE)
              .map(({ source, target, types }) => (
                <tr
                  key={JSON.stringify([source.id, target.id])}
                  className="border-b border-grove-line"
                >
                  <ModuleCell module={source} />
                  <ModuleCell module={target} />
                  <td className="px-2 py-1.5 align-top">
                    {types.map((type) => (
                      <bdi
                        key={type}
                        className="block font-mono text-[#b3d7bf]"
                      >
                        {type}
                      </bdi>
                    ))}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
