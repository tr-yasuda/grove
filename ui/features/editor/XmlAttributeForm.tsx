import { useId, useRef, useState, type KeyboardEvent } from "react";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { editorError } from "./editorStyles.ts";
import {
  MAX_XML_ATTRIBUTE_VALUE_CHARS,
  type XmlAttributeEdit,
  type XmlAttributeTarget,
} from "./xmlAttributeRequest.ts";

const fieldClass =
  "min-w-0 w-full rounded border border-grove-line bg-[#121514] px-2 py-1 font-mono text-[#d7dfdb]";

function preventCompositionSubmit(event: KeyboardEvent) {
  if (event.key === "Enter" && isCompositionKey(event.nativeEvent))
    event.preventDefault();
}

function valueForInput(value: string) {
  // HTML textareas normalize CR to LF before exposing their value.
  return value.includes("\r")
    ? value.replaceAll("\\", "\\\\").replaceAll("\r", "\\r")
    : value;
}

export function XmlAttributeForm({
  options,
  pending,
  error,
  clearError,
  preview,
  close,
}: {
  options: XmlAttributeTarget;
  pending?: boolean;
  error?: string;
  clearError: () => void;
  preview: (edit: XmlAttributeEdit) => void;
  close: () => void;
}) {
  const first = options.attributes[0];
  const [edit, setEdit] = useState<XmlAttributeEdit>(() => ({
    operation: first ? "change" : "add",
    name: first?.name ?? "",
    value: valueForInput(first?.value ?? ""),
    siblings: false,
  }));
  const composing = useRef(false);
  const escapeHint = useId();
  const current = options.attributes.find(({ name }) => name === edit.name);
  const escapedValue =
    edit.operation === "change" && current?.value.includes("\r");

  function update(next: XmlAttributeEdit) {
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
        if (pending || composing.current || !edit.name) return;
        const value = escapedValue
          ? edit.value.replace(/\\([\\r])/gu, (_, escape: string) =>
              escape === "r" ? "\r" : "\\",
            )
          : edit.value;
        preview({ ...edit, value });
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
          {tr("操作", "Operation")}
          <select
            className={fieldClass}
            value={edit.operation}
            onChange={(event) => {
              const operation = event.currentTarget.value;
              if (operation === "add")
                update({ ...edit, operation, name: "", value: "" });
              else if (
                first &&
                (operation === "change" || operation === "remove")
              ) {
                update({
                  ...edit,
                  operation,
                  name: first.name,
                  value:
                    operation === "change" ? valueForInput(first.value) : "",
                });
              }
            }}
          >
            <option value="change" disabled={!first}>
              {tr("値を変更", "Change value")}
            </option>
            <option value="add">
              {tr("欠けている属性を追加", "Add missing attribute")}
            </option>
            <option value="remove" disabled={!first}>
              {tr("属性を削除", "Remove attribute")}
            </option>
          </select>
        </label>
        <label className="grid min-w-0 gap-1">
          {tr("属性名", "Attribute name")}
          {edit.operation === "add" ? (
            <input
              className={fieldClass}
              value={edit.name}
              spellCheck={false}
              onKeyDown={preventCompositionSubmit}
              required
              onChange={(event) =>
                update({ ...edit, name: event.currentTarget.value })
              }
            />
          ) : (
            <select
              className={fieldClass}
              value={edit.name}
              onChange={(event) => {
                const attribute = options.attributes.find(
                  ({ name }) => name === event.currentTarget.value,
                );
                if (attribute)
                  update({
                    ...edit,
                    name: attribute.name,
                    value:
                      edit.operation === "change"
                        ? valueForInput(attribute.value)
                        : "",
                  });
              }}
            >
              {options.attributes.map(({ name }) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          )}
        </label>
        {edit.operation === "remove" ? (
          <div className="grid min-w-0 gap-1">
            {tr("現在の値", "Current value")}
            <code className="max-h-16 overflow-auto whitespace-pre-wrap wrap-anywhere">
              {current?.value || '""'}
            </code>
          </div>
        ) : (
          <label className="grid min-w-0 gap-1">
            {tr("新しい値", "New value")}
            <textarea
              rows={2}
              aria-describedby={escapedValue ? escapeHint : undefined}
              className={fieldClass}
              spellCheck={false}
              onKeyDown={preventCompositionSubmit}
              maxLength={
                escapedValue
                  ? 2 * MAX_XML_ATTRIBUTE_VALUE_CHARS
                  : MAX_XML_ATTRIBUTE_VALUE_CHARS
              }
              value={edit.value}
              onChange={(event) =>
                update({ ...edit, value: event.currentTarget.value })
              }
            />
          </label>
        )}
        {escapedValue && (
          <p id={escapeHint} className="text-xs">
            {tr(
              "この値では CR を \\r、バックスラッシュを \\\\ と入力します。",
              "In this value, enter \\r for a carriage return and \\\\ for a backslash.",
            )}
          </p>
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
              {tr("同じ親の同名要素にも適用", "Include same-name siblings")}
            </span>
          </label>
        )}
        {edit.siblings && edit.operation !== "add" && (
          <p className="text-xs">
            {tr(
              "現在の属性値が一致する要素だけが変わります。",
              "Only elements with the same current attribute value will change.",
            )}
          </p>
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
