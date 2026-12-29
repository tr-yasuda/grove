import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { ImpactReport } from "../../../src/modules/impact/api.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { ImpactRoute } from "./ImpactRoute.tsx";
import { SourceCycles } from "./SourceCycles.tsx";

type Props = { session: string; base: string; target: string };
const title = tr("変更の影響範囲", "Change impact");
const SHORT_REVISION_LENGTH = 8;

function Results({
  report,
  revision,
  label,
  session,
}: {
  report: ImpactReport["current"];
  revision: string;
  label: string;
  session: string;
}) {
  const [tests, setTests] = useState(false);
  const [route, setRoute] = useState<string>();
  const visible = tests
    ? report.results.filter((result) => result.test)
    : report.results;
  return (
    <section className="min-w-0 bg-[#141a17] p-2" aria-label={label}>
      <strong title={revision}>
        {label} · {revision.slice(0, SHORT_REVISION_LENGTH)}
      </strong>
      <p>
        {tr("直接", "Direct")} {report.direct} · {tr("間接", "Indirect")}{" "}
        {report.total - report.direct} · {tr("テスト候補", "Test candidates")}{" "}
        {report.tests}
      </p>
      <p
        className={report.omitted || report.unresolved ? "text-amber-300" : ""}
      >
        {tr("解析済み", "Scanned")} {report.parsed} ·{" "}
        {tr("対象内で省略", "Skipped")} {report.omitted} ·{" "}
        {tr("未解決の参照", "Unresolved")} {report.unresolved}
      </p>
      <label className="mt-2 flex w-fit items-center gap-2">
        <input
          type="checkbox"
          className="m-0 size-4 shrink-0 p-0"
          checked={tests}
          onChange={() => setTests(!tests)}
        />
        <span>{tr("テスト候補のみ", "Only test candidates")}</span>
      </label>
      {report.total > report.results.length && (
        <small>
          {tr("表示上限（テスト優先）", "Display limit, tests first")}{" "}
          {report.results.length}
        </small>
      )}
      {!visible.length && (
        <p>
          {tr(
            "該当する参照を検出できませんでした。",
            "No matching references found.",
          )}
        </p>
      )}
      <ol className="mt-2 max-h-80 overflow-auto">
        {visible.map((item) => (
          <li
            key={item.path}
            className="border-t border-grove-line py-2 wrap-anywhere"
          >
            <button
              type="button"
              aria-haspopup="dialog"
              className="max-w-full text-left whitespace-normal wrap-anywhere"
              onClick={() => setRoute(item.path)}
            >
              <code>
                {item.path}:{item.line}
              </code>
            </button>
            <div className="text-xs">
              {item.test && tr("テスト候補 · ", "Test candidate · ")}
              {item.distance === 1
                ? tr("直接", "Direct")
                : tr("間接", "Indirect") +
                  " · " +
                  item.distance +
                  tr("段", " hops")}
            </div>
            <small>
              {tr("参照先", "Imports")} · <code>{item.via}</code>
            </small>
          </li>
        ))}
      </ol>
      {route && (
        <ImpactRoute
          session={session}
          revision={revision}
          revisionLabel={label}
          start={route}
          links={report.links}
          close={() => setRoute(undefined)}
        />
      )}
    </section>
  );
}
function Report({ session, base, target }: Props) {
  const [result, setResult] = useState<ImpactReport>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void call("impact", session, base, target)
      .then((report) => {
        if (active) setResult(report);
      })
      .catch((error) => {
        if (active) setError(String(error));
      });
    return () => {
      active = false;
    };
  }, [session, base, target]);
  if (error)
    return (
      <div role="alert">
        {error} {tr("閉じてから再試行してください。", "Close and try again.")}
      </div>
    );
  if (!result)
    return (
      <output>
        {tr(
          "保存した版の参照を解析中…",
          "Scanning references in saved snapshots…",
        )}
      </output>
    );
  return (
    <>
      <SourceCycles
        report={result.cycles}
        base={result.base}
        target={result.target}
      />
      <p>
        {tr("変更ファイル", "Changed files")} {result.changed} ·{" "}
        {tr(
          "変更ファイル自身を除き、参照元の最短経路を1つずつ表示します。",
          "Shows one shortest route per dependent file. Changed files are excluded.",
        )}
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <Results
          session={session}
          report={result.previous}
          revision={result.base}
          label={tr("比較元", "Before")}
        />
        <Results
          session={session}
          report={result.current}
          revision={result.target}
          label={tr("比較先", "After")}
        />
      </div>
    </>
  );
}
export function ImpactPanel(props: Props) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => setOpen(true)}>
        {tr("影響範囲", "Impact")}
      </button>
      {open &&
        createPortal(
          <Modal title={title} close={close}>
            <div className="dialog w-[min(800px,92vw)] whitespace-normal">
              <div className="bar">
                <strong>{title}</strong>
                <div className="push" />
                <button type="button" onClick={close}>
                  {tr("閉じる", "Close")}
                </button>
              </div>
              <p>
                {tr(
                  "TS・JS の相対参照と Rust の mod・use から推定します。別名、マクロ、実行時に決まる参照は追えない場合があります。検出ゼロでも影響がないとは限りません。テスト候補はパス名から推定します。",
                  "Estimates impact from relative TS/JS imports and Rust mod/use paths. Aliases, macros and runtime references may be missed. Zero matches don’t rule out impact. Test candidates are based on file paths.",
                )}
              </p>
              <Report {...props} />
            </div>
          </Modal>,
          document.body,
        )}
    </>
  );
}
