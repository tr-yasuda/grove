import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { serializeSnippetBundle } from "./snippetBundle.ts";
import { profileSnippets, type Snippet } from "./snippetStorage.ts";

export function SnippetExport({ close }: { close: () => void }) {
  const [loaded, setLoaded] = useState<Snippet[] | "loading" | "failed">(
    "loading",
  );
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const title = tr("定型コードを共有", "Share snippets");
  const snippets = typeof loaded === "string" ? [] : loaded;
  const checked = snippets.filter(({ name }) => selected.has(name));
  const closeButton = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    void profileSnippets().then(
      ({ snippets }) => {
        if (active) setLoaded(snippets);
      },
      () => {
        if (active) setLoaded("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  useLayoutEffect(() => {
    if (document.activeElement === closeButton.current)
      firstItem.current?.focus();
  }, [loaded]);

  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(600px,calc(100vw-1.5rem))]! gap-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-medium">{title}</h2>
          <button type="button" ref={closeButton} onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
        {loaded === "loading" ? (
          <output>{tr("読み込み中…", "Loading…")}</output>
        ) : loaded === "failed" ? (
          <>
            <p role="alert">
              {tr(
                "定型コードを読み込めませんでした。",
                "Couldn't load snippets.",
              )}
            </p>
            <button
              type="button"
              className="justify-self-start"
              onClick={() => {
                setLoaded("loading");
                setAttempt((value) => value + 1);
              }}
            >
              {tr("再試行", "Retry")}
            </button>
          </>
        ) : snippets.length === 0 ? (
          <p>{tr("定型コードはまだありません。", "No snippets yet.")}</p>
        ) : (
          <fieldset className="m-0 grid min-w-0 gap-1 border-0 p-0">
            <legend>{tr("共有する項目", "Snippets to share")}</legend>
            <div className="grid max-h-40 gap-1 overflow-auto border-y border-grove-line p-1">
              {snippets.map(({ name }, index) => (
                <label key={name} className="flex items-center gap-2">
                  <input
                    className="m-0! w-auto! accent-[#88bca0]"
                    type="checkbox"
                    ref={index === 0 ? firstItem : undefined}
                    checked={selected.has(name)}
                    onChange={(event) => {
                      const next = new Set(selected);
                      if (event.target.checked) next.add(name);
                      else next.delete(name);
                      setSelected(next);
                    }}
                  />
                  <code className="break-all">{name}</code>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {checked.length > 0 && (
          <div className="grid min-w-0 gap-1 text-xs">
            <label htmlFor="snippet-export-json">
              {tr("共有用 JSON", "Shareable JSON")}
            </label>
            <textarea
              id="snippet-export-json"
              aria-describedby="snippet-export-help"
              className="w-full rounded-sm border border-grove-line bg-[#101412] p-2 font-mono text-[13px]"
              rows={7}
              spellCheck={false}
              readOnly
              value={serializeSnippetBundle(checked)}
              onFocus={(event) => event.currentTarget.select()}
            />
            <p id="snippet-export-help">
              {tr(
                "この JSON をコピーし、共有先で貼り付けてください。",
                "Copy this JSON and paste it into the destination profile.",
              )}
            </p>
          </div>
        )}
      </section>
    </Modal>
  );
}
