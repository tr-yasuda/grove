import { useId, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { CoverageFiles } from "./CoverageFiles.tsx";
import { parseLcov } from "./lcov.ts";

export function CoverageReport({ id }: { id: string }) {
  const active = useDialogLifetime();
  const panel = useId();
  const pathHelp = useId();
  const [open, setOpen] = useState(false);
  const [path, setPath] = useState("coverage/lcov.info");
  const [reading, setReading] = useState(false);
  const [result, setResult] = useState<ReturnType<typeof parseLcov>>();
  const [readFailed, setReadFailed] = useState(false);

  async function readReport() {
    setReading(true);
    setResult(undefined);
    setReadFailed(false);
    try {
      const text = await call("read", id, path.replace(/^\.\//, ""));
      if (active.current) setResult(parseLcov(text));
    } catch {
      if (active.current) setReadFailed(true);
    } finally {
      if (active.current) setReading(false);
    }
  }

  return (
    <section className="mb-3 border-b border-grove-line pb-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        {tr("カバレッジレポート", "Coverage report")}
      </button>
      <div id={panel}>
        {open && (
          <>
            <form
              className="mt-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!reading && path) void readReport();
              }}
            >
              <label>
                {tr("レポートのパス", "Report path")}
                <input
                  value={path}
                  readOnly={reading}
                  required
                  spellCheck={false}
                  aria-describedby={pathHelp}
                  onChange={(event) => {
                    setPath(event.target.value);
                    setResult(undefined);
                    setReadFailed(false);
                  }}
                />
              </label>
              <p id={pathHelp} className="mb-2">
                {tr(
                  "作業ツリーからの相対パスで LCOV ファイルを指定します。",
                  "Enter the path to an LCOV file relative to this worktree.",
                )}
              </p>
              <button
                type="submit"
                className="border border-grove-line"
                aria-disabled={reading || !path}
              >
                {tr("レポートを読み込む", "Load report")}
              </button>
            </form>
            {reading && (
              <output className="block text-xs text-grove-dim">
                {tr("読み込み中…", "Loading…")}
              </output>
            )}
            {readFailed && (
              <p role="alert" className="mt-2">
                {tr(
                  "レポートを読み込めませんでした。作業ツリー内のパスを確認してください。8 MiB を超える場合は対象を絞って出力し直してください。",
                  "Could not read the report. Check the path in this worktree. If the file exceeds 8 MiB, generate a smaller report.",
                )}
              </p>
            )}
            {result && "error" in result && (
              <p role="alert" className="mt-2">
                {result.error === "tooLarge"
                  ? tr(
                      "レポートの記録が多すぎます。対象を絞って出力してください。",
                      "Too many records. Generate a report for a smaller set of files.",
                    )
                  : tr(
                      "有効な LCOV レポートを読み込んでください。",
                      "Load a valid LCOV report.",
                    )}
              </p>
            )}
            {result && "files" in result && (
              <CoverageFiles files={result.files} />
            )}
          </>
        )}
      </div>
    </section>
  );
}
