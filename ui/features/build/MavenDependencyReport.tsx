import { useEffect, useMemo, useState } from "react";
import type { JobResult } from "../../../src/modules/build/jobResult.ts";
import type { MavenDependencyTree } from "../../../src/modules/build/mavenDependencyTree.ts";
import { Modal } from "../../shared/Modal.tsx";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { SourceLine } from "./SourceLine.tsx";
import { mavenPomPath } from "./taskMessages.ts";

type Report = NonNullable<JobResult["mavenDependencies"]>;
type Dependency = MavenDependencyTree["nodes"][number];
type Snapshot = { session: string; revision: string; modulePath?: string };
const unavailableMessages = {
  unavailable: tr(
    "Maven の依存ツリー出力を取得できませんでした。実行ログを確認してください。",
    "No Maven dependency tree was captured. Check the task log.",
  ),
  limit: tr(
    "Maven の依存ツリーが読み込み上限を超えました。",
    "The Maven dependency tree exceeds the size limit.",
  ),
  invalid: tr(
    "Maven の依存ツリー出力を読み取れませんでした。実行ログと出力設定を確認してください。",
    "Could not read the Maven dependency tree. Check the task log and Maven output settings.",
  ),
};
const pathLabel = tr("依存経路", "Dependency path");

function coordinate({ groupId, artifactId, type, classifier }: Dependency) {
  return [groupId, artifactId, type, classifier].filter(Boolean).join(":");
}

function versionBeforeManagement(note: Dependency["note"]) {
  const prefix = "version managed from ";
  const firstNote = note?.split("; ", 1)[0];
  if (firstNote?.startsWith(prefix)) return firstNote.slice(prefix.length);
}

function dependencyParents(nodes: Dependency[]) {
  const ancestors: number[] = [];
  return nodes.map(({ depth }, index) => {
    const parent = ancestors[depth - 2];
    ancestors[depth - 1] = index;
    ancestors.length = depth;
    return parent;
  });
}

function DependencyPath({
  root,
  dependencies,
  snapshot,
}: {
  root: string;
  dependencies: Dependency[];
  snapshot: Snapshot;
}) {
  const [declaration, setDeclaration] = useState(false);
  const directDependency = dependencies[0];
  const label = tr(
    "直接依存の POM の宣言行",
    "Direct dependency POM declaration",
  );
  return (
    <>
      <ol aria-label={pathLabel} className="ml-4 list-decimal p-0">
        <li>
          <code>{root}</code>
        </li>
        {dependencies.map((node, step) => (
          <li key={step}>
            <code>
              {coordinate(node)}:{node.version}
            </code>
          </li>
        ))}
      </ol>
      {dependencies.length > 1 && (
        <button
          type="button"
          aria-label={`${label} · ${coordinate(directDependency)}:${directDependency.version}`}
          aria-expanded={declaration}
          className="max-w-full whitespace-normal"
          onClick={() => setDeclaration(!declaration)}
        >
          {label}
        </button>
      )}
      {declaration && (
        <DeclarationExcerpt snapshot={snapshot} node={directDependency} />
      )}
    </>
  );
}

function DependencyTree({
  tree,
  snapshot,
}: {
  tree: MavenDependencyTree;
  snapshot: Snapshot;
}) {
  const [expanded, setExpanded] = useState<{
    index: number;
    kind: "path" | "declaration";
  }>();
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("");
  const [conflictsOnly, setConflictsOnly] = useState(false);
  const parents = useMemo(() => dependencyParents(tree.nodes), [tree.nodes]);
  const scopes = useMemo(
    () => [...new Set(tree.nodes.map((node) => node.scope))].sort(),
    [tree.nodes],
  );
  const query = search.trim().toLowerCase();
  const matches = tree.nodes
    .map((node, index) => ({
      node,
      index,
      name: coordinate(node),
      originalVersion: versionBeforeManagement(node.note),
    }))
    .filter(
      ({ node, name, originalVersion }) =>
        (!scope || node.scope === scope) &&
        (!conflictsOnly || node.omitted === "conflict") &&
        (!query ||
          [node.version, node.winner, originalVersion].some(
            (version) =>
              version && `${name}:${version}`.toLowerCase().includes(query),
          )),
    );
  const reasons = {
    conflict: tr("競合", "Conflict"),
    duplicate: tr("重複", "Duplicate"),
    cycle: tr("循環", "Cycle"),
  };
  const declarationLabel = tr("POM の宣言行", "POM declaration");

  function toggle(index: number, kind: NonNullable<typeof expanded>["kind"]) {
    setExpanded(
      expanded?.index === index && expanded.kind === kind
        ? undefined
        : { index, kind },
    );
  }

  function pathTo(index: number) {
    const path: Dependency[] = [];
    for (
      let nodeIndex: number | undefined = index;
      nodeIndex !== undefined;
      nodeIndex = parents[nodeIndex]
    ) {
      path.push(tree.nodes[nodeIndex]);
    }
    return path.reverse();
  }

  return (
    <>
      <div className="my-2 flex flex-wrap items-end gap-2">
        <label className="block min-w-0 flex-[1_1_100%] sm:flex-[1_1_14rem]">
          {tr("座標・バージョンで絞り込む", "Filter by coordinates or version")}
          <input
            type="search"
            spellCheck={false}
            className="mt-1 mb-0 block w-full min-w-0 border border-grove-line px-2 py-1"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label className="flex flex-wrap items-center gap-2">
          Scope
          <select
            className="max-w-36"
            value={scope}
            onChange={(event) => setScope(event.target.value)}
          >
            <option value="">{tr("すべて", "All")}</option>
            {scopes.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 whitespace-nowrap">
          <input
            type="checkbox"
            className="m-0 size-4 flex-none p-0 accent-grove-green"
            checked={conflictsOnly}
            onChange={(event) => setConflictsOnly(event.target.checked)}
          />
          {tr("競合のみ", "Conflicts only")}
        </label>
      </div>
      {matches.length === 0 && (
        <output>
          {tr(
            "条件に一致する依存関係がありません。",
            "No dependencies match your filters.",
          )}
        </output>
      )}
      <ul className="my-2 min-w-0 list-none p-0">
        {matches.map(({ node, index, name, originalVersion }) => {
          const open = expanded?.index === index ? expanded.kind : undefined;
          return (
            <li
              key={index}
              className={`border-t border-grove-line py-2 ${node.depth > 1 ? "ml-3" : ""}`}
            >
              <code>{name}</code>
              <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
                <span>{node.scope}</span>
                {node.depth === 1 && (
                  <span>{tr("直接依存", "Direct dependency")}</span>
                )}
                {node.omitted && <strong>{reasons[node.omitted]}</strong>}
                {originalVersion && (
                  <span>
                    {tr("元の要求版", "Original requested version")}{" "}
                    <code>{originalVersion}</code>
                  </span>
                )}
                {node.omitted ? (
                  <span>
                    {originalVersion
                      ? tr("管理後の版", "Managed version")
                      : tr("要求版", "Requested version")}{" "}
                    <code>{node.version}</code>
                  </span>
                ) : (
                  <span>
                    {tr("採用版", "Selected version")}{" "}
                    <code>{node.version}</code>
                  </span>
                )}
                {node.winner && (
                  <span>
                    {tr("採用版", "Selected version")}{" "}
                    <code>{node.winner}</code>
                  </span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                <button
                  type="button"
                  aria-expanded={open === "path"}
                  aria-label={`${pathLabel} · ${name}:${node.version}`}
                  onClick={() => toggle(index, "path")}
                >
                  {pathLabel}
                </button>
                {node.depth === 1 && (
                  <button
                    type="button"
                    aria-expanded={open === "declaration"}
                    aria-label={`${declarationLabel} · ${name}:${node.version}`}
                    onClick={() => toggle(index, "declaration")}
                  >
                    {declarationLabel}
                  </button>
                )}
              </div>
              {open === "path" && (
                <>
                  {node.note && (
                    <small className="block">
                      {tr("Maven の注記", "Maven note")} ·{" "}
                      <code>{node.note}</code>
                    </small>
                  )}
                  <DependencyPath
                    root={tree.root}
                    dependencies={pathTo(index)}
                    snapshot={snapshot}
                  />
                </>
              )}
              {open === "declaration" && (
                <DeclarationExcerpt snapshot={snapshot} node={node} />
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function DeclarationExcerpt({
  snapshot: { session, revision, modulePath },
  node: { groupId, artifactId, type, classifier },
}: {
  snapshot: Snapshot;
  node: Dependency;
}) {
  const [result, setResult] = useState<
    number | "loading" | "missing" | "failed"
  >("loading");
  useEffect(() => {
    let current = true;
    const target = {
      groupId,
      artifactId,
      type,
      ...(classifier && { classifier }),
    };
    void call(
      "mavenDependencyDeclaration",
      session,
      revision,
      modulePath ?? "",
      target,
    )
      .then((line) => {
        if (current) setResult(line ?? "missing");
      })
      .catch(() => {
        if (current) setResult("failed");
      });
    return () => {
      current = false;
    };
  }, [session, revision, modulePath, groupId, artifactId, type, classifier]);

  if (result === "loading")
    return (
      <output>
        {tr("実行前の POM を確認中…", "Checking the pre-run POM…")}
      </output>
    );
  if (result === "missing")
    return (
      <p role="alert">
        {tr(
          "実行前の POM で宣言行を照合できませんでした。",
          "Could not match the declaration in the pre-run POM.",
        )}
      </p>
    );
  if (result === "failed")
    return (
      <p role="alert">
        {tr(
          "実行前の POM を確認できませんでした。閉じて再試行してください。",
          "Could not check the pre-run POM. Close the declaration and retry.",
        )}
      </p>
    );
  const path = mavenPomPath(modulePath);
  return (
    <div>
      <small>
        {tr("実行前", "Pre-run")} ·{" "}
        <code>
          {path}:{result}
        </code>
      </small>
      <SourceLine
        session={session}
        revision={revision}
        location={{ path, line: result }}
      />
    </div>
  );
}

export function MavenDependencyReport({
  report,
  state,
  ...snapshot
}: Snapshot & { report: Report; state: JobResult["state"] }) {
  const [open, setOpen] = useState(false);
  if (report.kind !== "tree") {
    return (
      <p className="mt-2 text-xs">
        {state === "interrupted"
          ? tr(
              "Maven の依存関係の調査を中断しました。",
              "The Maven dependency task was stopped.",
            )
          : unavailableMessages[report.kind]}
      </p>
    );
  }

  const title = tr("Maven の依存関係ツリー", "Maven dependency tree");
  const empty = !report.tree.nodes.length;
  return (
    <div className="mt-2 min-w-0 wrap-anywhere">
      {empty && (
        <p className="text-xs">
          {tr(
            "Maven の依存関係はありません。",
            "Maven reported no dependencies.",
          )}
        </p>
      )}
      {report.warning && (
        <p className="text-xs">
          {tr(
            "Maven の実行ログを確認してください。",
            "Check the Maven task log.",
          )}
        </p>
      )}
      <button
        type="button"
        className="max-w-full whitespace-normal"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {tr("Maven の依存関係ツリーを開く", "Open Maven dependency tree")}
      </button>
      {open && (
        <Modal title={title} close={() => setOpen(false)}>
          <section className="dialog w-[min(740px,calc(100vw-1.5rem))] min-w-0 p-4 wrap-anywhere">
            <header className="mb-3 flex flex-wrap items-center justify-between gap-1">
              <h3 className="m-0">{title}</h3>
              <button type="button" onClick={() => setOpen(false)}>
                {tr("結果を閉じる", "Close report")}
              </button>
            </header>
            <code>{report.tree.root}</code>
            {report.warning && (
              <p>
                {tr(
                  "Maven が警告を出したか、通常の出力を確認できませんでした。実行ログを確認してください。",
                  "Maven reported warnings or its usual output could not be verified. Check the task log.",
                )}
              </p>
            )}
            {empty ? (
              <p>
                {tr(
                  "Maven の依存関係はありません。",
                  "Maven reported no dependencies.",
                )}
              </p>
            ) : (
              <DependencyTree tree={report.tree} snapshot={snapshot} />
            )}
          </section>
        </Modal>
      )}
    </div>
  );
}
