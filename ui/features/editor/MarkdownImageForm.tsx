import {
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ClipboardEvent,
} from "react";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";

const maxImageResults = 50;
const imageExtension = /(?:^|\/)[^/]+\.(?:png|jpe?g|gif|webp|ico)$/i;

type MarkdownImageFormProps = {
  files: readonly string[];
  initialAlt: string;
  busy: boolean;
  submit: (input: { imagePath: string; alt: string; title: string }) => void;
  cancel?: () => void;
};

function pasteSingleLine(
  event: ClipboardEvent<HTMLInputElement>,
  setValue: (value: string) => void,
) {
  const text = event.clipboardData.getData("text/plain");
  if (!/[\r\n]/.test(text)) return;
  event.preventDefault();
  const input = event.currentTarget;
  input.setRangeText(
    text.replace(/[\r\n]+/g, " "),
    input.selectionStart ?? input.value.length,
    input.selectionEnd ?? input.value.length,
    "end",
  );
  setValue(input.value);
}

export function MarkdownImageForm({
  files,
  initialAlt,
  busy,
  submit,
  cancel,
}: MarkdownImageFormProps) {
  const radioGroup = useId();
  const composing = useRef(false);
  const [query, setQuery] = useState("");
  const [imagePath, setImagePath] = useState("");
  const [alt, setAlt] = useState(initialAlt);
  const [title, setTitle] = useState("");
  const { matches, hasMore } = useMemo(() => {
    const search = query.trim().toLowerCase();
    const matches: string[] = [];
    for (const path of files) {
      if (!imageExtension.test(path) || !path.toLowerCase().includes(search))
        continue;
      if (matches.length === maxImageResults) return { matches, hasMore: true };
      matches.push(path);
    }
    return { matches, hasMore: false };
  }, [files, query]);
  if (imagePath && !matches.includes(imagePath)) setImagePath("");

  function guardComposition(event: KeyboardEvent<HTMLInputElement>) {
    if (
      (event.key === "Enter" || event.key === "Escape") &&
      (composing.current || isCompositionKey(event.nativeEvent))
    ) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  function endComposition() {
    composing.current = false;
  }
  const compositionHandlers = {
    onCompositionStart() {
      composing.current = true;
    },
    onCompositionEnd: endComposition,
    onBlur: endComposition,
    onKeyDown: guardComposition,
  };
  return (
    <form
      className="grid min-w-0 gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (imagePath && !busy && !composing.current)
          submit({ imagePath, alt, title });
      }}
    >
      <fieldset disabled={busy} className="m-0 grid min-w-0 gap-3 border-0 p-0">
        <label>
          {tr("画像を検索", "Find an image")}
          <input
            className="mb-0!"
            data-dialog-initial-focus
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            {...compositionHandlers}
            onPaste={(event) => pasteSingleLine(event, setQuery)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend>{tr("画像ファイル", "Image file")}</legend>
          {matches.length > 0 ? (
            <div className="max-h-[24vh] overflow-auto rounded border border-grove-line">
              {matches.map((path) => (
                <label
                  key={path}
                  className="flex cursor-pointer items-start gap-2 px-2 py-1.5 hover:bg-grove-sel focus-within:bg-grove-sel"
                >
                  <input
                    type="radio"
                    name={radioGroup}
                    className="mt-0.5! mb-0! w-auto! shrink-0 accent-grove-green"
                    checked={path === imagePath}
                    onChange={() => setImagePath(path)}
                  />
                  <span className="font-mono wrap-anywhere">{path}</span>
                </label>
              ))}
            </div>
          ) : (
            <output className="m-0">
              {query.trim()
                ? tr("一致する画像がありません。", "No matching images.")
                : tr(
                    "作業ツリーに挿入できる画像がありません。",
                    "There are no supported images in this worktree.",
                  )}
            </output>
          )}
          {hasMore && (
            <output className="mt-1 mb-0">
              {tr(
                `最初の${maxImageResults}件を表示しています。ファイル名やフォルダー名で絞り込めます。`,
                `Showing the first ${maxImageResults} results. Search by file or folder name to narrow the list.`,
              )}
            </output>
          )}
        </fieldset>
        <label>
          {tr("代替テキスト", "Alternative text")}
          <input
            className="mb-0!"
            value={alt}
            onChange={(event) => setAlt(event.currentTarget.value)}
            {...compositionHandlers}
            onPaste={(event) => pasteSingleLine(event, setAlt)}
          />
        </label>
        <label>
          {tr("タイトル（任意）", "Title (optional)")}
          <input
            className="mb-0!"
            value={title}
            onChange={(event) => setTitle(event.currentTarget.value)}
            {...compositionHandlers}
            onPaste={(event) => pasteSingleLine(event, setTitle)}
          />
        </label>
      </fieldset>
      <footer className="flex flex-wrap justify-end gap-2">
        {cancel && (
          <button type="button" onClick={cancel}>
            {tr("キャンセル", "Cancel")}
          </button>
        )}
        <button type="submit" className="primary" disabled={busy || !imagePath}>
          {tr("挿入", "Insert")}
        </button>
      </footer>
    </form>
  );
}
