import { useState } from "react";
import type { GitLabDiscussion } from "../../../src/modules/gitlab/discussions.ts";
import type { GitLabReview } from "../../../src/modules/gitlab/review.ts";
import { tr } from "../../shared/ja.ts";

function statusText(status: GitLabDiscussion["status"]) {
  switch (status) {
    case "current":
      return tr("現在版の行と一致", "Line matches current version");
    case "outdated":
      return tr("旧版", "Outdated version");
    case "unverified":
      return tr("差分の行を確認できません", "Diff lines could not be verified");
    case "resolved":
      return tr("解決済み", "Resolved");
  }
}

function LineExcerpt({ discussion }: { discussion: GitLabDiscussion }) {
  const location = discussion.location;
  if (!location) return null;
  return (
    <div className="min-w-0 rounded border border-grove-line bg-grove-dark px-2 py-1 font-mono text-xs">
      {location.lines.map(({ marker, text, oldLine, newLine }, index) => (
        <div key={index}>
          <div className="flex flex-wrap gap-x-3 text-grove-dim">
            {oldLine !== undefined && (
              <span>
                {tr("変更前", "Before")} L{oldLine}
              </span>
            )}
            {newLine !== undefined && (
              <span>
                {tr("変更後", "After")} L{newLine}
              </span>
            )}
          </div>
          <code
            className={`wrap-anywhere whitespace-pre-wrap ${marker === "+" ? "text-emerald-200" : marker === "-" ? "text-rose-300" : ""}`}
          >
            {marker}
            {text}
          </code>
        </div>
      ))}
    </div>
  );
}

function DiscussionCard({
  discussion,
  selected,
  disabled,
  toggle,
}: {
  discussion: GitLabDiscussion;
  selected: string[];
  disabled: boolean;
  toggle: (fingerprint: string) => void;
}) {
  const { fingerprint, oldPath, newPath, notes, status } = discussion;
  const renamed = oldPath && newPath && oldPath !== newPath;
  return (
    <article className="grid min-w-0 gap-2 rounded border border-grove-line p-2">
      <header className="grid min-w-0 gap-1">
        {renamed && (
          <small className="wrap-anywhere text-grove-dim">
            {tr("変更前", "Before")} <code>{oldPath}</code>
          </small>
        )}
        {newPath && <code className="wrap-anywhere">{newPath}</code>}
        <span
          className={
            status === "current"
              ? "text-xs text-emerald-200"
              : "text-xs text-grove-dim"
          }
        >
          {statusText(status)}
        </span>
      </header>
      <LineExcerpt discussion={discussion} />
      {notes.map((note, index) => (
        <div
          key={note.id}
          className="grid min-w-0 gap-1 border-t border-grove-line pt-2"
        >
          {note.author && (
            <span className="wrap-anywhere text-xs text-grove-dim">
              {note.author}
            </span>
          )}
          {index === 0 && fingerprint ? (
            <label className="flex min-w-0 items-start gap-2">
              <input
                type="checkbox"
                checked={selected.includes(fingerprint)}
                disabled={disabled}
                onChange={() => toggle(fingerprint)}
              />
              <span className="m-0 wrap-anywhere whitespace-pre-wrap">
                {note.body}
              </span>
            </label>
          ) : (
            <p className="m-0 wrap-anywhere whitespace-pre-wrap">{note.body}</p>
          )}
        </div>
      ))}
    </article>
  );
}

function fileStatus(status: GitLabReview["files"][number]["status"]) {
  switch (status) {
    case "added":
      return tr("追加", "Added");
    case "deleted":
      return tr("削除", "Deleted");
    case "renamed":
      return tr("改名", "Renamed");
    case "modified":
      return tr("変更", "Modified");
  }
}

function FilePatch({ file }: { file: GitLabReview["files"][number] }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="min-w-0 rounded border border-grove-line"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer wrap-anywhere px-2 py-1.5">
        <span className="mr-2 text-xs text-grove-dim">
          {fileStatus(file.status)}
        </span>
        <code>
          {file.oldPath !== file.newPath && <>{file.oldPath} → </>}
          {file.newPath}
        </code>
      </summary>
      {open &&
        (file.patch ? (
          <pre className="m-0 overflow-auto border-t border-grove-line bg-grove-dark p-2 font-mono text-xs">
            {file.patch}
          </pre>
        ) : (
          <p className="m-0 border-t border-grove-line p-2 text-sm text-grove-dim">
            {tr(
              "このファイルのテキスト差分を取得できません。",
              "The text diff for this file is unavailable.",
            )}
          </p>
        ))}
    </details>
  );
}

export function GitLabReviewContent({
  review,
  selected,
  disabled,
  toggle,
}: {
  review: GitLabReview;
  selected: string[];
  disabled: boolean;
  toggle: (fingerprint: string) => void;
}) {
  const [view, setView] = useState<"discussions" | "diff">("discussions");
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          className="aria-pressed:bg-grove-sel"
          aria-pressed={view === "discussions"}
          onClick={() => setView("discussions")}
        >
          {tr("行の会話", "Line discussions")} · {review.discussions.length}
        </button>
        <button
          type="button"
          className="aria-pressed:bg-grove-sel"
          aria-pressed={view === "diff"}
          onClick={() => setView("diff")}
        >
          {tr("変更ファイル", "Changed files")} · {review.files.length}
        </button>
      </div>
      {view === "discussions" ? (
        review.discussions.length ? (
          review.discussions.map((discussion) => (
            <DiscussionCard
              key={discussion.id}
              discussion={discussion}
              selected={selected}
              disabled={disabled}
              toggle={toggle}
            />
          ))
        ) : (
          <p className="text-grove-dim">
            {tr(
              "行に結び付いた会話はありません。",
              "There are no line discussions.",
            )}
          </p>
        )
      ) : review.files.length ? (
        review.files.map((file) => (
          <FilePatch
            key={JSON.stringify([file.oldPath, file.newPath])}
            file={file}
          />
        ))
      ) : (
        <p className="text-grove-dim">
          {tr("変更ファイルはありません。", "There are no changed files.")}
        </p>
      )}
    </div>
  );
}
