import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import type { PnpmAuditAdvisory } from "./parsePnpmAuditReport.ts";

const PAGE_SIZE = 20;
const severityLabels = {
  critical: tr("重大", "Critical"),
  high: tr("高", "High"),
  moderate: tr("中", "Moderate"),
  low: tr("低", "Low"),
  info: tr("情報", "Info"),
};
const advisoryPaging = {
  label: tr("指摘のページ", "Advisory pages"),
  previous: tr("前の指摘ページ", "Previous advisory page"),
  next: tr("次の指摘ページ", "Next advisory page"),
};
const pathPaging = {
  label: tr("依存経路のページ", "Dependency path pages"),
  previous: tr("前の経路ページ", "Previous path page"),
  next: tr("次の経路ページ", "Next path page"),
};

function useAuditPage<FirstItem extends HTMLElement>() {
  const [page, changePage] = useState(0);
  const firstItem = useRef<FirstItem>(null);
  const previousPage = useRef(page);
  useLayoutEffect(() => {
    if (previousPage.current === page) return;
    previousPage.current = page;
    firstItem.current?.focus();
  }, [page]);
  return { page, firstItem, changePage };
}

function AuditPages({
  page,
  recordCount,
  labels,
  changePage,
}: {
  page: number;
  recordCount: number;
  labels: typeof advisoryPaging;
  changePage: (page: number) => void;
}) {
  const pageCount = Math.ceil(recordCount / PAGE_SIZE);
  if (pageCount <= 1) return null;
  return (
    <nav
      aria-label={labels.label}
      className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
    >
      <button
        type="button"
        disabled={page === 0}
        onClick={() => changePage(page - 1)}
      >
        {labels.previous}
      </button>
      <output>
        {page + 1} / {pageCount}
      </output>
      <button
        type="button"
        disabled={page + 1 === pageCount}
        onClick={() => changePage(page + 1)}
      >
        {labels.next}
      </button>
    </nav>
  );
}

function patchedVersions(fix: PnpmAuditAdvisory["fix"]) {
  if (fix === "unpublished")
    return tr("公開された修正版なし", "No published fix");
  if (fix === "unknown") return tr("不明", "Unknown");
  return <code>{fix.range}</code>;
}

function AdvisoryDetails({ advisory }: { advisory: PnpmAuditAdvisory }) {
  const { page, firstItem, changePage } = useAuditPage<HTMLDivElement>();
  const allPaths = advisory.findings.flatMap(({ version, paths }) =>
    (paths.length ? paths : [undefined]).map((path) => ({ version, path })),
  );
  const pathsByVersion = new Map<string, (string | null | undefined)[]>();
  for (const { version, path } of allPaths.slice(
    page * PAGE_SIZE,
    (page + 1) * PAGE_SIZE,
  )) {
    const shown = pathsByVersion.get(version) ?? [];
    shown.push(path);
    pathsByVersion.set(version, shown);
  }

  return (
    <div className="ps-4 text-xs wrap-anywhere">
      <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        <dt>{tr("影響を受ける版", "Affected versions")}</dt>
        <dd className="m-0">
          <code>{advisory.affectedRange ?? tr("不明", "Unknown")}</code>
        </dd>
        <dt>{tr("修正版情報", "Patched versions")}</dt>
        <dd className="m-0">{patchedVersions(advisory.fix)}</dd>
      </dl>
      <ul className="m-0 list-none p-0">
        {Array.from(pathsByVersion, ([version, paths], versionIndex) => (
          <li className="mt-2" key={version}>
            <div
              ref={versionIndex === 0 ? firstItem : undefined}
              tabIndex={versionIndex === 0 ? -1 : undefined}
              className="rounded-sm focus-visible:outline focus-visible:outline-grove-green"
            >
              {tr("検出された版", "Detected version")}
              {" · "}
              <code>{version}</code>
            </div>
            <div className="mt-1 text-grove-dim">
              {tr("依存経路", "Dependency paths")}
            </div>
            <ul className="m-0 ps-4">
              {paths.map((path, pathIndex) => (
                <li key={pathIndex}>
                  {typeof path === "string" ? (
                    <code>{path.replaceAll(">", " › ")}</code>
                  ) : path === null ? (
                    tr(
                      "この経路は表示できません。",
                      "This path cannot be displayed.",
                    )
                  ) : (
                    tr("記録なし", "None recorded")
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <AuditPages
        page={page}
        recordCount={allPaths.length}
        labels={pathPaging}
        changePage={changePage}
      />
    </div>
  );
}

export function PnpmAuditFindings({
  advisories,
}: {
  advisories: PnpmAuditAdvisory[];
}) {
  const detailsId = useId();
  const { page, firstItem, changePage } = useAuditPage<HTMLButtonElement>();
  const [expanded, setExpanded] = useState<number>();
  return (
    <>
      <ul className="m-0 list-none p-0">
        {advisories
          .slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
          .map((advisory, index) => {
            const open = expanded === index;
            const panel = `${detailsId}-${index}`;
            return (
              <li key={index} className="border-t border-grove-line py-2">
                <button
                  type="button"
                  ref={index === 0 ? firstItem : undefined}
                  aria-expanded={open}
                  aria-controls={panel}
                  className="max-w-full text-start"
                  onClick={() => setExpanded(open ? undefined : index)}
                >
                  {open ? (
                    <ChevronDown aria-hidden className="shrink-0" />
                  ) : (
                    <ChevronRight aria-hidden className="shrink-0" />
                  )}
                  <span className="min-w-0 whitespace-normal wrap-anywhere">
                    <strong>{advisory.moduleName}</strong>
                    {" · "}
                    <span>{severityLabels[advisory.severity]}</span>
                    {advisory.identifier && (
                      <>
                        {" · "}
                        <code>{advisory.identifier}</code>
                      </>
                    )}
                  </span>
                </button>
                <div id={panel}>
                  {open && <AdvisoryDetails advisory={advisory} />}
                </div>
              </li>
            );
          })}
      </ul>
      <AuditPages
        page={page}
        recordCount={advisories.length}
        labels={advisoryPaging}
        changePage={(nextPage) => {
          setExpanded(undefined);
          changePage(nextPage);
        }}
      />
    </>
  );
}
