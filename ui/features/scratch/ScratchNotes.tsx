import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Modal } from "../../shared/Modal.tsx";
import { ja, tr } from "../../shared/ja.ts";
import { Archive, Plus, Save } from "../../shared/icons.ts";
import { isCompositionKey, scratchNotes } from "../settings/keyboard.ts";
import { isCalculationScratch } from "./calculation.ts";
import { calculationLabel, ScratchCalculation } from "./ScratchCalculation.tsx";
import {
  defaultScratchLanguage,
  ScratchEditor,
  scratchLanguages,
} from "./ScratchEditor.tsx";
import {
  readScratchNote,
  readScratchSummaries,
  writeScratchNote,
  type ScratchDraft,
  type ScratchNote,
  type ScratchSummary,
} from "./storage.ts";

type Selection =
  | { kind: "empty" }
  | { kind: "loading" | "unavailable"; id: string }
  | {
      kind: "editing";
      editorKey: number;
      draft: ScratchDraft;
      saved?: ScratchNote;
      outdated?: boolean;
    };

const languageChoices = scratchLanguages.map(({ id, label }) => (
  <option key={id} value={id}>
    {label}
  </option>
));

export default function ScratchNotes({ close }: { close: () => void }) {
  const [notes, setNotes] = useState<ScratchSummary[]>();
  const [selection, setSelection] = useState<Selection>({ kind: "empty" });
  const [showArchived, setShowArchived] = useState(false);
  const [saving, setSaving] = useState(false);
  const [calculationOpen, setCalculationOpen] = useState(false);
  const [error, setError] = useState("");
  const [readAttempt, setReadAttempt] = useState(0);
  const selectionRequest = useRef(0);
  const composing = useRef(false);
  const nameField = useRef<HTMLInputElement>(null);
  const languageField = useRef<HTMLSelectElement>(null);
  const noteActions = useRef<HTMLElement>(null);
  const noteListField = useRef<HTMLSelectElement>(null);
  const newNoteButton = useRef<HTMLButtonElement>(null);
  const focusAfterArchive = useRef<"list" | "name" | undefined>(undefined);
  const editing = selection.kind === "editing" ? selection : undefined;
  const draft = editing?.draft;
  const saved = editing?.saved;
  const dirty =
    draft !== undefined &&
    (draft.name !== (saved?.name ?? "") ||
      draft.body !== (saved?.body ?? "") ||
      draft.language !== (saved?.language ?? defaultScratchLanguage));
  const editorKey = editing?.editorKey;
  const selectedId =
    selection.kind === "loading" || selection.kind === "unavailable"
      ? selection.id
      : (saved?.id ?? "");

  const noteChoices = useMemo(
    () =>
      notes
        ?.filter(({ archived }) => archived === showArchived)
        .sort((left, right) => left.name.localeCompare(right.name))
        .map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        )),
    [notes, showArchived],
  );

  useEffect(() => {
    let active = true;
    void readScratchSummaries().then(
      (notes) => {
        if (active) setNotes(notes);
      },
      () => {
        if (active)
          setError(
            tr(
              "スクラッチを読み込めませんでした。",
              "Couldn't load scratch notes.",
            ),
          );
      },
    );
    return () => {
      active = false;
    };
  }, [readAttempt]);

  useLayoutEffect(
    () => () => {
      selectionRequest.current++;
    },
    [],
  );
  useLayoutEffect(() => {
    if (editorKey !== undefined) nameField.current?.focus();
  }, [editorKey]);
  useLayoutEffect(() => {
    if (saving) return;
    if (focusAfterArchive.current === "list")
      (noteListField.current ?? newNoteButton.current)?.focus();
    else if (focusAfterArchive.current === "name") nameField.current?.focus();
    focusAfterArchive.current = undefined;
  }, [saving]);

  useLayoutEffect(() => {
    if (!dirty && !saving) return;
    function preventLoss(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [dirty, saving]);

  function canLeaveDraft() {
    return (
      !saving &&
      !composing.current &&
      (!dirty ||
        window.confirm(
          tr(
            "スクラッチへの未保存の変更を破棄しますか？",
            "Discard unsaved changes to this scratch note?",
          ),
        ))
    );
  }

  function closeNotes() {
    if (canLeaveDraft()) close();
  }

  function rememberSummary(id: string, summary: ScratchSummary | undefined) {
    setNotes((known) => {
      if (!known) return known;
      const previous = known.find((note) => note.id === id);
      if (previous?.revision === summary?.revision) return known;
      const otherNotes = known.filter((note) => note.id !== id);
      return summary ? [...otherNotes, summary] : otherNotes;
    });
  }

  function startDraft(copy?: ScratchDraft) {
    setError("");
    setShowArchived(false);
    setSelection({
      kind: "editing",
      editorKey: ++selectionRequest.current,
      draft: {
        id: crypto.randomUUID(),
        name: copy?.name ?? "",
        body: copy?.body ?? "",
        language: copy?.language ?? defaultScratchLanguage,
        archived: false,
      },
    });
  }

  async function openNote(id: string) {
    const request = ++selectionRequest.current;
    setError("");
    setSelection({ kind: "loading", id });
    try {
      const note = await readScratchNote(id);
      if (request !== selectionRequest.current) return;
      if (!note) {
        rememberSummary(id, undefined);
        setSelection({ kind: "empty" });
        setError(
          tr(
            "スクラッチが見つかりません。",
            "The scratch note is unavailable.",
          ),
        );
        return;
      }
      const loaded = { ...note.summary, body: note.body };
      rememberSummary(id, note.summary);
      setShowArchived(loaded.archived);
      setSelection({
        kind: "editing",
        draft: loaded,
        saved: loaded,
        editorKey: request,
      });
    } catch {
      if (request !== selectionRequest.current) return;
      setSelection({ kind: "unavailable", id });
      setError(
        tr(
          "スクラッチの本文を読み込めませんでした。",
          "Couldn't load the scratch note body.",
        ),
      );
    }
  }

  function updateDraft(
    values: Partial<Pick<ScratchDraft, "name" | "language" | "body">>,
  ) {
    if (!editing || saving || draft?.archived) return;
    setError("");
    setSelection((current) =>
      current.kind === "editing" && current.editorKey === editing.editorKey
        ? { ...current, draft: { ...current.draft, ...values } }
        : current,
    );
  }

  async function persist(next: ScratchDraft) {
    if (!editing || saving || composing.current || editing.outdated) return;
    setError("");
    setSaving(true);
    try {
      const result = await writeScratchNote(next, saved?.revision ?? 0);
      if (result.status === "changed") {
        rememberSummary(next.id, result.current);
        setSelection((current) =>
          current.kind === "editing" && current.editorKey === editing.editorKey
            ? { ...current, outdated: true }
            : current,
        );
      } else if (result.status === "duplicate") {
        setError(
          tr(
            "同じ名前のスクラッチが保存されています。",
            "Another scratch note uses this name.",
          ),
        );
      } else {
        const stored = { ...result.summary, body: next.body };
        rememberSummary(stored.id, result.summary);
        if (stored.archived) {
          focusAfterArchive.current = "list";
          setSelection({ kind: "empty" });
        } else {
          if (saved?.archived) focusAfterArchive.current = "name";
          setShowArchived(false);
          setSelection((current) => {
            if (
              current.kind !== "editing" ||
              current.editorKey !== editing.editorKey
            )
              return current;
            return {
              ...current,
              saved: stored,
              draft: {
                ...current.draft,
                name:
                  current.draft.name === next.name
                    ? stored.name
                    : current.draft.name,
                archived: stored.archived,
              },
            };
          });
        }
      }
    } catch {
      if (next.archived)
        setError(
          tr(
            "アーカイブできませんでした。もう一度お試しください。",
            "Couldn't archive the scratch note. Try again.",
          ),
        );
      else if (saved?.archived)
        setError(
          tr(
            "復元できませんでした。もう一度お試しください。",
            "Couldn't restore the scratch note. Try again.",
          ),
        );
      else
        setError(
          tr(
            "スクラッチを保存できませんでした。もう一度保存してください。",
            "Couldn't save the scratch note. Try saving again.",
          ),
        );
    } finally {
      setSaving(false);
    }
  }

  function save() {
    if (draft && !draft.archived && dirty && draft.name.trim())
      void persist(draft);
  }

  return (
    <Modal title={ja(scratchNotes)} close={closeNotes}>
      <section
        className="dialog grid w-[min(900px,calc(100vw-1rem))]! gap-3 px-4! py-3!"
        aria-busy={saving}
        onKeyDownCapture={(event) => {
          if (calculationOpen) return;
          if (
            event.key === "F6" &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            event.target instanceof HTMLElement &&
            event.target.closest("[data-scratch-editor]")
          ) {
            if (
              event.repeat ||
              composing.current ||
              isCompositionKey(event.nativeEvent)
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            const language = languageField.current;
            const firstAction =
              noteActions.current?.querySelector<HTMLButtonElement>(
                "button:enabled",
              );
            const previousField = language?.disabled
              ? nameField.current
              : language;
            const destination = event.shiftKey
              ? previousField
              : (firstAction ?? nameField.current);
            destination?.focus();
            return;
          }
          if (
            !(event.ctrlKey || event.metaKey) ||
            event.altKey ||
            event.shiftKey ||
            event.key.toLowerCase() !== "s"
          )
            return;
          event.preventDefault();
          if (!event.repeat && !isCompositionKey(event.nativeEvent)) save();
        }}
      >
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-medium">{ja(scratchNotes)}</h2>
          <div className="flex flex-wrap gap-2">
            <button
              ref={newNoteButton}
              type="button"
              disabled={!notes || saving}
              onClick={() => {
                if (canLeaveDraft()) startDraft();
              }}
            >
              <Plus aria-hidden="true" />{" "}
              {tr("新規スクラッチ", "New scratch note")}
            </button>
            <button type="button" disabled={saving} onClick={closeNotes}>
              {tr("閉じる", "Close")}
            </button>
          </div>
        </header>
        {notes && (
          <div className="flex flex-wrap items-end gap-2">
            {noteChoices && noteChoices.length > 0 && (
              <label className="grid min-w-0 flex-1 gap-1 text-xs">
                {tr("スクラッチ一覧", "Scratch notes list")}
                <select
                  ref={noteListField}
                  className="min-w-0"
                  disabled={saving}
                  value={selectedId}
                  onChange={(event) => {
                    if (canLeaveDraft())
                      void openNote(event.currentTarget.value);
                  }}
                >
                  <option value="" disabled>
                    {tr("スクラッチを選択", "Select a scratch note")}
                  </option>
                  {noteChoices}
                </select>
              </label>
            )}
            <label className="flex shrink-0 items-center gap-2 text-xs">
              <input
                className="m-0! h-4 w-4! accent-[#69cf9f]"
                type="checkbox"
                checked={showArchived}
                disabled={saving}
                onChange={(event) => {
                  if (!canLeaveDraft()) return;
                  selectionRequest.current++;
                  setError("");
                  setSelection({ kind: "empty" });
                  setShowArchived(event.currentTarget.checked);
                }}
              />
              {tr("アーカイブを表示", "Show archived")}
            </label>
          </div>
        )}
        {error && (
          <div role="alert" className="text-sm text-[#ffaaa2]">
            {error}
          </div>
        )}
        {editing?.outdated && (
          <div role="alert" className="grid gap-2 text-sm text-[#ffaaa2]">
            {tr(
              "別の画面でこのスクラッチが変更されました。",
              "This scratch note changed in another window.",
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  if (canLeaveDraft()) void openNote(editing.draft.id);
                }}
              >
                {tr("最新の版を開く", "Open latest version")}
              </button>
              {dirty && (
                <button type="button" onClick={() => startDraft(editing.draft)}>
                  {tr("別名で編集", "Edit as a copy")}
                </button>
              )}
            </div>
          </div>
        )}
        {selection.kind === "loading" || (!notes && !error) ? (
          <output>{tr("読み込み中…", "Loading…")}</output>
        ) : selection.kind === "unavailable" || !notes ? (
          <button
            type="button"
            onClick={() => {
              if (selection.kind === "unavailable") void openNote(selection.id);
              else {
                setError("");
                setReadAttempt((attempt) => attempt + 1);
              }
            }}
          >
            {tr("再試行", "Retry")}
          </button>
        ) : editing && draft ? (
          <>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]">
              <label className="grid gap-1 text-xs">
                {tr("名前", "Name")}
                <input
                  ref={nameField}
                  className="m-0!"
                  value={draft.name}
                  readOnly={saving || draft.archived}
                  onCompositionStart={() => {
                    composing.current = true;
                  }}
                  onCompositionEnd={() => {
                    composing.current = false;
                  }}
                  onBlur={() => {
                    composing.current = false;
                  }}
                  onChange={(event) =>
                    updateDraft({ name: event.currentTarget.value })
                  }
                />
              </label>
              <label className="grid gap-1 text-xs">
                {tr("言語", "Language")}
                <select
                  ref={languageField}
                  className="min-w-0"
                  value={draft.language}
                  disabled={saving || draft.archived}
                  onChange={(event) =>
                    updateDraft({ language: event.currentTarget.value })
                  }
                >
                  {!scratchLanguages.some(
                    ({ id }) => id === draft.language,
                  ) && <option value={draft.language}>{draft.language}</option>}
                  {languageChoices}
                </select>
              </label>
            </div>
            <ScratchEditor
              key={editing.editorKey}
              body={draft.body}
              language={draft.language}
              readOnly={saving || draft.archived}
              onCompositionChange={(active) => {
                composing.current = active;
              }}
              onChange={(body) => updateDraft({ body })}
            />
            <footer
              ref={noteActions}
              className="flex flex-wrap items-center justify-end gap-2"
            >
              <output className="mr-auto text-xs text-grove-dim">
                {saving
                  ? tr("保存中…", "Saving…")
                  : dirty
                    ? tr("未保存の変更", "Unsaved changes")
                    : draft.archived
                      ? tr("アーカイブ済み", "Archived")
                      : saved
                        ? tr("保存済み", "Saved")
                        : ""}
              </output>
              {draft.archived ? (
                <button
                  type="button"
                  className="primary"
                  disabled={saving || editing.outdated}
                  onClick={() => void persist({ ...draft, archived: false })}
                >
                  {tr("復元", "Restore")}
                </button>
              ) : (
                <>
                  {saved && (
                    <button
                      type="button"
                      disabled={saving || dirty || editing.outdated}
                      onClick={() => {
                        if (composing.current) return;
                        if (
                          window.confirm(
                            tr(
                              `「${draft.name}」をアーカイブへ移しますか？`,
                              `Move “${draft.name}” to the archive?`,
                            ),
                          )
                        )
                          void persist({ ...draft, archived: true });
                      }}
                    >
                      <Archive aria-hidden="true" />{" "}
                      {tr("アーカイブへ移す", "Move to archive")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="primary"
                    disabled={
                      saving || !draft.name.trim() || !dirty || editing.outdated
                    }
                    onClick={save}
                  >
                    <Save aria-hidden="true" /> {tr("保存", "Save")}
                  </button>
                  {saved && isCalculationScratch(saved) && (
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      disabled={saving || dirty || editing.outdated}
                      onClick={() => {
                        if (!composing.current) setCalculationOpen(true);
                      }}
                    >
                      {calculationLabel}
                    </button>
                  )}
                </>
              )}
            </footer>
            {saved && calculationOpen && (
              <ScratchCalculation
                scratch={saved}
                close={() => setCalculationOpen(false)}
              />
            )}
          </>
        ) : (
          !noteChoices?.length && (
            <p>
              {showArchived
                ? tr(
                    "アーカイブ済みのスクラッチはありません。",
                    "No archived scratch notes.",
                  )
                : tr("スクラッチはまだありません。", "No scratch notes yet.")}
            </p>
          )
        )}
      </section>
    </Modal>
  );
}
