import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import { english, ja, tr } from "../../shared/ja.ts";
import { reviewPractice } from "../settings/keyboard.ts";

const DiffReview = lazy(async () => {
  try {
    if (!english) await import("monaco-editor/nls/lang/ja.js");
    return { default: (await import("./DiffReview.tsx")).DiffReview };
  } catch {
    return { default: UnavailableDiff };
  }
});

function UnavailableDiff() {
  return (
    <p role="alert">
      {tr(
        "練習の差分を読み込めませんでした。作業を保存してから Grove を再起動してください。",
        "Couldn't load the practice diff. Save your work and restart Grove.",
      )}
    </p>
  );
}

const before = [
  "export function shouldRetry(attempt, temporaryError) {",
  "  const maxAttempts = 3;",
  "  return temporaryError && attempt < maxAttempts;",
  "}",
  "",
].join("\n");
const after = before.replace("maxAttempts = 3", "maxAttempts = 1");
const targetLine = 2;
const targetHint = tr(
  `変更後の ${targetLine} 行目を 1 行だけ選んでください。`,
  `Select only line ${targetLine} on the modified side.`,
);
const completionKey = "grove.practice.review.v1";
type Completion = "pending" | "completed" | "read-failed" | "write-failed";

function readCompletion(): Completion {
  try {
    return localStorage.getItem(completionKey) === "complete"
      ? "completed"
      : "pending";
  } catch {
    return "read-failed";
  }
}

export function ReviewPractice({ close }: { close: () => void }) {
  const [completion, setCompletion] = useState(readCompletion);
  const [repeating, setRepeating] = useState(false);
  const completed =
    !repeating && (completion === "completed" || completion === "write-failed");
  const heading = useRef<HTMLHeadingElement>(null);
  const completionAction = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (completed) completionAction.current?.focus();
  }, [completed, completion]);

  function saveCompletion() {
    setRepeating(false);
    try {
      localStorage.setItem(completionKey, "complete");
      setCompletion("completed");
    } catch {
      setCompletion("write-failed");
    }
  }

  return (
    <section className="dialog grid w-[min(720px,calc(100vw-24px))]! gap-3 p-4!">
      <header className="flex min-w-0 items-center justify-between gap-2">
        <h3
          className="m-0!"
          ref={heading}
          tabIndex={-1}
          data-dialog-initial-focus={completed ? undefined : ""}
        >
          {ja(reviewPractice)}
        </h3>
        <button
          type="button"
          className="shrink-0 px-[6px] text-[18px] leading-none"
          aria-label={tr("練習を閉じる", "Close practice")}
          onClick={close}
        >
          ×
        </button>
      </header>
      {completed ? (
        <>
          <output>{tr("練習完了", "Practice complete")}</output>
          {completion === "write-failed" && (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="m-0! text-[#ffaaa2]!">
                {tr(
                  "完了を保存できませんでした。",
                  "Couldn't save completion.",
                )}
              </p>
              <button
                type="button"
                ref={completionAction}
                onClick={saveCompletion}
              >
                {tr("完了の保存を再試行", "Retry saving completion")}
              </button>
            </div>
          )}
          <button
            type="button"
            className="justify-self-start"
            ref={completion === "write-failed" ? undefined : completionAction}
            data-dialog-initial-focus
            onClick={() => {
              heading.current?.focus();
              setRepeating(true);
            }}
          >
            {tr("もう一度練習", "Practice again")}
          </button>
        </>
      ) : (
        <>
          <div className="grid gap-1 [&>p]:m-0!">
            <p>
              {tr(
                `試行の上限が 3 回から 1 回に減りました。retry.js の変更後の ${targetLine} 行目を選び、コメントを追加してください。`,
                `The attempt limit dropped from 3 to 1. Select line ${targetLine} on the modified side of retry.js and add a comment.`,
              )}
            </p>
            <p>
              {tr(
                "「次の変更箇所」でも行へ移動できます。選んだら Alt+C を押すか「コメント」を選びます。",
                "Use Next change to jump to the line. Then press Alt+C or choose Comment.",
              )}
            </p>
            <p>
              {tr(
                "この端末に練習の完了だけを記録します。",
                "Only completion is recorded on this device.",
              )}
            </p>
            {completion === "read-failed" && (
              <p role="alert" className="text-[#ffaaa2]!">
                {tr(
                  "前回の完了を読み込めませんでした。このまま練習を始められます。",
                  "Couldn't read previous completion. You can still practice.",
                )}
              </p>
            )}
          </div>
          <div className="flex h-[min(350px,45dvh)] min-h-[235px] min-w-0 flex-col overflow-hidden rounded border border-grove-line">
            <Suspense
              fallback={
                <output>{tr("差分を読み込み中…", "Loading the diff…")}</output>
              }
            >
              <DiffReview
                before={before}
                after={after}
                path="retry.js"
                revisionKey="review-practice"
                split={false}
                waitForDiffNavigation
                commentDraftStorage="memory"
                deletedLineHint={targetHint}
                validateCommentAnchor={({ side, start, end }) =>
                  side === "new" && start === targetLine && end === targetLine
                    ? undefined
                    : targetHint
                }
                onComment={async () => saveCompletion()}
              />
            </Suspense>
          </div>
        </>
      )}
    </section>
  );
}
