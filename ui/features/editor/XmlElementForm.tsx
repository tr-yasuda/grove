import { useRef, useState, type KeyboardEvent } from "react";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { editorError } from "./editorStyles.ts";
import {
  MAX_XML_EDIT_VALUE_CHARS,
  type XmlEditTarget,
  type XmlChildEdit,
  type XmlWrapEdit,
} from "./xmlEditRequest.ts";

const fieldClass =
  "min-w-0 w-full rounded border border-grove-line bg-[#121514] px-2 py-1 font-mono text-[#d7dfdb]";

function preventCompositionSubmit(event: KeyboardEvent) {
  if (event.key === "Enter" && isCompositionKey(event.nativeEvent))
    event.preventDefault();
}

type ElementEdit = XmlChildEdit | XmlWrapEdit;
export function XmlElementForm({
  mode,
  options,
  pending,
  error,
  clearError,
  preview,
  close,
}: {
  mode: "child" | "wrap";
  options: XmlEditTarget;
  pending?: boolean;
  error?: string;
  clearError: () => void;
  preview: (edit: ElementEdit) => void;
  close: () => void;
}) {
  const [edit, setEdit] = useState<ElementEdit>(
    mode === "wrap"
      ? { operation: "wrap", name: "", contents: false, siblings: false }
      : {
          operation: "child",
          name: "",
          value: "",
          siblings: false,
          skipExisting: true,
        },
  );

  const composing = useRef(false);

  function update(next: ElementEdit) {
    setEdit(next);
    if (error) clearError();
  }

  return (
    <form
      className="grid gap-3"
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending && !composing.current && edit.name) preview(edit);
      }}
    >
      <p className="text-xs wrap-anywhere">
        {tr("対象の要素", "Element")} <code>{options.element}</code>
      </p>
      <fieldset
        className="m-0 grid min-w-0 gap-3 border-0 p-0"
        disabled={pending}
      >
        <label className="grid min-w-0 gap-1">
          {mode === "wrap"
            ? tr("囲む要素名", "Wrapper name")
            : tr("子要素名", "Child element name")}
          <input
            className={fieldClass}
            required
            spellCheck={false}
            onKeyDown={preventCompositionSubmit}
            value={edit.name}
            onChange={(event) =>
              update({ ...edit, name: event.currentTarget.value })
            }
          />
        </label>
        {edit.operation === "wrap" ? (
          <>
            <div className="flex flex-wrap gap-3">
              {[false, true].map((contents) => (
                <label
                  className="flex items-center gap-2"
                  key={String(contents)}
                >
                  <input
                    className="m-0! size-4! shrink-0 p-0!"
                    type="radio"
                    name="wrap-scope"
                    checked={contents === edit.contents}
                    onChange={() => update({ ...edit, contents })}
                  />
                  {contents
                    ? tr("要素の内容", "Element contents")
                    : tr("要素全体", "Entire element")}
                </label>
              ))}
            </div>
            <p className="m-0 text-xs wrap-anywhere">
              {edit.contents
                ? tr(
                    "開始タグと終了タグの間だけを囲みます。",
                    "Wrap only the content between the start and end tags.",
                  )
                : options.isRoot
                  ? tr(
                      "指定した要素が文書の新しいルート要素になります。",
                      "The wrapper becomes the new document root.",
                    )
                  : tr(
                      "指定した要素を新しい親にします。",
                      "Use the wrapper as the new parent.",
                    )}
            </p>
          </>
        ) : (
          <label className="grid min-w-0 gap-1">
            {tr("子要素のテキスト", "Child element text")}
            <textarea
              className={fieldClass}
              rows={2}
              spellCheck={false}
              onKeyDown={preventCompositionSubmit}
              maxLength={MAX_XML_EDIT_VALUE_CHARS}
              value={edit.value}
              onChange={(event) =>
                update({ ...edit, value: event.currentTarget.value })
              }
            />
          </label>
        )}
        {options.hasSiblings && (
          <label className="flex items-start gap-2">
            <input
              className="m-0! mt-0.5! size-4! shrink-0 p-0!"
              type="checkbox"
              checked={edit.siblings}
              onChange={(event) =>
                update({ ...edit, siblings: event.currentTarget.checked })
              }
            />
            <span>
              {mode === "wrap"
                ? tr("同名の兄弟もそれぞれ囲む", "Wrap each same-name sibling")
                : tr("同じ親の同名要素にも適用", "Include same-name siblings")}
            </span>
          </label>
        )}
        {edit.operation === "child" && (
          <label className="flex items-start gap-2">
            <input
              className="m-0! mt-0.5! size-4! shrink-0 p-0!"
              type="checkbox"
              checked={edit.skipExisting}
              onChange={(event) =>
                update({ ...edit, skipExisting: event.currentTarget.checked })
              }
            />
            <span>
              {tr(
                "同名の子要素がある場合は追加しない",
                "Skip elements that already have this child",
              )}
            </span>
          </label>
        )}
      </fieldset>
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
        <button
          type="submit"
          className="primary"
          disabled={pending || !edit.name}
        >
          {tr("プレビュー", "Preview")}
        </button>
      </div>
    </form>
  );
}
