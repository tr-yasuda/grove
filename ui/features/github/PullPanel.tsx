import { useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import type { Api } from "../../../src/service.ts";

type Snapshot = NonNullable<Awaited<ReturnType<Api["githubPull"]>>>;
type Request = Parameters<Api["githubPull"]>[1];

export function PullPanel({ id, disabled }: { id: string; disabled: boolean }) {
  const [data, setData] = useState<Snapshot>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [base, setBase] = useState("main");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  async function execute(request: Request) {
    if (pending) return;
    setPending(true);
    setConfirmed(false);
    setMessage("");
    try {
      const value = await call("githubPull", id, request);
      setConfirmed(false);
      setData(value ?? undefined);
      if (!value)
        setMessage(
          tr(
            "リクエストを送りました。GitHub で結果を確認してください。",
            "Request sent. Check the result on GitHub.",
          ),
        );
    } catch (error) {
      setMessage(String(error));
      setData(undefined);
    } finally {
      setPending(false);
    }
  }
  const pr = data?.pr;
  const context = data && {
    repository: data.repository,
    branch: data.branch,
    head: data.head,
  };
  return (
    <section className="dialog flex flex-col gap-2 overflow-auto">
      <p>
        {tr(
          "認証済みの GitHub CLI で origin の公開済みブランチを確認します。未コミットの変更は送信しません。",
          "Use the signed-in GitHub CLI to check the branch on origin. Local edits stay here.",
        )}
      </p>
      <button
        type="button"
        disabled={pending}
        onClick={() => execute({ kind: "read" })}
      >
        {tr("GitHub から取得", "Refresh from GitHub")}
      </button>
      {message && <output>{message}</output>}
      {data && context && (
        <>
          <p>
            {data.repository} · {data.branch} · {data.head.slice(0, 8)}
          </p>
          {pr ? (
            <>
              <strong>
                #{pr.number} {pr.title}
              </strong>
              <p>{pr.url}</p>
              <p>
                {pr.headRefOid !== data.head &&
                  tr(
                    "ローカルと PR の版が異なります。",
                    "PR and local commits differ.",
                  )}{" "}
                {pr.reviewDecision} · {pr.mergeable}
              </p>
              {pr.statusCheckRollup?.map((c, i) => (
                <div key={i}>
                  {c.name ?? c.context} · {c.conclusion || c.state || c.status}
                </div>
              ))}
              {pr.reviews.map((r, i) => (
                <details key={i}>
                  <summary>
                    {r.author?.login} · {r.state}
                  </summary>
                  <p className="whitespace-pre-wrap">{r.body}</p>
                </details>
              ))}
              <p>
                {tr(
                  "行コメント（先頭100件まで。古い指摘を含む）",
                  "Inline comments (first 100, including old feedback)",
                )}
              </p>
              {data.comments.map((c, i) => (
                <details key={i}>
                  <summary>
                    {c.user?.login} · {c.path}:{c.line ?? "—"}
                  </summary>
                  <p className="whitespace-pre-wrap">{c.body}</p>
                </details>
              ))}
              {data.mergeable ? (
                <>
                  <label>
                    <input
                      type="checkbox"
                      disabled={pending || disabled}
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    {tr(
                      "指摘とマージ先を確認した",
                      "I checked the feedback and target",
                    )}{" "}
                    · {pr.baseRefName} {pr.baseRefOid.slice(0, 8)}
                  </label>
                  <button
                    type="button"
                    disabled={!confirmed || disabled || pending}
                    onClick={() =>
                      execute({
                        ...context,
                        kind: "merge",
                        number: pr.number,
                        base: pr.baseRefOid,
                        baseName: pr.baseRefName,
                      })
                    }
                  >
                    {tr("この版をマージ", "Merge this revision")}
                  </button>
                </>
              ) : (
                <p>
                  {tr(
                    "マージには同じ版、承認、CI 成功、競合なしが必要です。",
                    "Merge needs matching commits, approval, green checks and no conflicts.",
                  )}
                </p>
              )}
            </>
          ) : (
            <>
              <label>
                {tr("マージ先", "Base")}{" "}
                <input value={base} onChange={(e) => setBase(e.target.value)} />
              </label>
              <input
                aria-label={tr("PR タイトル", "PR title")}
                placeholder="feat(scope): …"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
              <textarea
                aria-label={tr("PR 本文", "PR body")}
                value={body}
                onChange={(e) => setBody(e.target.value)}
              />
              <button
                type="button"
                disabled={disabled || pending || !title.trim() || !base.trim()}
                onClick={() =>
                  execute({ ...context, kind: "create", base, title, body })
                }
              >
                {tr(
                  "公開済みブランチから PR を作成",
                  "Open PR for pushed branch",
                )}
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
