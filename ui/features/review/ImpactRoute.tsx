import { useEffect, useState } from "react";
import type { ImpactLink } from "../../../src/modules/impact/graph.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";

const title = tr("参照経路", "Reference path");
const SHORT_REVISION_LENGTH = 8;

function ReferenceLine({
  session,
  revision,
  link,
}: {
  session: string;
  revision: string;
  link: ImpactLink;
}) {
  type Excerpt = Awaited<ReturnType<typeof call<"impactSource">>>;
  const [result, setResult] = useState<Excerpt | null>(null);
  useEffect(() => {
    let active = true;
    void call(
      "impactSource",
      session,
      revision,
      link.path,
      link.referenceLine,
      link.sourceVersion,
    ).then(
      (rows) => {
        if (active) setResult(rows);
      },
      () => {
        if (active) setResult(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [session, revision, link]);

  if (result === null)
    return <output>{tr("参照行を読み込み中…", "Loading source line…")}</output>;
  if (!result)
    return (
      <div role="alert" className="text-amber-300">
        {tr(
          "解析時の参照行を確認できません。影響範囲を開き直してください。",
          "Couldn't verify the source line from the scan. Reopen Change impact.",
        )}
      </div>
    );

  return (
    <section
      aria-label={tr("参照行の抜粋", "Source excerpt")}
      className="my-1 max-h-48 overflow-auto bg-grove-dark p-2 text-xs focus-visible:outline-grove-green"
    >
      <pre className="m-0 whitespace-pre">
        {result.map(({ number, text }) => {
          // Rust line numbers count LF. Show any other embedded line breaks
          // explicitly so those characters do not create extra displayed rows.
          const code = text.replace(
            /[\r\u2028\u2029]/g,
            (character) =>
              "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"),
          );
          return number === link.referenceLine ? (
            <mark className="bg-[#234d39] text-white" key={number}>
              {number} {code}
              {"\n"}
            </mark>
          ) : (
            <span key={number}>
              {number} {code}
              {"\n"}
            </span>
          );
        })}
      </pre>
    </section>
  );
}

export function ImpactRoute({
  session,
  revision,
  revisionLabel,
  start,
  links,
  close,
}: {
  session: string;
  revision: string;
  revisionLabel: string;
  start: string;
  links: ImpactLink[];
  close: () => void;
}) {
  const [selectedPath, setSelectedPath] = useState<string>();
  const byPath = new Map(links.map((link) => [link.path, link]));
  const steps: ImpactLink[] = [];
  let path = start;
  for (let step = byPath.get(path); step; step = byPath.get(path)) {
    steps.push(step);
    path = step.via;
  }
  return (
    <Modal title={title} close={close}>
      <div className="dialog w-[min(660px,92vw)] whitespace-normal">
        <div className="bar">
          <strong>{title}</strong>
          <div className="push" />
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
        <p title={revision}>
          {revisionLabel} ·{" "}
          <code>{revision.slice(0, SHORT_REVISION_LENGTH)}</code>
        </p>
        <ol className="my-2 list-none p-0">
          {steps.map((link) => {
            const selected = selectedPath === link.path;
            return (
              <li key={link.path}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-grove-line bg-[#141a17] p-2">
                  <code className="min-w-0 wrap-anywhere">{link.path}</code>
                  <button
                    type="button"
                    aria-label={tr(
                      `${link.path} の${link.referenceLine}行目`,
                      `Line ${link.referenceLine} in ${link.path}`,
                    )}
                    aria-expanded={selected}
                    onClick={() =>
                      setSelectedPath(selected ? undefined : link.path)
                    }
                  >
                    {tr(
                      `${link.referenceLine}行目`,
                      `Line ${link.referenceLine}`,
                    )}
                  </button>
                  {link.line !== link.referenceLine && (
                    <span className="text-xs text-grove-dim">
                      {tr(
                        `宣言は${link.line}行目`,
                        `Declaration starts at line ${link.line}`,
                      )}
                    </span>
                  )}
                </div>
                {selected && (
                  <ReferenceLine
                    session={session}
                    revision={revision}
                    link={link}
                  />
                )}
                <div className="px-2 py-1 text-xs text-grove-dim">
                  <span className="mr-2" aria-hidden="true">
                    ↓
                  </span>
                  {tr("参照先", "References")}
                </div>
              </li>
            );
          })}
          <li className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm border border-grove-line bg-[#141a17] p-2">
            <code className="min-w-0 wrap-anywhere">{path}</code>
            <span className="text-xs text-grove-dim">
              {tr("変更ファイル", "Changed file")}
            </span>
          </li>
        </ol>
      </div>
    </Modal>
  );
}
