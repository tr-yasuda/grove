import { useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { parseSnippetBundle } from "./snippetBundle.ts";
import {
  importProfileSnippets,
  MAX_SNIPPETS,
  profileSnippets,
  type Snippet,
} from "./snippetStorage.ts";
import { useSnippetUnloadWarning } from "./useSnippetUnloadWarning.ts";

type ImportRow = { received: Snippet; existing?: Snippet };

export function SnippetImport({
  updateSnippets,
  close,
}: {
  updateSnippets: (snippets: Snippet[]) => void;
  close: () => void;
}) {
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<ImportRow[]>();
  const [overwrites, setOverwrites] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<"review" | "import">();
  const busy = pending !== undefined;
  const [reviewRequired, setReviewRequired] = useState(false);
  const [error, setError] = useState("");
  const [imported, setImported] = useState<number>();
  const changes =
    preview?.filter(
      ({ received, existing }) => !existing || overwrites.has(received.name),
    ) ?? [];
  const title = tr("定型コードを取り込む", "Import snippets");
  const textInput = useRef<HTMLTextAreaElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  useSnippetUnloadWarning(!!text || busy);

  useLayoutEffect(() => {
    if (!busy && reviewRequired) reviewButton.current?.focus();
  }, [busy, reviewRequired]);
  useLayoutEffect(() => {
    if (preview) previewHeading.current?.focus();
  }, [preview]);
  useLayoutEffect(() => {
    if (imported !== undefined) textInput.current?.focus();
  }, [imported]);

  function closeImport() {
    if (busy) return;
    if (
      text &&
      !window.confirm(
        tr(
          "貼り付けた JSON と上書きの選択を破棄しますか？",
          "Discard the pasted JSON and overwrite selections?",
        ),
      )
    )
      return;
    close();
  }

  async function review() {
    const bundle = parseSnippetBundle(text);
    setError("");
    setImported(undefined);
    if (bundle.issue) {
      setError(
        {
          tooLarge: tr(
            "共有用 JSON が大きすぎます。項目を分けて共有してください。",
            "The JSON is too large. Share fewer snippets at a time.",
          ),
          version: tr(
            "この共有形式の版には対応していません。",
            "This version of the snippet bundle is unsupported.",
          ),
          invalid: tr(
            "共有用 JSON の形式、短い名前、本文を確認してください。",
            "Check the JSON format, short names, and snippet bodies.",
          ),
        }[bundle.issue],
      );
      return;
    }
    setPending("review");
    try {
      const { snippets } = await profileSnippets();
      const existingByName = new Map(
        snippets.map((snippet) => [snippet.name, snippet]),
      );
      const rows = bundle.snippets.map((snippet) => ({
        received: snippet,
        existing: existingByName.get(snippet.name),
      }));
      const checked = preview?.filter(
        ({ received, existing }) =>
          overwrites.has(received.name) &&
          existingByName.get(received.name)?.body === existing?.body,
      );
      setOverwrites(new Set(checked?.map(({ received }) => received.name)));
      setPreview(rows);
      setReviewRequired(false);
    } catch {
      setReviewRequired(true);
      setError(
        tr("定型コードを読み込めませんでした。", "Couldn't load snippets."),
      );
    } finally {
      setPending(undefined);
    }
  }

  async function apply() {
    if (busy || reviewRequired || !changes.length) return;
    setPending("import");
    setError("");
    try {
      const result = await importProfileSnippets(
        changes.map(({ received, existing }) => ({
          received,
          expectedBody: existing?.body,
        })),
      );
      updateSnippets(result.snippets);
      if (result.conflict === "outdated") {
        setReviewRequired(true);
        setError(
          tr(
            "登録内容が別の画面で変わりました。内容を確認し直してください。",
            "Snippets changed in another window. Review the contents again.",
          ),
        );
      } else if (result.conflict === "full") {
        setError(
          tr(
            `定型コードは ${MAX_SNIPPETS} 件まで登録できます。`,
            `You can register up to ${MAX_SNIPPETS} snippets.`,
          ),
        );
      } else {
        setText("");
        setPreview(undefined);
        setOverwrites(new Set());
        setImported(changes.length);
      }
    } catch {
      setError(
        tr(
          "取り込めませんでした。入力内容を確認して再試行してください。",
          "Couldn't import snippets. Check your entry and try again.",
        ),
      );
    } finally {
      setPending(undefined);
    }
  }

  return (
    <Modal title={title} close={closeImport}>
      <section
        className="dialog grid w-[min(720px,calc(100vw-1.5rem))]! gap-3 text-sm"
        aria-busy={busy}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-medium">{title}</h2>
          <button type="button" disabled={busy} onClick={closeImport}>
            {tr("閉じる", "Close")}
          </button>
        </div>
        <label className="grid min-w-0 gap-1 text-xs">
          {tr("共有用 JSON", "Shareable JSON")}
          <textarea
            ref={textInput}
            className="w-full rounded-sm border border-grove-line bg-[#101412] p-2 font-mono text-[13px]"
            rows={5}
            spellCheck={false}
            value={text}
            readOnly={busy}
            onChange={(event) => {
              setText(event.target.value);
              setPreview(undefined);
              setOverwrites(new Set());
              setReviewRequired(false);
              setError("");
              setImported(undefined);
            }}
          />
        </label>
        <button
          type="button"
          className="justify-self-end"
          ref={reviewButton}
          disabled={busy || !text}
          onClick={() => void review()}
        >
          {pending === "review"
            ? tr("確認中…", "Reviewing…")
            : tr("内容を確認", "Review contents")}
        </button>
        {error && (
          <div className="text-xs text-[#ffaaa2]" role="alert">
            {error}
          </div>
        )}
        {imported !== undefined && (
          <output>
            {tr(
              `${imported} 件を取り込みました。`,
              imported === 1
                ? "Imported 1 snippet."
                : `Imported ${imported} snippets.`,
            )}
          </output>
        )}
        {preview && (
          <>
            <h4
              ref={previewHeading}
              tabIndex={-1}
              id="snippet-import-preview"
              className="font-medium"
            >
              {tr("取り込む内容", "Import preview")}
            </h4>
            <ul
              aria-labelledby="snippet-import-preview"
              className="m-0 grid max-h-56 gap-2 overflow-auto border-y border-grove-line px-0 py-2"
            >
              {preview.map((row) => (
                <ImportRowPreview
                  key={row.received.name}
                  row={row}
                  busy={busy}
                  overwrite={overwrites.has(row.received.name)}
                  chooseOverwrite={(checked) => {
                    const next = new Set(overwrites);
                    if (checked) next.add(row.received.name);
                    else next.delete(row.received.name);
                    setOverwrites(next);
                  }}
                />
              ))}
            </ul>
            <button
              type="button"
              className="primary justify-self-end"
              disabled={busy || reviewRequired || !changes.length}
              onClick={() => void apply()}
            >
              {pending === "import"
                ? tr("取り込み中…", "Importing…")
                : tr("取り込みを実行", "Apply import")}
            </button>
          </>
        )}
      </section>
    </Modal>
  );
}

function ImportRowPreview({
  row: { received, existing },
  busy,
  overwrite,
  chooseOverwrite,
}: {
  row: ImportRow;
  busy: boolean;
  overwrite: boolean;
  chooseOverwrite: (checked: boolean) => void;
}) {
  const differs = existing && existing.body !== received.body;
  const status = !existing
    ? tr("新規登録", "New snippet")
    : differs
      ? tr("同名で本文が異なります", "Same name, different body")
      : tr("登録済み（同じ本文）", "Already registered (same body)");

  return (
    <li className="grid min-w-0 gap-1 px-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <code className="break-all">{received.name}</code>
        <span className="text-xs text-[var(--dim)]">{status}</span>
      </div>
      <div
        className={
          differs ? "grid min-w-0 gap-2 sm:grid-cols-2" : "grid min-w-0"
        }
      >
        {differs && (
          <PreviewBody
            label={tr("既存の本文", "Existing body")}
            body={existing.body}
          />
        )}
        <PreviewBody
          label={tr("受け取った本文", "Incoming body")}
          body={received.body}
        />
      </div>
      {differs && (
        <label className="flex items-center gap-2 text-xs">
          <input
            className="m-0! w-auto! accent-[#88bca0]"
            type="checkbox"
            aria-label={tr(
              `${received.name} を上書き`,
              `Overwrite ${received.name}`,
            )}
            disabled={busy}
            checked={overwrite}
            onChange={(event) => chooseOverwrite(event.target.checked)}
          />
          {tr("上書きする", "Overwrite")}
        </label>
      )}
    </li>
  );
}

function PreviewBody({ label, body }: { label: string; body: string }) {
  return (
    <figure className="m-0 min-w-0">
      <figcaption className="text-xs text-[var(--dim)]">{label}</figcaption>
      <pre className="m-0 max-h-32 overflow-auto rounded bg-[#101412] p-2 font-mono text-xs">
        {body}
      </pre>
    </figure>
  );
}
