import { lazy, Suspense, useEffect, useState } from "react";
import type { SarifSourceRevision } from "../../../src/modules/build/sarifSource.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import type { SarifColumns, SarifRegion } from "./parseSarifReport.ts";
import { sarifRange } from "./sarifRange.ts";

const SarifSourceEditor = lazy(async () => ({
  default: (await import("./SarifSourceEditor.tsx")).SarifSourceEditor,
}));

const sourceErrorMessage = {
  repository: tr(
    "レポートのリポジトリをこのセッションと照合できません。",
    "The repository in the report does not match this session.",
  ),
  revision: tr(
    "このリポジトリで確認できるコミット ID またはチェックポイントを指定してください。",
    "Use a commit ID that can be verified in this repository or a session checkpoint.",
  ),
  recordedRevision: tr(
    "レポートに記録されたコミットをこのリポジトリで確認できません。",
    "The recorded commit could not be verified in this repository.",
  ),
  missing: tr(
    "この版にファイルがありません。",
    "This file does not exist in this revision.",
  ),
  symlink: tr(
    "この版のファイルはシンボリックリンクです。",
    "This path is a symbolic link in this revision.",
  ),
  lfs: tr(
    "この版に記録されているのは Git LFS ポインタです。",
    "This revision contains a Git LFS pointer.",
  ),
  transformed: tr(
    "Git の変換設定があるため、解析時の位置を確認できません。",
    "Git text conversion prevents checking the reported location.",
  ),
  unchecked: tr(
    "この版の Git の変換設定を確認できません。",
    "Git text conversion settings could not be checked.",
  ),
  readFailed: tr(
    "ファイルを読み込めません。Git に保存された 8 MiB 以下の UTF-8 テキストを表示できます。",
    "Could not read this file. Grove can display UTF-8 text of 8 MiB or less stored in Git.",
  ),
  range: tr(
    "報告された行や列をこの版の本文と照合できません。",
    "The reported line or columns could not be matched to this revision.",
  ),
};

export function SarifSourcePreview({
  id,
  path,
  revision,
  region,
  columns,
  newlines,
}: {
  id: string;
  path: string;
  revision: SarifSourceRevision;
  region: SarifRegion;
  columns?: SarifColumns;
  newlines?: string[];
}) {
  const [result, setResult] = useState<
    | { error: keyof typeof sourceErrorMessage }
    | { text: string; range: NonNullable<ReturnType<typeof sarifRange>> }
  >();
  useEffect(() => {
    let current = true;
    void call("sarifSource", id, path, revision).then(
      (file) => {
        if (!current) return;
        if (file.unavailable !== undefined) {
          setResult({
            error:
              file.unavailable === "revision" && revision.kind === "recorded"
                ? "recordedRevision"
                : file.unavailable,
          });
          return;
        }
        const range = sarifRange(file.text, region, columns, newlines);
        setResult(range ? { text: file.text, range } : { error: "range" });
      },
      () => {
        if (current) setResult({ error: "readFailed" });
      },
    );
    return () => {
      current = false;
    };
  }, [id, path, revision, region, columns, newlines]);
  const loading = (
    <output className="block">
      {tr("ソースを読み込み中…", "Loading source…")}
    </output>
  );
  return (
    <section
      aria-label={tr("解析ソース", "Analysis source")}
      className="my-2 min-w-0"
    >
      {!result ? (
        loading
      ) : "error" in result ? (
        <p role="alert">{sourceErrorMessage[result.error]}</p>
      ) : (
        <>
          <p className="wrap-anywhere">
            <span>
              {revision.kind === "recorded"
                ? tr(
                    "レポートに記録された版",
                    "Revision recorded in the report",
                  )
                : tr("利用者が指定した版", "User-specified revision")}
            </span>
            {" · "}
            <code>{revision.revision}</code>
          </p>
          <Suspense fallback={loading}>
            <SarifSourceEditor
              path={path}
              text={result.text}
              range={result.range}
            />
          </Suspense>
        </>
      )}
    </section>
  );
}
