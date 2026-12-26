import { useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { ja, tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import type { Detail } from "./Activity.tsx";

export function AnswerRequest({
  sessionId,
  request,
}: {
  sessionId: string;
  request: Detail["asks"][number];
}) {
  const locked = useRef(false);
  const composing = useRef(false);
  // Only free-text questions can have drafts. Never restore a permission choice.
  // Session storage survives a language reload but not the end of this window.
  const draftKey =
    request.kind === "input"
      ? JSON.stringify(["reply", sessionId, request.id])
      : undefined;
  const [initialReply] = useState(() => {
    try {
      return draftKey ? (sessionStorage.getItem(draftKey) ?? "") : "";
    } catch {
      return "";
    }
  });
  const [storageFailed, setStorageFailed] = useState(false);
  function rememberReply(value: string) {
    if (!draftKey) return;
    try {
      if (value) sessionStorage.setItem(draftKey, value);
      else sessionStorage.removeItem(draftKey);
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }
  const [submitted, setSubmitted] = useState(false);
  const [failure, setFailure] = useState("");
  async function respond(answer: string) {
    // Keep this request locked after success until the session refresh replaces it.
    if (locked.current) return;
    locked.current = true;
    setSubmitted(true);
    setFailure("");
    try {
      await call("answer", sessionId, request.id, answer);
      rememberReply("");
    } catch (error) {
      locked.current = false;
      setSubmitted(false);
      setFailure(
        String(error) ||
          tr("回答できませんでした。", "Couldn't send your reply."),
      );
    }
  }
  return (
    <div className="ask">
      <strong>
        {ja(request.kind)}
        {request.approvalSeq && ` #${request.approvalSeq}`}
      </strong>
      {request.fileApproval ? (
        <>
          <span> · {tr("ファイルの変更", "File changes")}</span>
          {request.fileApproval.reason && <p>{request.fileApproval.reason}</p>}
          {request.fileApproval.changes.map(
            ({ path, diff, ...metadata }, index) => (
              <section
                key={`${index}:${path}`}
                aria-label={path}
                className="my-2 wrap-anywhere"
              >
                <strong className="whitespace-pre-wrap">{path}</strong>
                {Object.keys(metadata).length > 0 && (
                  <pre>{JSON.stringify(metadata)}</pre>
                )}
                <pre className="border-l-2 border-grove-line pl-2">{diff}</pre>
              </section>
            ),
          )}
          <details>
            <summary>{tr("承認要求の全文", "Full approval request")}</summary>
            <pre>{request.text}</pre>
          </details>
        </>
      ) : (
        <pre>{request.text}</pre>
      )}
      {storageFailed && (
        <div role="alert">
          {tr(
            "回答の下書きを保存できません。画面を離れる前に入力内容をコピーしてください。",
            "Couldn't save the reply draft. Copy your text before leaving.",
          )}
        </div>
      )}
      {failure && <div role="alert">{failure}</div>}
      {request.options?.length ? (
        request.options.map((option) => (
          <button
            type="button"
            key={option}
            data-decision={option}
            disabled={submitted}
            onClick={() => void respond(option)}
          >
            {ja(option)}
          </button>
        ))
      ) : (
        <form
          onSubmit={(submitEvent) => {
            submitEvent.preventDefault();
            if (composing.current) return;
            const answer = new FormData(submitEvent.currentTarget).get(
              "answer",
            );
            if (typeof answer === "string") void respond(answer);
          }}
        >
          <input
            aria-label={tr("回答", "Reply")}
            name="answer"
            defaultValue={initialReply}
            onChange={(event) => rememberReply(event.currentTarget.value)}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onBlur={() => {
              composing.current = false;
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.nativeEvent.isComposing &&
                isCompositionKey(event.nativeEvent)
              )
                event.preventDefault();
            }}
            readOnly={submitted}
          />
          <button type="submit" disabled={submitted}>
            {tr("回答", "Reply")}
          </button>
        </form>
      )}
    </div>
  );
}
