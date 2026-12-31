import { Range, type editor } from "monaco-editor/editor/editor.api.js";
import { useState, type RefObject } from "react";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { applyEditorEdits, editsProduceText } from "./applyEditorEdits.ts";
import {
  contentsPlan,
  contentsEdit,
  preservesHeadings,
} from "./markdownContents.ts";

export type ContentsSource = {
  path: string;
  session: string;
  model: editor.ITextModel;
  line: number;
  version: number;
  text: string;
};

// Parsing and mounting all heading controls run synchronously on the editor thread.
const MAX_CONTENTS_CHARACTERS = 512 * 1024;
const MAX_CONTENTS_HEADINGS = 1000;
function prepare({ text, line }: ContentsSource) {
  try {
    if (text.length > MAX_CONTENTS_CHARACTERS)
      return tr(
        "目次は524,288 UTF-16 コード単位までの文書で作成できます。",
        "Contents support documents up to 524,288 UTF-16 code units.",
      );
    const plan = contentsPlan(text, line);
    if (plan.headings.length > MAX_CONTENTS_HEADINGS)
      return tr(
        "目次を作成できるのは見出しが1,000件までの文書です。",
        "Contents support up to 1,000 headings.",
      );
    if (!plan.headings.some(({ label, slug }) => label && slug))
      return tr(
        "リンク先にできる見出しがありません。",
        "No headings have a usable link target.",
      );
    return plan;
  } catch (error) {
    if (error instanceof Error && error.message === "markers")
      return tr(
        "目次の範囲を特定できません。2行の <!-- TOC --> の間が「- [日](#日)」形式の目次か確認してください。",
        "Check that there are exactly two <!-- TOC --> lines with only entries like “- [Day](#day)” between them.",
      );
    return tr(
      "段落の先頭か、段落の間の空行にカーソルを置いてください。",
      "Move the cursor to the start of a paragraph or a blank line between blocks.",
    );
  }
}

export default function MarkdownContentsDialog({
  title,
  source,
  editing,
  available,
  close,
}: {
  title: string;
  source: ContentsSource;
  editing: RefObject<editor.ICodeEditor | null>;
  available: boolean;
  close: () => void;
}) {
  const [{ plan, issue }] = useState(() => {
    const result = prepare(source);
    return typeof result === "string" ? { issue: result } : { plan: result };
  });
  const [excluded, setExcluded] = useState(
    () =>
      new Set(
        plan?.headings.filter(({ omitted }) => omitted).map(({ line }) => line),
      ),
  );
  const [error, setError] = useState("");
  const edit = plan?.headings.some(
    ({ slug, label, line }) => slug && label && !excluded.has(line),
  )
    ? contentsEdit(plan, excluded)
    : undefined;
  function apply() {
    const { model, version, text } = source;
    const pane = editing.current;
    if (
      !edit ||
      !available ||
      !pane ||
      pane.getModel() !== model ||
      model.isDisposed() ||
      version !== model.getVersionId() ||
      text !== model.getValue()
    ) {
      setError(
        tr(
          "本文が変わりました。目次を開き直してください。",
          "The document changed. Reopen the table of contents.",
        ),
      );
      return;
    }
    if (edit.text.length > MAX_CONTENTS_CHARACTERS) {
      setError(
        tr(
          "目次の挿入後に524,288 UTF-16 コード単位を超えます。含める見出しを減らしてください。",
          "The result exceeds 524,288 UTF-16 code units. Include fewer headings.",
        ),
      );
      return;
    }
    if (!plan || !preservesHeadings(plan, edit.text, excluded)) {
      setError(
        tr(
          "見出しの解釈が変わるため反映できません。挿入位置か見出しの選択を変えてください。",
          "The edit would change heading structure. Change the insertion point or selection.",
        ),
      );
      return;
    }
    const edits = edit.changes.map(({ from, to, text }) => ({
      range: Range.fromPositions(
        model.getPositionAt(from),
        model.getPositionAt(to),
      ),
      text,
    }));
    if (
      !editsProduceText(model, edits, edit.text) ||
      !applyEditorEdits(pane, model, "markdown-contents", edits)
    ) {
      setError(
        tr(
          "目次を反映できませんでした。",
          "Could not apply the table of contents.",
        ),
      );
      return;
    }
    close();
  }
  return (
    <Modal title={title} close={close}>
      <section className="dialog relative grid w-[min(740px,calc(100vw-1.5rem))]! min-w-0 gap-3 text-sm">
        <header>
          <h3 className="mb-1!">{title}</h3>
          <p className="m-0 wrap-anywhere">
            {source.path}{" "}
            {plan &&
              (plan.update
                ? tr(
                    `· ${plan.start}〜${plan.end} 行を更新`,
                    `· Replace lines ${plan.start}–${plan.end}`,
                  )
                : tr(
                    `· ${plan.start} 行目に挿入`,
                    `· Insert at line ${plan.start}`,
                  ))}
          </p>
        </header>
        {plan ? (
          <>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <strong>{tr("含める見出し", "Include headings")}</strong>
                <div className="mt-2 max-h-[34vh] overflow-auto">
                  {plan.headings.map(
                    ({ line, depth, label, slug, canToggle }) => (
                      <label
                        key={line}
                        className="flex cursor-pointer items-center gap-2 rounded py-1.5 pr-1 pl-1 hover:bg-grove-sel focus-within:bg-grove-sel"
                      >
                        <input
                          className="m-0! w-auto! shrink-0 accent-grove-green"
                          type="checkbox"
                          disabled={!canToggle}
                          checked={
                            Boolean(slug && label) && !excluded.has(line)
                          }
                          onChange={(event) => {
                            const next = new Set(excluded);
                            if (event.target.checked) next.delete(line);
                            else next.add(line);
                            setError("");
                            setExcluded(next);
                          }}
                        />
                        <span className="font-mono text-xs text-grove-dim">
                          H{depth}
                        </span>
                        <span className="wrap-anywhere">
                          {label || tr("空の見出し", "Empty heading")}
                        </span>
                        <span className="ml-auto text-xs text-grove-dim">
                          {line}
                        </span>
                      </label>
                    ),
                  )}
                </div>
              </div>
              <div className="min-w-0">
                {plan.update && (
                  <details className="mb-2">
                    <summary className="cursor-pointer">
                      {tr("現在の目次", "Current contents")}
                    </summary>
                    <pre className="max-h-[20vh] overflow-auto text-xs whitespace-pre-wrap wrap-anywhere">
                      {plan.lines
                        .slice(plan.start - 1, plan.end)
                        .join(plan.eol)}
                    </pre>
                  </details>
                )}
                <strong>{tr("反映後の目次", "Preview")}</strong>
                {edit ? (
                  <pre className="mt-2 mb-0 max-h-[34vh] overflow-auto rounded bg-grove-dark p-2 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
                    {edit.block}
                  </pre>
                ) : (
                  <output>
                    {tr("見出しを選んでください。", "Select a heading.")}
                  </output>
                )}
              </div>
            </div>
            <p className="m-0">
              {tr(
                "除外した見出しの直前に <!-- omit from toc --> を付けます。選び直すと外れます。",
                "Excluded headings get an <!-- omit from toc --> comment. Selecting them again removes it.",
              )}
            </p>
            {edit?.text === source.text && (
              <output>
                {tr("目次は最新です。", "Contents are up to date.")}
              </output>
            )}
          </>
        ) : (
          <p role="alert">{issue}</p>
        )}
        {error && <p role="alert">{error}</p>}
        <footer className="flex justify-end gap-2">
          <button type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
          {plan && (
            <button
              type="button"
              className="primary"
              disabled={
                !available || !edit || edit.text === source.text || !!error
              }
              onClick={apply}
            >
              {plan.update ? tr("更新", "Update") : tr("挿入", "Insert")}
            </button>
          )}
        </footer>
      </section>
    </Modal>
  );
}
