import { useLayoutEffect, useRef, useState } from "react";
import type { GitLabIssue } from "../../../src/modules/gitlab/client.ts";
import type { GitLabReview } from "../../../src/modules/gitlab/review.ts";
import { call } from "../../shared/bridge.ts";
import { english, tr } from "../../shared/ja.ts";
import { GitLabReviewContent } from "./GitLabReviewContent.tsx";

type PanelIssue = GitLabIssue | "draft-storage";

function explanation(issue: PanelIssue) {
  switch (issue) {
    case "remote":
      return tr(
        "作業先の GitLab.com remote を確認できません。設定を確認して開き直してください。",
        "Couldn't verify the worktree's GitLab.com remote. Check its Git settings and reopen this view.",
      );
    case "unavailable":
      return tr(
        "公開 MR を取得できません。MR 番号と公開範囲を確認してください。",
        "Couldn't retrieve this public MR. Check the MR number and visibility.",
      );
    case "incomplete":
      return tr(
        "差分または会話をすべて取得できませんでした。MR を読み込み直してください。",
        "The diff or discussions could not be retrieved in full. Reload the MR.",
      );
    case "changed":
      return tr(
        "MR の版または会話が変わりました。MR を読み込み直して指摘を確認してください。",
        "The MR version or discussions changed. Reload the MR and check the findings.",
      );
    case "size":
      return tr(
        "差分または会話が Grove の取得上限を超えました。GitLab.com で確認してください。",
        "The diff or discussions exceed Grove's download limit. Review them on GitLab.com.",
      );
    case "draft-size":
      return tr(
        "下書きに追加できる容量を超えました。選ぶ指摘を減らしてください。",
        "The selected findings exceed the available draft space. Select fewer findings.",
      );
    case "draft-storage":
      return tr(
        "下書きを保存できません。空き容量と保存権限を確認して再試行してください。容量が足りない場合は指摘を減らしてください。",
        "Couldn't save the draft. Check available space and write permissions, then try again. If space is limited, select fewer findings.",
      );
    case "archived":
      return tr(
        "アーカイブ済みのセッションには追加できません。",
        "Findings can't be added to an archived session.",
      );
    case "request":
      return tr(
        "GitLab.com の応答を取得できません。接続を確認して読み込み直してください。",
        "Couldn't retrieve a response from GitLab.com. Check your connection and reload the MR.",
      );
  }
}

export function GitLabPanel({
  session,
  archived,
  onClose,
  onDraft,
}: {
  session: string;
  archived: boolean;
  onClose: () => void;
  onDraft?: (text: string) => boolean | Promise<boolean>;
}) {
  const [projects, setProjects] = useState<string[]>();
  const [project, setProject] = useState("");
  const [mrNumber, setMrNumber] = useState("");
  const [review, setReview] = useState<GitLabReview>();
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState<"review" | "draft">();
  const [failure, setFailure] = useState<PanelIssue>();
  const [draftAdded, setDraftAdded] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const pending = useRef<symbol>(undefined);

  useLayoutEffect(() => {
    heading.current?.focus();
    const request = Symbol();
    pending.current = request;
    void call("gitlabProjects", session).then(
      (result) => {
        if (pending.current !== request) return;
        pending.current = undefined;
        if ("issue" in result) setFailure(result.issue);
        else {
          setProjects(result);
          setProject(result[0] ?? "");
        }
      },
      () => {
        if (pending.current !== request) return;
        pending.current = undefined;
        setFailure("remote");
      },
    );
    return () => {
      pending.current = undefined;
    };
  }, [session]);

  useLayoutEffect(() => {
    if (review) reviewHeading.current?.focus();
  }, [review]);

  const number = /^[0-9]+$/.test(mrNumber) ? Number(mrNumber) : 0;
  const validNumber = Number.isSafeInteger(number) && number > 0;
  const destination = `https://gitlab.com/${project}${validNumber ? `/-/merge_requests/${number}` : ""}`;

  function editTarget() {
    setReview(undefined);
    setSelected([]);
    setFailure(undefined);
    setDraftAdded(false);
  }

  async function loadReview() {
    if (!project || !validNumber || pending.current !== undefined) return;
    const request = Symbol();
    pending.current = request;
    editTarget();
    setLoading("review");
    setNeedsReload(false);
    try {
      const result = await call("gitlabReview", session, project, number);
      if (pending.current !== request) return;
      if ("issue" in result) setFailure(result.issue);
      else setReview(result);
    } catch {
      if (pending.current === request) setFailure("request");
    } finally {
      if (pending.current === request) {
        pending.current = undefined;
        setLoading(undefined);
      }
    }
  }

  async function addToDraft() {
    if (
      !onDraft ||
      !review ||
      !selected.length ||
      pending.current !== undefined ||
      archived ||
      needsReload
    )
      return;
    const request = Symbol();
    pending.current = request;
    setFailure(undefined);
    setDraftAdded(false);
    setLoading("draft");
    try {
      const result = await call(
        "gitlabDraft",
        session,
        project,
        number,
        selected,
        english ? "en" : "ja",
      );
      if (pending.current !== request) return;
      if (typeof result === "string") {
        const saved = await onDraft(result);
        if (pending.current !== request) return;
        if (saved) {
          setSelected([]);
          setDraftAdded(true);
        } else setFailure("draft-storage");
      } else {
        setFailure(result.issue);
        setNeedsReload(result.issue !== "draft-size");
      }
    } catch {
      if (pending.current === request) {
        setFailure("request");
        setNeedsReload(true);
      }
    } finally {
      if (pending.current === request) {
        pending.current = undefined;
        setLoading(undefined);
      }
    }
  }

  return (
    <section
      className="panel activity min-w-0"
      aria-labelledby="gitlab-panel-title"
    >
      <div className="tabs justify-between">
        <h2 id="gitlab-panel-title" tabIndex={-1} ref={heading}>
          GitLab
        </h2>
        <button type="button" onClick={onClose}>
          {tr("履歴に戻る", "Back to activity")}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3">
        <p className="mt-0 mb-3 text-xs text-grove-dim">
          {tr(
            "GitLab.com の公開 MR を読み取り専用で開きます。",
            "Open public GitLab.com merge requests in read-only mode.",
          )}
        </p>
        {!projects && !failure && (
          <output>
            {tr("作業先の remote を確認中…", "Checking the worktree remotes…")}
          </output>
        )}
        {projects?.length === 0 && (
          <p>
            {tr(
              "作業先に GitLab.com の取得用 remote を設定すると、ここから MR を開けます。",
              "Configure a GitLab.com fetch remote in the worktree to open a merge request here.",
            )}
          </p>
        )}
        {project && (
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void loadReview();
            }}
          >
            {projects && projects.length > 1 && (
              <label className="grid gap-1 text-sm">
                {tr(
                  "取得用 remote のプロジェクト",
                  "Project from fetch remote",
                )}
                <select
                  className="w-full !max-w-full border border-grove-line"
                  value={project}
                  disabled={!!loading}
                  onChange={(event) => {
                    setProject(event.currentTarget.value);
                    editTarget();
                  }}
                >
                  {projects.map((path) => (
                    <option key={path}>{path}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              {tr("MR 番号", "MR number")}
              <input
                className="w-20 rounded border border-grove-line bg-grove-dark px-2 py-1"
                inputMode="numeric"
                value={mrNumber}
                maxLength={16}
                disabled={!!loading}
                onChange={(event) => {
                  setMrNumber(event.currentTarget.value);
                  editTarget();
                }}
              />
            </label>
            <p className="m-0 wrap-anywhere text-xs">
              <span className="mr-2 text-grove-dim">
                {tr("取得先", "Read from")}
              </span>
              <code>{destination}</code>
            </p>
            <button
              type="submit"
              className="w-fit border border-grove-line"
              disabled={!validNumber || !!loading}
            >
              {tr("MR を読み込む", "Load MR")}
            </button>
          </form>
        )}
        {loading === "review" && (
          <output className="mt-2 block text-sm">
            {tr("差分と会話を読み込み中…", "Loading diff and discussions…")}
          </output>
        )}
        {failure && !review && (
          <p role="alert" className="my-2 text-sm text-amber-200">
            {explanation(failure)}
          </p>
        )}
        {review && (
          <div className="mt-3 grid min-w-0 gap-2 border-t border-grove-line pt-3">
            <h3
              ref={reviewHeading}
              tabIndex={-1}
              className="m-0 wrap-anywhere font-semibold"
            >
              !{number} · {review.title}
            </h3>
            <p className="m-0 wrap-anywhere text-xs text-grove-dim">
              {tr("差分の head", "Diff head")}{" "}
              <code title={review.version.head}>
                {review.version.head.slice(0, 12)}
              </code>
            </p>
            <p className="m-0 text-xs text-grove-dim">
              {tr(
                "会話ごとに GitLab が返す1行を照合します。複数行の範囲は GitLab.com で確認してください。",
                "Grove checks one line reported by GitLab for each discussion. Verify multiline ranges on GitLab.com.",
              )}
            </p>
            {review.files.some((file) => file.patch === null) && (
              <p className="m-0 text-xs text-amber-200">
                {tr(
                  "一部のファイルのテキスト差分を取得できません。",
                  "Text diffs are unavailable for some files.",
                )}
              </p>
            )}
            <GitLabReviewContent
              review={review}
              selected={selected}
              disabled={!!loading || needsReload || archived}
              toggle={(fingerprint) => {
                setDraftAdded(false);
                setSelected((previous) =>
                  previous.includes(fingerprint)
                    ? previous.filter((key) => key !== fingerprint)
                    : [...previous, fingerprint],
                );
              }}
            />
          </div>
        )}
      </div>
      {review && (
        <div className="grid gap-1 border-t border-grove-line p-2">
          {failure && (
            <p role="alert" className="m-0 text-sm text-amber-200">
              {explanation(failure)}
            </p>
          )}
          {draftAdded && (
            <output className="text-sm">
              {tr(
                "依頼の下書きに追加しました。",
                "Added to the request draft.",
              )}
            </output>
          )}
          {loading === "draft" && (
            <output className="text-sm">
              {tr("選んだ指摘を再確認中…", "Rechecking selected findings…")}
            </output>
          )}
          {!archived && (
            <div className="flex flex-wrap items-center gap-2">
              {needsReload ? (
                <button
                  type="button"
                  className="border border-grove-line"
                  onClick={() => void loadReview()}
                >
                  {tr("MR を再読み込み", "Reload MR")}
                </button>
              ) : (
                <button
                  type="button"
                  className="primary whitespace-normal"
                  disabled={!onDraft || !selected.length || !!loading}
                  onClick={() => void addToDraft()}
                >
                  {tr("修正依頼の下書きに追加", "Add to request draft")}
                </button>
              )}
              <small aria-live="polite" className="text-grove-dim">
                {tr(`${selected.length} 件選択`, `${selected.length} selected`)}
              </small>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
