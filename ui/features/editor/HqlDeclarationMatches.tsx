import type { JpaProjectLocation } from "../../../src/modules/java/jpaProject.ts";
import type { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { editorLocationRow } from "./editorStyles.ts";

export function HqlDeclarationMatches({
  queries,
  busy,
  open,
}: {
  queries: Extract<
    Awaited<ReturnType<typeof call<"searchHqlDeclarations">>>,
    { kind: "hql" }
  >["queries"];
  busy: boolean;
  open: (location: JpaProjectLocation) => void;
}) {
  return (
    <>
      <p className="mb-1 text-[#9caea5]">
        {tr(
          "同じモジュールの src/main/java にある Java の候補です。依存 JAR や XML のマッピングは確認していません。",
          "Java source candidates within this module’s src/main/java. Dependency JARs and XML mappings are unverified.",
        )}
      </p>
      {queries.length ? (
        <ul className="list-none space-y-2 ps-0">
          {queries.map((query, index) => (
            <li key={index}>
              <span className="block wrap-anywhere text-[#d6e0db]">
                {query.name}{" "}
                {tr(`（${query.line} 行）`, `(line ${query.line})`)}
              </span>
              <ul className="list-none space-y-1 ps-0">
                {[query.entity, ...query.attributes].map(
                  (declaration, index) => (
                    <li key={index}>
                      <button
                        type="button"
                        className={`${editorLocationRow} aria-disabled:opacity-50`}
                        aria-disabled={busy}
                        onClick={() => open(declaration)}
                      >
                        {declaration.name} · {declaration.path}
                        {tr(
                          `（${declaration.line} 行）`,
                          ` (line ${declaration.line})`,
                        )}
                      </button>
                    </li>
                  ),
                )}
              </ul>
            </li>
          ))}
        </ul>
      ) : (
        <output className="block">
          {tr(
            "Java の宣言先を特定できる名前付き HQL がありません。",
            "No named HQL declarations could be matched to Java source.",
          )}
        </output>
      )}
    </>
  );
}
