import { useId, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { XmlTestResults } from "./XmlTestResults.tsx";
import {
  parseXmlTestReport,
  type XmlTestReportResult,
} from "./parseTestReport.ts";

const parseErrorMessage = {
  invalid: tr(
    "JUnit または TestNG の XML レポートを指定してください。ファイルが生成中の場合は完了後に読み直してください。",
    "Choose a JUnit or TestNG XML report. If the report is still being generated, load it again when it is ready.",
  ),
  untrustedDeclaration: tr(
    "DOCTYPE や XML 宣言以外の処理命令を含むレポートは読み込めません。",
    "Reports with a DOCTYPE or processing instructions other than the XML declaration cannot be loaded.",
  ),
  fragmented: tr(
    "分割された TestNG レポートです。fileFragmentationLevel を 1 にして生成し直してください。",
    "This TestNG report is split across files. Generate it again with fileFragmentationLevel set to 1.",
  ),
  tooLarge: tr(
    "レポートが大きすぎます。対象を絞って生成し直してください。",
    "The report is too large. Generate a report for fewer tests.",
  ),
};

type GradleDebugControls = { busy: boolean; started: (close: boolean) => void };

export function XmlTestReport({
  id,
  gradle,
}: {
  id: string;
  gradle?: GradleDebugControls;
}) {
  const panel = useId();
  const [open, setOpen] = useState(false);
  return (
    <section className="mb-3 border-b border-grove-line pb-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        {tr("XML テストレポート", "XML test report")}
      </button>
      <div id={panel}>
        {open && <XmlTestReportBody id={id} gradle={gradle} />}
      </div>
    </section>
  );
}

function XmlTestReportBody({
  id,
  gradle,
}: {
  id: string;
  gradle?: GradleDebugControls;
}) {
  const active = useDialogLifetime();
  const pathHelp = useId();
  const [path, setPath] = useState("");
  const [result, setResult] = useState<
    XmlTestReportResult | "reading" | "readFailed"
  >();
  const [gradleReport, setGradleReport] = useState<{
    path: string;
    content: string;
  }>();
  const reading = result === "reading";
  const loaded = typeof result === "object" && "tests" in result;

  async function readReport() {
    setResult("reading");
    try {
      const relativePath = path.replace(/^\.\//, "");
      const text = await call("read", id, relativePath);
      if (active.current) {
        setResult(parseXmlTestReport(text));
        setGradleReport(
          /(?:^|\/)build\/test-results\/[\w-]+\/TEST-[^/]+\.xml$/u.test(
            relativePath,
          )
            ? { path: relativePath, content: text }
            : undefined,
        );
      }
    } catch {
      if (active.current) setResult("readFailed");
    }
  }

  return (
    <>
      <form
        className="mt-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!reading && path) void readReport();
        }}
      >
        <label>
          {tr("XML レポートのパス", "XML report path")}
          <input
            aria-describedby={pathHelp}
            value={path}
            readOnly={reading}
            spellCheck={false}
            required
            onChange={(event) => {
              setPath(event.target.value);
              setResult(undefined);
            }}
          />
        </label>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <button
            type="submit"
            className="border border-grove-line"
            aria-disabled={reading || !path}
          >
            {loaded
              ? tr("XML を再読み込み", "Reload XML")
              : tr("XML を読み込む", "Load XML")}
          </button>
          <p id={pathHelp} className="m-0">
            {tr(
              "作業ツリーからの相対パス（JUnit XML・TestNG）",
              "Path relative to the worktree (JUnit XML or TestNG)",
            )}
          </p>
        </div>
      </form>
      {reading && (
        <output className="mt-2 block text-xs text-grove-dim">
          {tr("XML を読み込み中…", "Loading XML…")}
        </output>
      )}
      {result === "readFailed" && (
        <p role="alert" className="mt-2">
          {tr(
            "レポートを読み込めませんでした。作業ツリー内のパスと生成完了を確認してください。ファイルが 8 MiB を超える場合は、対象を絞って生成し直してください。",
            "Could not read the report. Check the worktree path and make sure generation is complete. For files over 8 MiB, generate a report for fewer tests.",
          )}
        </p>
      )}
      {typeof result === "object" && "error" in result && (
        <p role="alert" className="mt-2">
          {parseErrorMessage[result.error]}
        </p>
      )}
      {loaded && (
        <>
          {result.countMismatch && (
            <output className="mt-2 block text-xs text-grove-dim">
              {result.format === "testng"
                ? tr(
                    "XML の集計値と明細の件数が異なります。表示した件数は実行記録から数えています。",
                    "The XML totals differ from the number of records. The counts shown here come from the invocation records.",
                  )
                : tr(
                    "XML の集計値と明細の件数が異なります。再試行を含むレポートでは、試行単位で集計される場合があります。",
                    "The XML totals differ from the test case counts. Reports with retries may count attempts.",
                  )}
            </output>
          )}
          <XmlTestResults
            session={id}
            report={result}
            gradle={
              result.format === "junit" && gradle && gradleReport
                ? { ...gradle, ...gradleReport }
                : undefined
            }
          />
        </>
      )}
    </>
  );
}
