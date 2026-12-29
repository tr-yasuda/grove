import { useState } from "react";
import type {
  BundleRow,
  BundleValue,
  PropertyDefinition,
} from "../../../src/modules/resourceBundles/contracts.ts";
import { tr } from "../../shared/ja.ts";

export type OpenBundleDefinition = (
  value: BundleValue,
  definition: PropertyDefinition,
) => void;
const textClass = "whitespace-pre-wrap wrap-anywhere";
const DEFINITIONS_PER_PAGE = 6;
const cellClass = "border-b border-grove-line px-2 py-2 align-top";

function valueText(value: string) {
  return value === "" ? (
    <span className="text-grove-dim">{tr("空値", "Empty value")}</span>
  ) : (
    <span className={textClass}>{value}</span>
  );
}

function DefinitionLinks({
  value,
  open,
}: {
  value: BundleValue;
  open: OpenBundleDefinition;
}) {
  const count = value.definitions.length;
  const pages = Math.ceil(count / DEFINITIONS_PER_PAGE);
  const [page, setPage] = useState(pages - 1);
  const start = page * DEFINITIONS_PER_PAGE;
  const definitions = value.definitions.slice(
    start,
    start + DEFINITIONS_PER_PAGE,
  );
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
      {value.definitions.length > 1 && (
        <span className="text-amber-200">
          {tr(
            `重複 ${value.definitions.length} 件`,
            `${value.definitions.length} definitions`,
          )}
        </span>
      )}
      {definitions.map((definition) => (
        <button
          key={definition.line}
          type="button"
          className="max-w-full wrap-anywhere text-left font-mono text-[11px] text-[#a7d5b7] underline decoration-[#527361] underline-offset-2 hover:text-white"
          onClick={() => open(value, definition)}
          title={value.file.path}
        >
          {value.file.path.split("/").at(-1)} ·{" "}
          {tr(`${definition.line} 行`, `line ${definition.line}`)}
        </button>
      ))}
      {pages > 1 && (
        <span className="flex items-center gap-2 text-[11px] text-grove-dim">
          <button
            type="button"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            {tr("前の定義", "Previous definitions")}
          </button>
          <output>
            {page + 1} / {pages}
          </output>
          <button
            type="button"
            disabled={page + 1 === pages}
            onClick={() => setPage(page + 1)}
          >
            {tr("次の定義", "Next definitions")}
          </button>
        </span>
      )}
    </div>
  );
}

export function BundleTable({
  rows,
  open,
  baseOnly = false,
}: {
  baseOnly?: boolean;
  rows: BundleRow[];
  open: OpenBundleDefinition;
}) {
  return (
    <table className="w-full table-fixed border-collapse text-left text-[13px]">
      <thead className="sticky top-0 bg-[#202a24] text-xs text-[#c3d2cb]">
        <tr>
          <th scope="col" className="w-[24%] px-2 py-2">
            {tr("キー", "Key")}
          </th>
          <th scope="col" className="w-[34%] px-2 py-2">
            {tr("基準文", "Base text")}
          </th>
          <th scope="col" className="px-2 py-2" hidden={baseOnly}>
            {tr("選んだロケール", "Selected locale")}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(
          ({
            key,
            base,
            explicit,
            effective,
            priorBase,
            translationUnchanged,
            otherDuplicates,
          }) => {
            const usesBase =
              effective && effective.file.path === base?.file.path;
            const usesOtherFile =
              effective &&
              !usesBase &&
              effective.file.path !== explicit?.file.path;
            const shadowed =
              explicit && effective?.file.path !== explicit.file.path;
            return (
              <tr key={key}>
                <th
                  scope="row"
                  className={`${cellClass} ${textClass} font-mono font-normal text-[#d6e2d9]`}
                >
                  {key || tr("（空のキー）", "(Empty key)")}
                </th>
                <td className={cellClass}>
                  {base ? (
                    <>
                      {valueText(base.value)}
                      <DefinitionLinks value={base} open={open} />
                    </>
                  ) : (
                    <span className="text-grove-dim">
                      {tr("基準側にキーなし", "No key in base")}
                    </span>
                  )}
                  {priorBase && (
                    <div className="mt-2 border-l border-grove-line pl-2 text-grove-dim">
                      <div>{tr("変更前", "Before")}</div>
                      {valueText(priorBase.value)}
                      <DefinitionLinks value={priorBase} open={open} />
                    </div>
                  )}
                </td>
                <td className={cellClass} hidden={baseOnly}>
                  {translationUnchanged && (
                    <div className="mb-1 text-amber-200">
                      {tr(
                        "基準文が変わり、訳文は同じ",
                        "Base text changed, translation stayed the same",
                      )}
                    </div>
                  )}
                  {!base && (explicit || effective) && (
                    <div className="text-amber-200">
                      {tr("ロケール側のみ", "Locale only")}
                    </div>
                  )}
                  {usesBase ? (
                    <div className="text-amber-200">
                      {tr(
                        "訳なし・基準文を使用",
                        "Missing translation · uses base text",
                      )}
                    </div>
                  ) : usesOtherFile ? (
                    <div>
                      <div className="text-grove-dim">
                        {tr("候補から継承", "Inherited from candidate")}
                      </div>
                      {valueText(effective.value)}
                      <DefinitionLinks value={effective} open={open} />
                    </div>
                  ) : (
                    !effective && (
                      <div className="text-amber-200">
                        {tr("定義なし", "Missing")}
                      </div>
                    )
                  )}
                  {explicit && (
                    <div
                      className={
                        shadowed
                          ? "mt-2 border-l border-grove-line pl-2"
                          : undefined
                      }
                    >
                      <div className="text-grove-dim">
                        {shadowed
                          ? tr(
                              "明示定義・候補順では使われない",
                              "Explicit · not selected by candidate order",
                            )
                          : tr("明示定義", "Explicit definition")}
                      </div>
                      {valueText(explicit.value)}
                      <DefinitionLinks value={explicit} open={open} />
                    </div>
                  )}
                  {otherDuplicates.map((value) => (
                    <DefinitionLinks
                      key={value.file.path}
                      value={value}
                      open={open}
                    />
                  ))}
                </td>
              </tr>
            );
          },
        )}
      </tbody>
    </table>
  );
}
