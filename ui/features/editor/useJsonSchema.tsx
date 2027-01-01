import type { editor } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useState, useRef, type RefObject } from "react";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import { useDismissFileActions } from "./FileActionBar.tsx";
import { JsonSchemaPicker } from "./JsonSchemaPicker.tsx";
import {
  attachJsonSchema,
  selectSchemaWarning,
  type SchemaSource,
  type SchemaStatus,
} from "./jsonSchemaSession.ts";

function statusLabel(status: SchemaStatus) {
  if (typeof status === "number")
    return status === 0
      ? tr("問題なし", "No issues")
      : tr(
          `警告 ${status} 件`,
          status === 1 ? "1 warning" : `${status} warnings`,
        );
  switch (status) {
    case "pending":
      return tr("検査中…", "Checking…");
    case "number":
      return tr(
        "精度を保てない数値があるため検査できません。",
        "Validation stopped because a number would lose precision.",
      );
    case "schema":
      return tr(
        "スキーマの形式を確認してください。",
        "Check the schema format.",
      );
    case "syntax":
      return tr(
        "JSON の構文を直すと検査が再開します。",
        "Fix the JSON syntax to resume validation.",
      );
    case "conflict":
      return tr(
        "本文の $schema と選択先が異なります。",
        "The document’s $schema points elsewhere.",
      );
    case "reference":
      return tr(
        "参照先を確認してください。同じスキーマ内の参照だけを使えます。",
        "Check references. Only references within the schema are supported.",
      );
    case "unsupported":
      return tr(
        "未対応の形式または条件があります。Draft 7 の設定と参照を確認してください。",
        "Unsupported schema or keyword. Check Draft 7 settings and references.",
      );
    case "limit":
      return tr(
        "検査の上限を超えました。本文かスキーマを短くしてください。",
        "Validation limit reached. Shorten the document or schema.",
      );
    case "timeout":
      return tr(
        "検査が時間内に終わりませんでした。スキーマを見直してください。",
        "Validation timed out. Check the schema.",
      );
    case "unavailable":
      return tr(
        "検査を開始できません。スキーマを選び直してください。",
        "Could not check this document. Reselect the schema.",
      );
  }
}
const title = tr("JSON スキーマ", "JSON Schema");
function SchemaAction({
  available,
  open,
}: {
  available: boolean;
  open: () => void;
}) {
  const dismiss = useDismissFileActions();
  return (
    <button
      className={editorAction}
      type="button"
      aria-haspopup="dialog"
      disabled={!available}
      onClick={() => {
        dismiss?.();
        open();
      }}
    >
      {title}
    </button>
  );
}
export function useJsonSchema(
  session: string,
  path: string,
  files: readonly string[] | undefined,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
  available: boolean,
) {
  const [scope, setScope] = useState({ session, path });
  const [open, setOpen] = useState(false);
  const [schema, setSelection] = useState<SchemaSource>();
  const [status, setStatus] = useState<SchemaStatus>("pending");
  if (scope.session !== session || scope.path !== path) {
    setScope({ session, path });
    setOpen(false);
    setSelection(undefined);
  }
  useLayoutEffect(() => {
    if (!available || !schema) return;
    const model = editing.current?.getModel();
    if (model) return attachJsonSchema(model, path, schema, setStatus);
  }, [schema, path, editing, available]);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (!open && returnFocus.current) {
      returnFocus.current = false;
      editing.current?.focus();
    }
  }, [open, editing]);
  return {
    action: <SchemaAction available={available} open={() => setOpen(true)} />,
    panel: available && (
      <>
        {open && (
          <JsonSchemaPicker
            session={session}
            path={path}
            files={files}
            current={schema?.path}
            choose={(next) => {
              returnFocus.current = true;
              setSelection(next);
            }}
            close={() => setOpen(false)}
          />
        )}
        {schema && (
          <div
            className={
              editorPanel + " flex flex-wrap items-center gap-x-2 text-xs"
            }
          >
            <button
              type="button"
              className={editorAction + " min-w-0 max-w-full"}
              onClick={() => setOpen(true)}
              title={schema.path}
            >
              <span className="truncate">
                {title} · {schema.path}
              </span>
            </button>
            <output
              className={
                status === "pending" || status === 0
                  ? "text-grove-muted"
                  : "text-amber-200"
              }
            >
              {typeof status === "number" && status > 0 ? (
                <button
                  type="button"
                  className={editorAction + " text-amber-200! underline"}
                  title={tr("次の警告を選択", "Select next warning")}
                  onClick={() => {
                    if (editing.current) selectSchemaWarning(editing.current);
                  }}
                >
                  {statusLabel(status)}
                </button>
              ) : (
                statusLabel(status)
              )}
            </output>
            <button
              className={editorAction}
              type="button"
              onClick={() => {
                setSelection(undefined);
                editing.current?.focus();
              }}
            >
              {tr("解除", "Detach")}
            </button>
          </div>
        )}
      </>
    ),
  };
}
