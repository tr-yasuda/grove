import { useState } from "react";
import type { SpringConfiguration } from "../../../src/modules/editor/springMetadata.ts";
import type { SpringProperty } from "../../../src/modules/editor/springMetadataDocument.ts";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { springPropertyValue } from "./springPropertiesText.ts";

const MAX_VISIBLE_SUGGESTIONS = 60;

export const springSuggestionsLabel = () =>
  tr("Spring Boot 設定候補", "Spring Boot suggestions");

export type SpringFeedback = "cursor" | "changed" | "checking";

function feedbackMessage(
  feedback: SpringFeedback | undefined,
  configuration: SpringConfiguration | undefined,
  count: number,
) {
  if (feedback === "cursor")
    return tr(
      "キーか値にカーソルを1つ置くと候補を開けます。コメント、継続行、変数参照では使えません。",
      "Place one cursor in a key or value. Suggestions are unavailable in comments, continued lines, and placeholders.",
    );
  if (feedback === "changed")
    return tr(
      "メタデータまたはエディターが変わりました。閉じて候補を開き直してください。",
      "The metadata or editor changed. Close and reopen suggestions.",
    );
  if (feedback === "checking")
    return tr("現在の候補を確認中…", "Checking the current suggestion…");
  if (!configuration)
    return tr("設定メタデータを読み込み中…", "Reading configuration metadata…");
  if (configuration.kind === "missing")
    return tr(
      "このモジュールの Spring Boot 設定メタデータが見つかりません。",
      "No Spring Boot configuration metadata was found in this module.",
    );
  if (configuration.kind === "unavailable")
    return tr(
      "設定メタデータを読み込めません。JSON とファイルの配置を確認してください。",
      "Could not read configuration metadata. Check the JSON and its location.",
    );
  if (!count)
    return tr("一致する候補がありません。", "No matching suggestions.");
  if (count > MAX_VISIBLE_SUGGESTIONS)
    return tr(
      `候補を ${MAX_VISIBLE_SUGGESTIONS} 件まで表示します。入力して絞り込めます。`,
      `Showing up to ${MAX_VISIBLE_SUGGESTIONS} suggestions. Type to narrow the list.`,
    );
}

export function SpringPropertiesDialog({
  prefix,
  propertyName,
  configuration,
  feedback,
  choose,
  close,
}: {
  prefix: string;
  propertyName?: string;
  configuration: SpringConfiguration | undefined;
  feedback?: SpringFeedback;
  choose: (text: string) => void;
  close: () => void;
}) {
  const [filter, setFilter] = useState(prefix);
  const properties =
    configuration?.kind === "ready" ? configuration.properties : [];
  const valueProperty = propertyName
    ? findValueProperty(properties, propertyName)
    : undefined;
  const search = filter.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(search);
  const keys = propertyName ? [] : matchingKeyProperties(properties, search);
  const values = new Map<string, { label: string; description?: string }>();
  if (valueProperty?.deprecation?.level !== "error") {
    for (const item of valueProperty?.values ?? []) {
      const text = springPropertyValue(item.value);
      const label = String(item.value);
      if (text !== undefined && matches(label))
        values.set(text, { label, description: item.description });
    }
  }
  const message = feedbackMessage(
    feedback,
    configuration,
    keys.length + values.size,
  );
  const title = springSuggestionsLabel();
  const canChoose =
    configuration?.kind === "ready" &&
    !feedback &&
    (keys.length > 0 || values.size > 0);
  const showTarget = feedback !== "cursor" && feedback !== "changed";
  return (
    <Modal title={title} close={close}>
      <section className="dialog relative max-w-[calc(100vw-1.5rem)]">
        <header className="flex items-start justify-between gap-3">
          <h3>{title}</h3>
          <button type="button" onClick={close} className="shrink-0">
            {tr("閉じる", "Close")}
          </button>
        </header>
        {propertyName && showTarget && (
          <div className="mb-2 wrap-anywhere">
            <code>{propertyName}</code>
            {valueProperty && <PropertyDetails item={valueProperty} />}
          </div>
        )}
        {showTarget && (configuration?.kind === "ready" || !configuration) && (
          <input
            aria-label={tr("候補を絞り込む", "Filter suggestions")}
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
          />
        )}
        {message && (
          <output className="my-2 block text-xs text-grove-dim">
            {message}
          </output>
        )}
        {canChoose && (
          <ul className="m-0 grid list-none gap-1.5 p-0">
            {keys.slice(0, MAX_VISIBLE_SUGGESTIONS).map((item) => (
              <li
                key={item.name}
                className="min-w-0 rounded border border-grove-line p-2 wrap-anywhere"
              >
                {item.deprecation?.level === "error" ? (
                  <code>{item.name}</code>
                ) : (
                  <button
                    type="button"
                    className="max-w-full whitespace-normal!"
                    onClick={() => choose(item.name)}
                  >
                    <code>{item.name}</code>
                  </button>
                )}
                <PropertyDetails item={item} choose={choose} />
              </li>
            ))}
            {[...values]
              .slice(0, MAX_VISIBLE_SUGGESTIONS)
              .map(([text, { label, description }]) => (
                <li
                  key={text}
                  className="min-w-0 rounded border border-grove-line p-2 wrap-anywhere"
                >
                  <button
                    type="button"
                    className="max-w-full whitespace-normal!"
                    onClick={() => choose(text)}
                  >
                    <code>{label || tr("空文字列", "Empty string")}</code>
                  </button>
                  {description && <p className="mt-1 mb-0">{description}</p>}
                </li>
              ))}
          </ul>
        )}
      </section>
    </Modal>
  );
}

function PropertyDetails({
  item,
  choose,
}: {
  item: SpringProperty;
  choose?: (text: string) => void;
}) {
  const deprecation = item.deprecation;
  const replacement = deprecation?.replacement;
  return (
    <>
      {item.type && (
        <code className="ml-2 text-xs text-grove-dim">{item.type}</code>
      )}
      {item.description && <p className="mt-1 mb-0">{item.description}</p>}
      {deprecation && (
        <div className="mt-1 grid justify-items-start gap-1 text-xs">
          <span className="text-[#eec28f]">
            {deprecation.level === "error"
              ? tr("廃止", "Removed")
              : tr("非推奨", "Deprecated")}
            {deprecation.since && ` · ${deprecation.since}`}
          </span>
          {deprecation.reason && <span>{deprecation.reason}</span>}
          {replacement &&
            (choose ? (
              <button
                type="button"
                className="max-w-full whitespace-normal!"
                onClick={() => choose(replacement)}
              >
                {tr(`${replacement} を使う`, `Use ${replacement}`)}
              </button>
            ) : (
              <span>
                {tr(
                  `代替キー ${replacement}`,
                  `Replacement key ${replacement}`,
                )}
              </span>
            ))}
        </div>
      )}
    </>
  );
}

function matchingKeyProperties(properties: SpringProperty[], search: string) {
  const matches = properties.filter((item) =>
    item.name.toLowerCase().includes(search),
  );
  if (matches.length) return matches;
  const alias = findValueProperty(properties, search);
  return alias ? [alias] : [];
}

function findValueProperty(properties: SpringProperty[], name: string) {
  const exact = properties.find((item) => item.name === name);
  if (exact) return exact;

  // Keep dots because they delimit separate elements in Spring Boot's property names.
  const normalize = (key: string) => key.replace(/[-_]/g, "").toLowerCase();
  const normalized = normalize(name);
  const matches = properties.filter(
    (item) => normalize(item.name) === normalized,
  );
  return matches.length === 1 ? matches[0] : undefined;
}
