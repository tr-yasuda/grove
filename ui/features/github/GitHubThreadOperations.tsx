import { z } from "zod";
import type {
  GitHubPull,
  GitHubReviewThread,
} from "../../../src/modules/github/read.ts";
import { tr } from "../../shared/ja.ts";
import { useGitHubDraft } from "./useGitHubDraft.ts";
import { editorAction } from "../editor/editorStyles.ts";
import type { Confirmation } from "./confirmation.ts";

type Props = {
  pull: GitHubPull;
  thread: GitHubReviewThread;
  confirm: (request: Confirmation) => void;
  disabled: boolean;
  sessionId?: string;
};

export function GitHubThreadOperations({ sessionId, ...props }: Props) {
  const key = `draft-github-reply:${JSON.stringify([sessionId, props.pull.url, props.thread.id])}`;
  return <GitHubThreadForm key={key} draftKey={key} {...props} />;
}

function GitHubThreadForm({
  draftKey,
  pull,
  thread,
  confirm,
  disabled,
}: Omit<Props, "sessionId"> & {
  draftKey: string;
}) {
  const {
    value: reply,
    save,
    clearSubmitted,
    draftVersion,
  } = useGitHubDraft(draftKey, z.string(), "");
  const root = thread.comments[0];
  if (!root) return null;
  const version = {
    number: pull.number,
    baseSha: pull.baseSha,
    headSha: pull.headSha,
  };
  let location = thread.path;
  if (typeof thread.line === "number")
    location += `:${typeof thread.startLine === "number" && thread.startLine !== thread.line ? `${thread.startLine}–` : ""}${thread.line}`;
  const side =
    thread.side === "LEFT" ? tr("変更前", "Before") : tr("変更後", "After");
  const target = `${location} (${side})\n@${root.author}\n${root.body}`;

  return (
    <form
      aria-label={`${tr("スレッドの操作", "Review thread actions")} ${location} @${root.author}`}
      className="grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || !reply.trim()) return;
        confirm({
          title: tr(
            "GitHub のレビューコメントに返信",
            "Reply to GitHub review comment",
          ),
          details: `${target}\n\n${tr("返信本文", "Reply")}\n${reply}`,
          action: {
            kind: "reply",
            ...version,
            commentId: root.id,
            body: reply,
          },
          draftVersion,
          onSuccess: clearSubmitted,
        });
      }}
    >
      <label className="grid gap-1">
        {tr("返信本文", "Reply body")}
        <textarea
          className="w-full min-w-0 rounded border border-grove-line bg-[#121514] p-2 outline-grove-green disabled:opacity-55"
          rows={2}
          value={reply}
          disabled={disabled}
          onChange={(event) => save(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className={editorAction}
          disabled={disabled || !reply.trim()}
        >
          {tr("返信を確認", "Confirm reply")}
        </button>
        {!thread.isResolved && (
          <button
            type="button"
            className={editorAction}
            disabled={disabled || pull.state !== "open"}
            onClick={() =>
              confirm({
                title: tr(
                  "GitHub のスレッドを解決",
                  "Resolve GitHub review thread",
                ),
                details: target,
                action: { kind: "resolve", ...version, threadId: thread.id },
              })
            }
          >
            {tr("スレッドの解決を確認", "Confirm thread resolution")}
          </button>
        )}
      </div>
    </form>
  );
}
