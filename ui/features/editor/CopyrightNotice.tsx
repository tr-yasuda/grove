import { editor } from "monaco-editor/editor/editor.api.js";
import { useId, useState, type RefObject } from "react";
import { MessageSquarePlus } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { EditPreview } from "./EditPreview.tsx";
import { editorAction, editorError } from "./editorStyles.ts";
import { applyPreviewEdits } from "./formattingEdits.ts";
import {
  planCopyrightNotice,
  type CopyrightNoticeIssue,
} from "./copyrightNoticeText.ts";
import {
  loadCopyrightProfiles,
  saveCopyrightProfiles,
  MAX_COPYRIGHT_NOTICE_LENGTH,
  MAX_COPYRIGHT_PROFILE_NAME,
  type CopyrightProfile,
} from "./copyrightProfiles.ts";

type NoticePreview = {
  model: editor.ITextModel;
  version: number;
  before: string;
  after: string;
};

const blankProfile: CopyrightProfile = { name: "", notice: "", previous: "" };

function planMessage(issue: CopyrightNoticeIssue) {
  switch (issue) {
    case "existingNotice":
      return tr(
        "先頭に著作権通知があります。更新する場合は、対象の旧通知文を指定してください。",
        "This file starts with a copyright notice. Enter the exact notice to replace it.",
      );
    case "oldNoticeMissing":
      return tr(
        "先頭の行コメントに旧通知文と完全に一致する箇所がありません。対象と通知文を見直してください。",
        "No leading line comment matches the old notice exactly. Check the file and the notice text.",
      );
    case "ambiguousNotice":
      return tr(
        "旧通知文が複数あるか、新しい通知文も既にあります。対象のコメントをエディターで確認してください。",
        "There are multiple old notices, or the new notice already exists. Check those comments in the editor.",
      );
    case "unchanged":
      return tr(
        "同じ通知文が既にあります。",
        "This notice is already present.",
      );
    case "lineEndings":
      return tr(
        "改行コードが混在しているか、CR が使われています。元の改行を保つには外部エディターで編集してください。",
        "This file has mixed or CR line endings. Use an external editor to preserve them.",
      );
    case "protectedComment":
      return tr(
        "ファイルの指令、ライセンスの条項、別の権利者の表記を含む変更は適用できません。通知文の入力を見直してください。",
        "This change would affect file directives, license terms, or another holder’s notice. Check the notice fields.",
      );
    case "invalidNotice":
      return tr(
        "通知文は、このファイルで安全にコメントとして扱える文字だけで入力してください。",
        "Enter notice text that uses characters safe for comments in this file type.",
      );
    case "unsupported":
      return tr(
        "このファイルには通知を追加できません。",
        "This file type does not support copyright notices.",
      );
  }
}

function changedMessage() {
  return tr(
    "対象の本文や編集状態が変わりました。差分を確認し直してください。",
    "The document or its editing state changed. Preview the changes again.",
  );
}

export function CopyrightNotice({
  path,
  editorRef,
  disabled,
  mixedOrCr,
}: {
  path: string;
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
  disabled: boolean;
  mixedOrCr: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [profiles, setProfiles] = useState<CopyrightProfile[]>();
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState(blankProfile);
  const [preview, setPreview] = useState<NoticePreview>();
  const [message, setMessage] = useState<{ text: string; error?: true }>();
  const title = tr("著作権通知", "Copyright notice");
  const previousId = useId();

  function openNotice() {
    setOpen(true);
    setDraft(blankProfile);
    setSelected("");
    setMessage(undefined);
    try {
      setProfiles(loadCopyrightProfiles());
    } catch {
      setProfiles(undefined);
      setMessage({
        error: true,
        text: tr(
          "プロファイルを読み込めませんでした。通知文はここで入力できます。",
          "Profiles could not be loaded. You can enter a notice here.",
        ),
      });
    }
  }

  function updateProfiles(remove: boolean) {
    if (!profiles) return;
    const profile = remove
      ? profiles.find(({ name }) => name === selected)
      : { ...draft, name: draft.name.trim() };
    if (!profile) return;
    const remaining = profiles.filter(({ name }) => name !== selected);
    if (!remove && remaining.some(({ name }) => name === profile.name)) {
      setMessage({
        error: true,
        text: tr(
          "同じ名前のプロファイルがあります。別の名前を指定してください。",
          "A profile with that name already exists. Use a different name.",
        ),
      });
      return;
    }
    const next = remove ? remaining : [...remaining, profile];
    try {
      const result = saveCopyrightProfiles(profiles, next);
      if (result === "changed") {
        setMessage({
          error: true,
          text: tr(
            "保存済みのプロファイルが変わりました。入力内容を控え、画面を開き直してください。",
            "The saved profiles changed. Copy your entries and reopen the dialog.",
          ),
        });
        return;
      }
      if (result === "full") {
        setMessage({
          error: true,
          text: tr(
            "保存できるプロファイルが上限に達しました。使わないものを削除してください。",
            "The profile limit has been reached. Remove an unused profile first.",
          ),
        });
        return;
      }
      setProfiles(next);
      setSelected(remove ? "" : profile.name);
      setDraft(profile);
      setMessage({
        text: remove
          ? tr(
              "プロファイルを削除しました。入力欄から保存し直せます。",
              "Profile deleted. You can save it again from the form.",
            )
          : tr("プロファイルを保存しました。", "Profile saved."),
      });
    } catch {
      setMessage({
        error: true,
        text: tr(
          "プロファイルを保存できませんでした。入力内容はここに残っています。",
          "The profile could not be saved. Your entries are still here.",
        ),
      });
    }
  }

  function previewNotice() {
    const pane = editorRef.current;
    const model = pane?.getModel();
    if (
      disabled ||
      !pane ||
      !model ||
      pane.getOption(editor.EditorOption.readOnly)
    ) {
      setMessage({ error: true, text: changedMessage() });
      return;
    }
    const before = model.getValue();
    const plan = mixedOrCr
      ? { kind: "lineEndings" as const }
      : planCopyrightNotice(
          path,
          before,
          draft.notice,
          draft.previous,
          model.getEOL(),
        );
    if (plan.kind !== "edit") {
      setMessage({
        error: plan.kind === "unchanged" ? undefined : true,
        text: planMessage(plan.kind),
      });
      return;
    }
    setMessage(undefined);
    setPreview({
      model,
      version: model.getVersionId(),
      before,
      after: before.slice(0, plan.start) + plan.text + before.slice(plan.end),
    });
  }

  function close() {
    setOpen(false);
    setPreview(undefined);
  }

  function apply(edits: editor.IIdentifiedSingleEditOperation[]) {
    if (!preview) return;
    const pane = editorRef.current;
    const { model, version, after } = preview;
    if (
      disabled ||
      mixedOrCr ||
      pane?.getModel() !== model ||
      model.getVersionId() !== version ||
      pane.getOption(editor.EditorOption.readOnly)
    ) {
      setPreview(undefined);
      setMessage({ error: true, text: changedMessage() });
      return;
    }
    if (
      applyPreviewEdits(editorRef, "grove.copyrightNotice", edits, after, {
        trackSelections: true,
      })
    ) {
      close();
    } else {
      setPreview(undefined);
      setMessage({ error: true, text: changedMessage() });
    }
  }

  return (
    <>
      <button
        className={editorAction}
        type="button"
        title={title}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={openNotice}
      >
        <MessageSquarePlus aria-hidden="true" />
        <span data-file-action-label className="@max-[560px]:sr-only">
          {title}
        </span>
      </button>
      {preview ? (
        <EditPreview
          title={tr("著作権通知の差分", "Copyright notice preview")}
          beforeLabel={tr("変更前", "Before")}
          afterLabel={tr("変更後", "After")}
          editableSource={preview.before}
          editableReplacement={preview.after}
          language={preview.model.getLanguageId()}
          path={path}
          close={() => setPreview(undefined)}
          apply={apply}
        >
          <p className="mt-2 text-xs text-grove-dim">
            {tr(
              "適用するとエディターの下書きに反映します。",
              "Apply adds this change to the editor draft.",
            )}
          </p>
        </EditPreview>
      ) : open ? (
        <Modal title={title} close={close}>
          <section className="dialog relative grid w-[min(520px,calc(100vw-1.5rem))]! gap-3 text-sm [&_textarea]:min-w-0 [&_textarea]:resize-y [&_textarea]:rounded [&_textarea]:border [&_textarea]:border-grove-line [&_textarea]:bg-grove-dark [&_textarea]:p-2 [&_textarea]:font-mono">
            <h3>{title}</h3>
            <p className="m-0 wrap-anywhere">
              <code>{path}</code>
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="grid min-w-0 gap-1">
                {tr("プロファイル", "Profile")}
                <select
                  value={selected}
                  onChange={(event) => {
                    const name = event.target.value;
                    setSelected(name);
                    setDraft(
                      profiles?.find((profile) => profile.name === name) ??
                        blankProfile,
                    );
                    setMessage(undefined);
                  }}
                >
                  <option value="">
                    {tr("新規プロファイル", "New profile")}
                  </option>
                  {profiles?.map(({ name }) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid min-w-0 gap-1">
                {tr("プロファイル名", "Profile name")}
                <input
                  value={draft.name}
                  maxLength={MAX_COPYRIGHT_PROFILE_NAME}
                  onChange={(event) =>
                    setDraft({ ...draft, name: event.target.value })
                  }
                />
              </label>
            </div>
            <label className="grid gap-1">
              {tr("通知文", "Notice text")}
              <textarea
                rows={4}
                maxLength={MAX_COPYRIGHT_NOTICE_LENGTH}
                value={draft.notice}
                onChange={(event) =>
                  setDraft({ ...draft, notice: event.target.value })
                }
              />
            </label>
            <div className="grid gap-1">
              <label htmlFor={previousId}>
                {tr("置き換える旧通知文", "Old notice to replace")}
              </label>
              <span
                id={`${previousId}-help`}
                className="text-xs text-grove-dim"
              >
                {tr(
                  "更新時は先頭の行コメントを、コメント記号を除いて入力します。",
                  "For an update, enter the exact leading line comment text without its markers.",
                )}
              </span>
              <textarea
                id={previousId}
                aria-describedby={`${previousId}-help`}
                rows={3}
                maxLength={MAX_COPYRIGHT_NOTICE_LENGTH}
                value={draft.previous}
                onChange={(event) =>
                  setDraft({ ...draft, previous: event.target.value })
                }
              />
            </div>
            {message &&
              (message.error ? (
                <div role="alert" className={editorError}>
                  {message.text}
                </div>
              ) : (
                <output>{message.text}</output>
              ))}
            <div className="bar flex flex-wrap gap-2">
              {selected && (
                <button type="button" onClick={() => updateProfiles(true)}>
                  {tr("プロファイルを削除", "Delete profile")}
                </button>
              )}
              <button
                type="button"
                disabled={
                  !profiles || !draft.name.trim() || !draft.notice.trim()
                }
                onClick={() => updateProfiles(false)}
              >
                {tr("プロファイルを保存", "Save profile")}
              </button>
            </div>
            <div className="bar flex flex-wrap justify-end gap-2">
              <button type="button" onClick={close}>
                {tr("キャンセル", "Cancel")}
              </button>
              <button
                type="button"
                className="primary"
                disabled={disabled || !draft.notice.trim()}
                onClick={previewNotice}
              >
                {tr("差分を確認", "Preview changes")}
              </button>
            </div>
          </section>
        </Modal>
      ) : null}
    </>
  );
}
