import { useId, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "./editorStyles.ts";
import {
  inspectHttpDraft,
  JAKARTA_PATH_SEPARATOR,
  type RequestDraftParameter,
  type RequestDraftTarget,
} from "./httpDraft.ts";

const field =
  "w-full min-w-0 rounded border border-solid border-grove-line bg-grove-dark px-2 py-1 text-[#e2ebe6]";

export type RequestDraftChoice = { label: string } & (
  | {
      target: RequestDraftTarget & {
        parameters: readonly RequestDraftParameter[];
      };
      problem?: never;
      note?: string;
      goToDeclaration?: () => void;
    }
  | { problem: string; target?: never; note?: never; goToDeclaration?: never }
);

export function RequestDraftForm({
  choices,
  label,
  placeholder,
  baseHint,
  fitDraftToContent = false,
}: {
  choices: readonly RequestDraftChoice[];
  label: string;
  placeholder: string;
  baseHint?: string;
  fitDraftToContent?: boolean;
}) {
  const [operationIndex, selectOperation] = useState("");
  const [base, setBase] = useState("");
  const [values, setValues] = useState<(string | undefined)[]>([]);
  const [copied, setCopied] = useState<{ draft: string; manual: boolean }>();
  const baseHintId = useId();
  const output = useRef<HTMLTextAreaElement>(null);
  const choice = choices[Number.parseInt(operationIndex)];
  const target = choice?.target;
  const parameters = target?.parameters ?? [];
  const preview = target && inspectHttpDraft(target, base.trim(), values);
  const draft = preview?.kind === "ready" ? preview.draft : undefined;
  const jakartaRest = target?.expansion === "jakartaRest";
  const hasPathSeparator =
    (jakartaRest || target?.expansion === "ktor") &&
    parameters.some(
      (parameter, index) =>
        parameter.location === "path" &&
        JAKARTA_PATH_SEPARATOR.test(values[index] ?? ""),
    );

  function changeValue(index: number, value: string | undefined) {
    setValues((current) =>
      parameters.map((_, position) =>
        position === index ? value : current[position],
      ),
    );
    setCopied(undefined);
  }

  async function copyDraft() {
    if (!draft) return;
    try {
      await navigator.clipboard.writeText(draft);
      setCopied({ draft, manual: false });
    } catch {
      const textarea = output.current;
      if (textarea?.value !== draft) return;
      textarea.focus();
      textarea.select();
      setCopied({ draft, manual: true });
    }
  }

  return (
    <div className="grid min-w-0 gap-2">
      <label className="grid min-w-0 gap-1">
        {label}
        <select
          className={`${field} max-w-full`}
          value={operationIndex}
          onChange={(event) => {
            selectOperation(event.currentTarget.value);
            setValues([]);
            setCopied(undefined);
          }}
        >
          <option value="" disabled>
            {placeholder}
          </option>
          {choices.map(({ label }, index) => (
            <option key={label + index} value={index}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {choice?.problem && (
        <p className="m-0 text-[#ffaaa2]">{choice.problem}</p>
      )}
      {choice?.note && <p className="m-0">{choice.note}</p>}
      {choice?.goToDeclaration && (
        <button
          type="button"
          className={`${editorAction} justify-self-start`}
          onClick={choice.goToDeclaration}
        >
          {tr("宣言へ移動", "Go to declaration")}
        </button>
      )}
      {target && (
        <div className="grid min-w-0 gap-1">
          <label className="grid min-w-0 gap-1">
            {tr("ローカルサーバー URL", "Local server URL")}
            <input
              className={`${field} font-mono`}
              placeholder="http://127.0.0.1:3000"
              value={base}
              spellCheck={false}
              aria-describedby={baseHint ? baseHintId : undefined}
              onChange={(event) => {
                setBase(event.currentTarget.value);
                setCopied(undefined);
              }}
            />
          </label>
          {baseHint && (
            <p id={baseHintId} className="m-0">
              {baseHint}
            </p>
          )}
        </div>
      )}
      {target?.expansion === "openFeign" &&
        parameters.some((parameter) => parameter.location === "path") && (
          <p className="m-0">
            {tr(
              "パス変数のスラッシュは区切りになります。送信前に展開後のパスを確認してください。",
              "Slashes in path values separate path segments. Review the expanded path before sending.",
            )}
          </p>
        )}
      {parameters.length > 0 && (
        <div className="grid min-w-0 gap-2 @[340px]:grid-cols-2">
          {parameters.map(({ name, location, type }, index) => {
            const sendEmpty = values[index] === "";
            const allowEmpty = location === "query" && type === "string";
            return (
              <div
                key={`${location}:${name}`}
                className="grid min-w-0 content-start gap-1"
              >
                <label className="grid min-w-0 gap-1">
                  <span>
                    {location === "path"
                      ? tr("パス", "Path")
                      : tr("クエリ", "Query")}{" "}
                    <code>{name}</code>
                  </span>
                  <input
                    className={`${field} font-mono`}
                    value={values[index] ?? ""}
                    spellCheck={false}
                    aria-required={!sendEmpty}
                    disabled={sendEmpty}
                    onChange={(event) =>
                      changeValue(index, event.currentTarget.value || undefined)
                    }
                  />
                </label>
                {allowEmpty && (
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={sendEmpty}
                      name={name}
                      onChange={(event) =>
                        changeValue(
                          index,
                          event.currentTarget.checked ? "" : undefined,
                        )
                      }
                    />
                    {tr(
                      `${name} に空文字を使う`,
                      `Use an empty value for ${name}`,
                    )}
                  </label>
                )}
              </div>
            );
          })}
        </div>
      )}
      {target &&
        parameters.every((_, index) => values[index] !== undefined) &&
        base.trim() &&
        !draft && (
          <p
            className="m-0 text-[#ffaaa2]"
            role={preview?.kind === "overlappingPath" ? "alert" : undefined}
          >
            {preview?.kind === "overlappingPath"
              ? tr(
                  "このパスは同じ HTTP メソッドの別の宣言にも一致します。",
                  "This path also matches another declaration for the same HTTP method.",
                )
              : hasPathSeparator
                ? tr(
                    "パス変数にはスラッシュを含められません。",
                    "Path values cannot contain slashes.",
                  )
                : tr(
                    "http://localhost、http://127.0.0.1、http://[::1] のいずれかの URL と、パスやパラメーターの形式を確認してください。",
                    "Use http://localhost, http://127.0.0.1, or http://[::1], and check the path and parameter formats.",
                  )}
          </p>
        )}
      {draft && (
        <>
          <label className="grid min-w-0 gap-1">
            {tr(".http 下書き", ".http draft")}
            <textarea
              className={`${field} resize-none font-mono ${jakartaRest || fitDraftToContent ? "min-h-[4rem] max-h-[9rem] [field-sizing:content]" : ""}`}
              ref={output}
              readOnly
              rows={3}
              spellCheck={false}
              value={draft}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="primary"
              onClick={() => void copyDraft()}
            >
              {tr("下書きをコピー", "Copy draft")}
            </button>
            {copied?.draft === draft && (
              <output>
                {copied.manual
                  ? tr(
                      "下書きを選択しました。Ctrl/Cmd+C でコピーしてください。",
                      "Draft selected. Press Ctrl/Cmd+C to copy.",
                    )
                  : tr(
                      ".http ファイルに貼り付けてください。",
                      "Paste into a .http file.",
                    )}
              </output>
            )}
          </div>
        </>
      )}
    </div>
  );
}
