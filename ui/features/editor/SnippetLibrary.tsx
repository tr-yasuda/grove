import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Plus } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { SnippetExport } from "./SnippetExport.tsx";
import { SnippetImport } from "./SnippetImport.tsx";
import {
  MAX_SNIPPETS,
  profileSnippets,
  type Snippet,
  type SnippetChange,
} from "./snippetStorage.ts";
import {
  hasAllowedSnippetBodyLength,
  MAX_SNIPPET_BODY_LENGTH,
  MAX_SNIPPET_NAME_LENGTH,
  SNIPPET_NAME_PATTERN,
  toMonacoSnippet,
} from "./snippetText.ts";
import { useSnippetUnloadWarning } from "./useSnippetUnloadWarning.ts";

export const snippetsTitle = tr("定型コード", "Snippets");

type SnippetLibraryContext = {
  insertTexts: RefObject<ReadonlyMap<string, string> | undefined>;
  readInsertTexts: () => Promise<ReadonlyMap<string, string> | undefined>;
  attachEditor: (focus: () => void) => () => void;
  openManager: () => void;
};

const LibraryContext = createContext<SnippetLibraryContext | null>(null);

export function useSnippetLibrary() {
  const library = useContext(LibraryContext);
  if (!library) throw new Error("Snippet library is unavailable");
  return library;
}

function insertionTextByName(snippets: readonly Snippet[]) {
  return new Map(
    snippets.map(({ name, body }) => [name, toMonacoSnippet(body)]),
  );
}

export function SnippetLibrary({ children }: { children: ReactNode }) {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [snippets, setSnippets] = useState<Snippet[]>();
  const [readFailed, setReadFailed] = useState(false);
  const [readAttempt, setReadAttempt] = useState(0);
  const insertTexts = useRef<ReadonlyMap<string, string> | undefined>(
    undefined,
  );
  const focusEditor = useRef<(() => void) | undefined>(undefined);
  const profileRevision = useRef(0);
  const updateSnippets = useCallback((saved: Snippet[]) => {
    profileRevision.current++;
    const texts = insertionTextByName(saved);
    insertTexts.current = texts;
    setSnippets(saved);
    setReadFailed(false);
    return texts;
  }, []);
  const library = useMemo<SnippetLibraryContext>(
    () => ({
      insertTexts,
      async readInsertTexts() {
        const readRevision = ++profileRevision.current;
        try {
          const { snippets } = await profileSnippets();
          return profileRevision.current === readRevision
            ? updateSnippets(snippets)
            : undefined;
        } catch (error) {
          if (profileRevision.current === readRevision) {
            insertTexts.current = undefined;
            setSnippets(undefined);
            setReadFailed(true);
          }
          throw error;
        }
      },
      openManager: () => setOpen(true),
      attachEditor(focus) {
        setEnabled(true);
        focusEditor.current = focus;
        return () => {
          if (focusEditor.current === focus) focusEditor.current = undefined;
        };
      },
    }),
    [updateSnippets],
  );

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void profileSnippets().then(
      (result) => {
        if (active) updateSnippets(result.snippets);
      },
      () => {
        if (active) setReadFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [enabled, readAttempt, updateSnippets]);

  return (
    <LibraryContext.Provider value={library}>
      {children}
      {open && (
        <SnippetManager
          snippets={snippets}
          updateSnippets={updateSnippets}
          readFailed={readFailed}
          retry={() => {
            setReadFailed(false);
            setReadAttempt((attempt) => attempt + 1);
          }}
          close={() => {
            setOpen(false);
            requestAnimationFrame(() => focusEditor.current?.());
          }}
        />
      )}
    </LibraryContext.Provider>
  );
}

type SnippetDraft = Snippet & { previous?: Snippet };

function SnippetManager({
  snippets,
  updateSnippets,
  readFailed,
  retry,
  close,
}: {
  snippets: readonly Snippet[] | undefined;
  updateSnippets: (snippets: Snippet[]) => void;
  readFailed: boolean;
  retry: () => void;
  close: () => void;
}) {
  const [transfer, setTransfer] = useState<"share" | "import">();
  const [draft, setDraft] = useState<SnippetDraft>();
  const [deleteTarget, setDeleteTarget] = useState<Snippet>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const listAction = useRef<HTMLButtonElement>(null);
  const editorName = useRef<HTMLInputElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const editing = draft !== undefined;
  const ready = snippets !== undefined;
  const unsaved =
    draft !== undefined &&
    (draft.name !== (draft.previous?.name ?? "") ||
      draft.body !== (draft.previous?.body ?? ""));
  useSnippetUnloadWarning(unsaved || saving);

  function confirmDiscard() {
    return (
      !saving &&
      (!unsaved ||
        window.confirm(
          tr(
            "定型コードへの未保存の変更を破棄しますか？",
            "Discard unsaved changes to this snippet?",
          ),
        ))
    );
  }

  function closeManager() {
    if (confirmDiscard()) close();
  }

  useLayoutEffect(() => {
    if (deleteTarget) cancelDelete.current?.focus();
    else if (editing) editorName.current?.focus();
    else if (ready || readFailed) listAction.current?.focus();
  }, [editing, deleteTarget, ready, readFailed]);

  function startDraft(previous?: Snippet) {
    setError("");
    setDraft(previous ? { ...previous, previous } : { name: "", body: "" });
  }

  async function save(change: SnippetChange) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await profileSnippets(change);
      updateSnippets(result.snippets);
      if (result.conflict === "outdated") {
        setError(
          tr(
            "この登録は別の画面で変更されました。入力内容をコピーし、一覧から開き直してください。",
            "This snippet changed elsewhere. Copy your edits and reopen it from the list.",
          ),
        );
      } else if (result.conflict === "duplicate") {
        setError(
          tr(
            "この短い名前は登録済みです。",
            "This short name is already in use.",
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
        setDeleteTarget(undefined);
        setDraft(undefined);
      }
    } catch {
      setError(
        tr(
          "変更を保存できませんでした。入力内容を確認して再試行してください。",
          "Couldn't save the change. Check your entry and try again.",
        ),
      );
    } finally {
      setSaving(false);
    }
  }

  function submit() {
    if (!draft || deleteTarget) return;
    const { name, body, previous } = draft;
    if (
      !SNIPPET_NAME_PATTERN.test(name) ||
      name.length > MAX_SNIPPET_NAME_LENGTH
    ) {
      setError(
        tr(
          `短い名前は半角英数字と _ で1〜${MAX_SNIPPET_NAME_LENGTH}文字にしてください。`,
          `Enter 1–${MAX_SNIPPET_NAME_LENGTH} letters (A–Z), digits, or underscores.`,
        ),
      );
      editorName.current?.focus();
      return;
    }
    if (!hasAllowedSnippetBodyLength(body)) {
      setError(
        tr(
          `本文を1〜${MAX_SNIPPET_BODY_LENGTH} UTF-16コード単位で入力してください。`,
          `Enter a body of 1–${MAX_SNIPPET_BODY_LENGTH} UTF-16 code units.`,
        ),
      );
      return;
    }
    void save({ previous, next: { name, body } });
  }

  const closeLabel = tr("閉じる", "Close");
  return (
    <Modal title={snippetsTitle} close={closeManager}>
      <section
        className="dialog w-[min(600px,calc(100vw-1.5rem))]! text-sm"
        aria-label={snippetsTitle}
        aria-busy={saving}
      >
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h2 className="text-base font-medium">{snippetsTitle}</h2>
          <button type="button" disabled={saving} onClick={closeManager}>
            {closeLabel}
          </button>
        </div>
        {error && (
          <div className="mb-2 text-xs text-[#ffaaa2]" role="alert">
            {error}
          </div>
        )}
        {!ready ? (
          readFailed ? (
            <>
              <p role="alert">
                {tr(
                  "定型コードを読み込めませんでした。",
                  "Couldn't load snippets.",
                )}
              </p>
              <button type="button" ref={listAction} onClick={retry}>
                {tr("再試行", "Retry")}
              </button>
            </>
          ) : (
            <output>{tr("読み込み中…", "Loading…")}</output>
          )
        ) : draft ? (
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <label className="grid gap-1 text-xs">
              {tr("短い名前", "Short name")}
              <input
                className="m-0! font-mono"
                ref={editorName}
                spellCheck={false}
                autoComplete="off"
                value={draft.name}
                readOnly={saving || !!deleteTarget}
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
              />
            </label>
            <label className="grid gap-1 text-xs">
              {tr("定型コードの本文", "Snippet body")}
              <textarea
                rows={6}
                className="w-full resize-y rounded-sm border border-grove-line bg-[#101412] p-2 font-mono text-[13px]"
                spellCheck={false}
                value={draft.body}
                readOnly={saving || !!deleteTarget}
                onChange={(event) =>
                  setDraft({ ...draft, body: event.target.value })
                }
              />
            </label>
            <p>
              {tr(
                "入力欄は {{1:初期値}} のように番号を付けます。Tab で次の欄へ移動し、{{0}} で入力を終えます。",
                "Number fields like {{1:default}}. Tab moves to the next field. Use {{0}} for the final cursor position.",
              )}
            </p>
            {deleteTarget ? (
              <div className="grid gap-2 border-t border-grove-line pt-2">
                <p>
                  {tr(
                    `「${deleteTarget.name}」の登録を削除しますか？`,
                    `Delete “${deleteTarget.name}”?`,
                  )}
                </p>
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    ref={cancelDelete}
                    disabled={saving}
                    onClick={() => {
                      setDeleteTarget(undefined);
                      setError("");
                    }}
                  >
                    {tr("キャンセル", "Cancel")}
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void save({ previous: deleteTarget })}
                  >
                    {tr("削除する", "Delete snippet")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-end gap-2">
                {draft.previous && (
                  <button
                    type="button"
                    className="mr-auto"
                    disabled={saving}
                    onClick={() => {
                      setDeleteTarget(draft.previous);
                      setError("");
                    }}
                  >
                    {tr("削除", "Delete")}
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    if (!confirmDiscard()) return;
                    setDraft(undefined);
                    setError("");
                  }}
                >
                  {tr("キャンセル", "Cancel")}
                </button>
                <button className="primary" type="submit" disabled={saving}>
                  {saving
                    ? tr("保存中…", "Saving…")
                    : draft.previous
                      ? tr("変更を保存", "Save changes")
                      : tr("登録する", "Register snippet")}
                </button>
              </div>
            )}
          </form>
        ) : (
          <div className="grid gap-2">
            <p>
              {tr(
                "エディターで短い名前を入力し、Ctrl+Alt+Space で定型コードの候補を開きます。",
                "Type a short name in the editor and press Ctrl+Alt+Space for snippet suggestions.",
              )}
            </p>
            {snippets.length > 0 ? (
              <ul className="max-h-48 divide-y divide-grove-line overflow-auto border-y border-grove-line">
                {snippets.map((snippet) => (
                  <li key={snippet.name}>
                    <button
                      type="button"
                      className="flex w-full items-center justify-between gap-3 rounded-none px-2 py-1.5 hover:bg-[#29342e]"
                      aria-label={tr(
                        `編集 · ${snippet.name}`,
                        `Edit · ${snippet.name}`,
                      )}
                      onClick={() => startDraft(snippet)}
                    >
                      <code className="break-all text-left">
                        {snippet.name}
                      </code>
                      <span className="shrink-0 text-xs text-[var(--dim)]">
                        {tr("編集", "Edit")}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{tr("定型コードはまだありません。", "No snippets yet.")}</p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button type="button" onClick={() => setTransfer("share")}>
                {tr("共有する", "Share")}
              </button>
              <button type="button" onClick={() => setTransfer("import")}>
                {tr("取り込む", "Import")}
              </button>
              <button
                type="button"
                className="primary"
                ref={listAction}
                onClick={() => startDraft()}
              >
                <Plus size={14} aria-hidden="true" />
                {tr("新規登録", "New snippet")}
              </button>
            </div>
            {transfer === "share" && (
              <SnippetExport close={() => setTransfer(undefined)} />
            )}
            {transfer === "import" && (
              <SnippetImport
                updateSnippets={updateSnippets}
                close={() => setTransfer(undefined)}
              />
            )}
          </div>
        )}
      </section>
    </Modal>
  );
}
