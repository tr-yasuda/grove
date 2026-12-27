import { useId, useState } from "react";
import type { Point } from "../../../src/store.ts";
import { call } from "../../shared/bridge.ts";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { parseSarifReport } from "./parseSarifReport.ts";
import { SarifFindings } from "./SarifFindings.tsx";

const reportErrorMessage = {
  invalid: tr(
    "有効な SARIF 2.1.0 の JSON を指定してください。",
    "Choose a valid SARIF 2.1.0 JSON file.",
  ),
  tooLarge: tr(
    "SARIF の容量または件数が読み込み上限を超えました。解析対象を絞って出力してください。",
    "The SARIF file or record count exceeds the import limit. Generate a report with a narrower scope.",
  ),
  readFailed: tr(
    "SARIF を読み込めません。作業ツリー内の 8 MiB 以下の通常ファイルを指定してください。",
    "Could not read the SARIF file. Choose a regular file of 8 MiB or less inside the worktree.",
  ),
};

export function SarifReport({
  id,
  points = [],
}: {
  id: string;
  points?: readonly Point[];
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
        {tr("SARIF レポート", "SARIF report")}
      </button>
      <div id={panel}>{open && <ReportBody id={id} points={points} />}</div>
    </section>
  );
}

function ReportBody({ id, points }: { id: string; points: readonly Point[] }) {
  const active = useDialogLifetime();
  const pathHelp = useId();
  const [path, setPath] = useState("");
  const [result, setResult] = useState<
    ReturnType<typeof parseSarifReport> | "reading" | "readFailed"
  >();
  const reading = result === "reading";
  async function readReport() {
    setResult("reading");
    try {
      const text = await call("read", id, path.replace(/^\.\//, ""));
      if (active.current) setResult(parseSarifReport(text));
    } catch {
      if (active.current) setResult("readFailed");
    }
  }
  const error =
    result === "readFailed"
      ? result
      : typeof result === "object" && "error" in result
        ? result.error
        : undefined;
  return (
    <>
      <form
        className="mt-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!reading && path) void readReport();
        }}
      >
        <label className="block">
          {tr("SARIF のパス", "SARIF path")}
          <input
            value={path}
            readOnly={reading}
            required
            spellCheck={false}
            aria-describedby={pathHelp}
            onChange={(event) => {
              setPath(event.target.value);
              setResult(undefined);
            }}
          />
        </label>
        <p id={pathHelp} className="mt-0">
          {tr("作業ツリーからの相対パス", "Path relative to the worktree")}
        </p>
        <button type="submit" aria-disabled={reading || !path}>
          {tr("SARIF を読み込む", "Load SARIF")}
        </button>
      </form>
      {reading && (
        <output className="block">
          {tr("SARIF を読み込み中…", "Loading SARIF…")}
        </output>
      )}
      {error && <p role="alert">{reportErrorMessage[error]}</p>}
      {typeof result === "object" && "findings" in result && (
        <SarifFindings id={id} report={result} points={points} />
      )}
    </>
  );
}
