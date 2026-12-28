import { useLayoutEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { editorError } from "../editor/editorStyles.ts";

type Outcome = Awaited<ReturnType<typeof call<"applyCherryPick">>>;

export function CherryPickConfirmation({
  session,
  sessionName,
  commit,
  subject,
  base,
  token,
  back,
  openSession,
  openRecovery,
}: {
  session: string;
  sessionName: string;
  commit: string;
  subject: string;
  base: string;
  token: string;
  back: () => void;
  openSession: (id: string) => void;
  openRecovery: () => void;
}) {
  const [result, setResult] = useState<Outcome | "applying" | "error">();
  const active = useDialogLifetime();
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => heading.current?.focus(), []);
  const blocked =
    result && typeof result === "object" && !("session" in result)
      ? result.status
      : undefined;

  async function apply() {
    if (result) return;
    heading.current?.focus();
    setResult("applying");
    try {
      const outcome = await call("applyCherryPick", session, token);
      if (active.current) setResult(outcome);
    } catch {
      if (active.current) setResult("error");
    }
  }

  return (
    <div className="flex min-h-0 flex-col items-start gap-3 overflow-auto">
      <h3 ref={heading} tabIndex={-1} className="m-0 text-sm font-semibold">
        {tr("新規セッションへの取り込み", "Cherry-pick into a new session")}
      </h3>
      <dl className="m-0 grid max-w-full gap-2 text-xs">
        <div>
          <dt>{tr("取り込むコミット", "Commit to cherry-pick")}</dt>
          {subject && <dd className="m-0 wrap-anywhere">{subject}</dd>}
          <dd className="m-0 font-mono wrap-anywhere">{commit}</dd>
        </div>
        <div>
          <dt>{tr("新規セッションの開始点", "New session starting commit")}</dt>
          <dd className="m-0 wrap-anywhere">{sessionName} · HEAD</dd>
          <dd className="m-0 font-mono wrap-anywhere">{base}</dd>
        </div>
      </dl>
      {!result && (
        <p className="m-0 text-grove-dim">
          {tr(
            "セッションの HEAD から新しい作業ツリーを作り、選んだコミットを1件取り込みます。",
            "Create a worktree from the current session’s HEAD and cherry-pick this commit.",
          )}
        </p>
      )}
      {result === "applying" ? (
        <output>{tr("コミットを取り込み中…", "Cherry-picking commit…")}</output>
      ) : blocked ? (
        <div role="alert" className={editorError}>
          {blocked === "base-changed"
            ? tr(
                "セッションの HEAD が変わりました。比較に戻り、親と比較し直してください。",
                "The session HEAD changed. Go back and compare with the parent again.",
              )
            : tr(
                "Git の置換参照があるため取り込めません。置換参照のないリポジトリでやり直してください。",
                "This repository has Git replacement refs. Use a repository without replacement refs to cherry-pick.",
              )}
        </div>
      ) : result === "error" ? (
        <>
          <div role="alert" className={editorError}>
            {tr(
              "取り込みを完了できませんでした。新規セッションと、作成が中断されたセッションに作業先が残っていないか確認してください。",
              "Couldn’t complete the cherry-pick. Check the session list and interrupted session setup for any worktree that was created.",
            )}
          </div>
          <button type="button" onClick={openRecovery}>
            {tr(
              "作成が中断されたセッションを確認",
              "Check interrupted session setup",
            )}
          </button>
        </>
      ) : result && "session" in result ? (
        <>
          <output>
            {result.status === "applied"
              ? tr("コミットを取り込みました。", "Commit cherry-picked.")
              : result.status === "conflict"
                ? tr(
                    "競合が発生しました。新規セッションの「Git の競合」で確認してください。",
                    "A conflict occurred. Open Git conflicts in the new session to review it.",
                  )
                : tr(
                    "取り込みが停止しました。新規セッションのターミナルで git status を確認してください。",
                    "The cherry-pick stopped. Run git status in the new session’s terminal.",
                  )}
          </output>
          <button type="button" onClick={() => openSession(result.session.id)}>
            {tr("新規セッションを開く", "Open new session")}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="border border-grove-line text-grove-green"
          onClick={() => void apply()}
        >
          {tr("取り込みを確定する", "Confirm cherry-pick")}
        </button>
      )}
      {(!result || result === "error" || blocked) && (
        <button type="button" onClick={back}>
          {tr("比較に戻る", "Back to comparison")}
        </button>
      )}
    </div>
  );
}
