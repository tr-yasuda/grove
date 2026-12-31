import { useId, type ReactNode } from "react";
import type {
  CallHierarchyNode,
  CallHierarchyResult,
} from "../../../src/modules/lsp/contracts.ts";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorLocationRow } from "./editorStyles.ts";

const MAX_INDENTED_LEVELS = 4;

export type CallSite = CallHierarchyNode["sites"][number];
export type Calls = Extract<CallHierarchyResult, { kind: "calls" }>;
export type CallDirection = "incoming" | "outgoing";
export type CallBranch = { expanded: boolean; answer?: CallHierarchyResult };
export type SelectedCallSite = { branch: string; site: CallSite };

export function siteLocation(site: CallSite) {
  const { path, range } = site.target;
  return `${path}:${range.start.line + 1}:${range.start.character + 1}`;
}

export function CallHierarchyTree({
  roots,
  direction,
  branches,
  pendingBranch,
  selected,
  preview,
  toggle,
  select,
}: {
  roots: Calls;
  direction: CallDirection;
  branches: ReadonlyMap<string, CallBranch>;
  pendingBranch?: string;
  selected?: SelectedCallSite;
  preview?: ReactNode;
  toggle: (key: string, node: CallHierarchyNode) => void;
  select: (branch: string, site: CallSite) => void;
}) {
  const treeId = useId();
  function list(
    nodes: CallHierarchyNode[],
    parent: string,
    ancestors: string[],
  ) {
    return (
      <ul
        className={
          ancestors.length > 0 && ancestors.length <= MAX_INDENTED_LEVELS
            ? "m-0 list-none border-l border-grove-line pl-2"
            : "m-0 list-none p-0"
        }
      >
        {nodes.map((node) => {
          const branch = `${parent}/${node.id}`;
          const expanded = branches.get(branch)?.expanded ?? false;
          const answer = branches.get(branch)?.answer;
          const recursive = ancestors.includes(node.key);
          const suffix = " • " + node.path;
          const detail = node.detail?.endsWith(suffix)
            ? node.detail.slice(0, -suffix.length)
            : node.detail;
          const caption = (
            <span className="min-w-0 wrap-anywhere">
              <span className="font-semibold text-[#e1ece6]">{node.name}</span>
              {detail && (
                <span
                  id={`${treeId}-detail-${node.id}`}
                  className="ml-1 text-[#a8b6ae]"
                >
                  {detail}
                </span>
              )}
              <span
                id={`${treeId}-path-${node.id}`}
                className="ml-2 font-mono text-[#a5b2ad]"
              >
                {node.path}
              </span>
              {recursive && (
                <span className="ml-2">{tr("再帰", "Recursive")}</span>
              )}
              {node.external && (
                <span className="ml-2">
                  {tr("依存ライブラリー", "Dependency library")}
                </span>
              )}
            </span>
          );
          return (
            <li key={node.id}>
              {recursive || node.external ? (
                <div className="min-h-[25px] px-1 py-0.5">{caption}</div>
              ) : (
                <button
                  type="button"
                  className={`${editorLocationRow} flex! items-start gap-1`}
                  aria-expanded={expanded}
                  aria-describedby={
                    detail
                      ? `${treeId}-detail-${node.id} ${treeId}-path-${node.id}`
                      : `${treeId}-path-${node.id}`
                  }
                  aria-disabled={
                    !!pendingBranch && !expanded && answer?.kind !== "calls"
                  }
                  aria-label={
                    expanded
                      ? tr(`${node.name} を折りたたむ`, `Collapse ${node.name}`)
                      : tr(`${node.name} を展開`, `Expand ${node.name}`)
                  }
                  onClick={() => toggle(branch, node)}
                >
                  {expanded ? (
                    <ChevronDown
                      size={14}
                      className="mt-0.5 shrink-0"
                      aria-hidden
                    />
                  ) : (
                    <ChevronRight
                      size={14}
                      className="mt-0.5 shrink-0"
                      aria-hidden
                    />
                  )}
                  {caption}
                </button>
              )}
              {!!node.sites.length && (
                <ul className="m-0 list-none pl-5">
                  {node.sites.map((site) => {
                    const location = siteLocation(site);
                    const { end } = site.target.range;
                    const isSelected =
                      selected?.branch === branch && selected.site === site;
                    return (
                      <li key={`${location}:${end.line}:${end.character}`}>
                        <button
                          type="button"
                          className={`${editorLocationRow} font-mono aria-pressed:bg-[#285244]`}
                          aria-pressed={isSelected}
                          onClick={() => select(branch, site)}
                        >
                          {tr("呼び出し箇所", "Call site")} {location}
                        </button>
                        {isSelected && preview}
                      </li>
                    );
                  })}
                </ul>
              )}
              {expanded && <CallHierarchyMessage answer={answer} />}
              {expanded &&
                answer?.kind === "calls" &&
                list(answer.items, branch, [...ancestors, node.key])}
            </li>
          );
        })}
      </ul>
    );
  }

  return list(roots.items, direction, []);
}

export function CallHierarchyMessage({
  answer,
  root = false,
}: {
  answer?: CallHierarchyResult;
  root?: boolean;
}) {
  if (!answer)
    return (
      <output className="block">
        {tr("応答を待っています…", "Waiting for the server…")}
      </output>
    );
  if (answer.kind === "calls")
    return (
      <>
        {!answer.excluded && !answer.items.length && (
          <p className="m-0">
            {root
              ? tr(
                  "この位置に呼び出し階層の対象がありません。",
                  "There is no callable symbol at this position.",
                )
              : tr("呼び出しは見つかりませんでした。", "No calls were found.")}
          </p>
        )}
        {answer.excluded && (
          <p className="m-0">
            {tr(
              "確認できない項目や上限を超えた項目は表示していません。",
              "Some items could not be verified or exceeded the response limits.",
            )}
          </p>
        )}
      </>
    );
  const message = {
    stale: tr(
      "検索対象が変わりました。確認したい宣言や呼び出しにカーソルを置いて、呼び出し階層を更新してください。",
      "The search target changed. Place the cursor on a declaration or call and refresh the call hierarchy.",
    ),
    failed: tr(
      "言語サーバーの応答を取得できませんでした。更新して再検索できます。",
      "Could not get a response from the language server. Refresh to search again.",
    ),
    unsupported: tr(
      "言語サーバーはこの照会に対応していません。",
      "The language server does not support this request.",
    ),
    limit: tr(
      "本文または呼び出し階層が処理の上限を超えました。",
      "The document or call hierarchy exceeded the processing limit.",
    ),
  };
  return (
    <p className="m-0 text-[#ffaaa2]" role="alert">
      {message[answer.kind]}
    </p>
  );
}
