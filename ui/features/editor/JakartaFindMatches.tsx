import type { JpaProjectLocation } from "../../../src/modules/java/jpaProject.ts";
import type { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { editorLocationRow } from "./editorStyles.ts";

export function JakartaFindMatches({
  matches,
  busy,
  open,
}: {
  matches: Extract<
    Awaited<ReturnType<typeof call<"searchJakartaFindFields">>>,
    { kind: "jakartaFind" }
  >["matches"];
  busy: boolean;
  open: (location: JpaProjectLocation) => void;
}) {
  if (!matches.length)
    return (
      <output className="block">
        {tr(
          "Java フィールドを特定できる Jakarta Data の @Find 引数がありません。",
          "No Jakarta Data @Find parameters could be matched to Java fields.",
        )}
      </output>
    );
  return (
    <>
      <p className="mb-1 text-[#9caea5]">
        {tr(
          "作業ツリーの Java ソースで照合した候補です。依存 JAR と検索範囲外の生成ソースは確認していません。",
          "Worktree source candidates. Dependency JARs and generated sources outside the scope are unverified.",
        )}
      </p>
      {matches.some(({ mappedBy }) => mappedBy === "parameterName") && (
        <p className="mb-1 text-[#9caea5]">
          {tr(
            "Java ソース候補は引数名で照合しています。ビルドで引数名を保存する設定（例 javac -parameters）は未確認です。",
            "Name matches require preserved names. Build settings such as javac -parameters are unverified.",
          )}
        </p>
      )}
      <ul className="list-none space-y-1 ps-0">
        {matches.map((field, index) => (
          <li key={index}>
            <span className="block wrap-anywhere text-[#d6e0db]">
              {field.method}{" "}
              {tr(`（${field.methodLine} 行）`, `(line ${field.methodLine})`)}
            </span>
            <button
              type="button"
              className={`${editorLocationRow} aria-disabled:opacity-50`}
              aria-disabled={busy}
              onClick={() => open(field)}
            >
              {field.parameter} → {field.field} · {field.path}
              {tr(`（${field.line} 行）`, ` (line ${field.line})`)}
              {" · "}
              {field.mappedBy === "by"
                ? "@By"
                : tr("Java ソース候補", "Java source candidate")}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
