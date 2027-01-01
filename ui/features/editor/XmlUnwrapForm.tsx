import { useState } from "react";
import { tr } from "../../shared/ja.ts";
import { editorError } from "./editorStyles.ts";
import type {
  XmlEditTarget,
  XmlUnwrapEdit,
  XmlEditPreview,
} from "./xmlEditRequest.ts";

export function XmlUnwrapForm({
  options,
  line,
  pending,
  error,
  clearError,
  preview,
  close,
}: {
  options: XmlEditTarget;
  line: number;
  pending?: boolean;
  error?: string;
  clearError: () => void;
  preview: (edit: XmlUnwrapEdit) => void;
  close: () => void;
}) {
  const [scope, setScope] = useState<XmlUnwrapEdit["scope"]>("single");
  const counts = options.unwrap;
  function choice(value: XmlUnwrapEdit["scope"], label: string, count: number) {
    return (
      <label className="flex items-start gap-2">
        <input
          type="radio"
          name="unwrap-scope"
          className="m-0! mt-0.5! size-4! shrink-0 p-0!"
          checked={scope === value}
          onChange={() => {
            setScope(value);
            if (error) clearError();
          }}
        />
        <span>
          {label} ({count})
        </span>
      </label>
    );
  }
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) preview({ operation: "unwrap", scope });
      }}
    >
      <p className="text-xs wrap-anywhere">
        <code>{`<${options.element}>`}</code> ·{" "}
        {tr(`${line} 行目`, `Line ${line}`)}
      </p>
      <p className="text-xs">
        {tr(
          "内容は残し、タグとその属性を削除します。空の要素は丸ごと削除します。",
          "Keep the contents and remove the tags and their attributes. Empty elements will be removed entirely.",
        )}
      </p>
      <fieldset
        disabled={pending}
        className="m-0 grid min-w-0 gap-2 border-0 p-0"
      >
        <legend className="mb-2">{tr("対象", "Scope")}</legend>
        {choice("single", tr("この要素", "This element"), 1)}
        {counts &&
          counts.siblings > 1 &&
          choice(
            "siblings",
            tr("同名の兄弟", "Same-name siblings"),
            counts.siblings,
          )}
        {counts &&
          counts.file > counts.siblings &&
          choice(
            "file",
            tr("ファイル内の同名要素", "Same-name elements in this file"),
            counts.file,
          )}
      </fieldset>
      {scope === "file" && counts?.rootExcluded && (
        <p className="text-xs">
          {tr(
            "同名のルート要素は残します。",
            "The root element with this name will be kept.",
          )}
        </p>
      )}
      {error && (
        <p role="alert" className={editorError}>
          {error}
        </p>
      )}
      <div className="bar flex-wrap justify-end gap-2">
        {pending && <output>{tr("XML を解析中…", "Analyzing XML…")}</output>}
        <button type="button" onClick={close}>
          {tr("キャンセル", "Cancel")}
        </button>
        <button className="primary" type="submit" disabled={pending}>
          {tr("プレビュー", "Preview")}
        </button>
      </div>
    </form>
  );
}

export function XmlUnwrapSummary({
  summary,
}: {
  summary: NonNullable<XmlEditPreview["unwrap"]>;
}) {
  const { attributes, empty, rootExcluded } = summary;
  return (
    <>
      {(attributes > 0 || empty > 0) && (
        <p className="mt-1 text-xs text-amber-300">
          {tr(
            `削除する属性・名前空間宣言 ${attributes} 件・空の要素 ${empty} 件`,
            `Attributes and namespace declarations to remove: ${attributes} · Empty elements to remove: ${empty}`,
          )}
        </p>
      )}
      {rootExcluded && (
        <p className="mt-1 text-xs">
          {tr(
            "同名のルート要素は残します。",
            "The root element with this name will be kept.",
          )}
        </p>
      )}
    </>
  );
}
