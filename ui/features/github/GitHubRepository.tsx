import { useCallback, useRef, useState, type FormEvent } from "react";
import type { GitHubLink } from "../../../src/modules/github/links.ts";
import type { Api } from "../../../src/service.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import {
  focusGitHubHeading,
  GitHubPartial,
  GitHubQueryStatus,
} from "./GitHubFeedback.tsx";
import { GitHubPublish } from "./GitHubPublish.tsx";
import { GitHubPullDetails } from "./GitHubPullDetails.tsx";
import { GitHubWorkflow } from "./GitHubWorkflow.tsx";
import type { Confirmation } from "./confirmation.ts";
import { useGitHubQuery } from "./useGitHubQuery.ts";

type Local = Extract<Awaited<ReturnType<Api["githubLocal"]>>, { head: string }>;
type Destination = { kind: "pull" | "issue" | "run"; number: number };
type Props = {
  repo: string;
  local: Local;
  revision: number;
  sessionId: string;
  disabled: boolean;
  busy: boolean;
  confirm: (request: Confirmation) => void;
  run: (operation: () => Promise<string | void>) => Promise<void>;
  onDraft?: (text: string) => void;
  onCreated: (id: string) => void;
};

const tabs = [
  { key: "pull", name: "PR" },
  { key: "issue", name: "Issues" },
  { key: "run", name: "Actions" },
  { key: "publish", name: tr("公開", "Publish") },
] as const;
type Tab = (typeof tabs)[number]["key"];

export function GitHubRepository(props: Props) {
  const { repo, local, revision, busy, disabled, confirm } = props;
  const load = useCallback(() => call("githubOverview", repo), [repo]);
  const query = useGitHubQuery(load, revision);
  const tabFocus = useRef<HTMLButtonElement>(null);
  const [tab, setTab] = useState<Tab>("pull");
  const [destination, setDestination] = useState<Destination | undefined>(() =>
    local.link?.repo === repo
      ? { kind: "pull", number: local.link.number }
      : undefined,
  );
  const overview = query.value;
  const run =
    destination?.kind === "run"
      ? overview?.runs.find(({ id }) => id === destination.number)
      : undefined;

  return (
    <div className="grid min-w-0 gap-3">
      <nav
        className="flex flex-wrap gap-1 border-b border-grove-line pb-2"
        aria-label={tr("GitHub の表示", "GitHub views")}
      >
        {tabs.map(({ key, name }) => (
          <button
            key={key}
            ref={key === tab ? tabFocus : undefined}
            type="button"
            className={tab === key ? "selected" : ""}
            aria-pressed={tab === key}
            disabled={busy}
            onClick={() => {
              if (tab !== key) setDestination(undefined);
              setTab(key);
            }}
          >
            {name}
          </button>
        ))}
      </nav>
      {tab === "publish" && (
        <fieldset className="m-0 min-w-0 border-0 p-0" disabled={disabled}>
          <GitHubPublish
            repo={repo}
            local={local}
            confirm={confirm}
            revision={revision}
          />
        </fieldset>
      )}
      {tab !== "publish" && (
        <GitHubQueryStatus
          pending={query.pending && !destination}
          error={query.error}
        />
      )}
      {destination && (
        <button
          type="button"
          className="w-fit"
          disabled={busy}
          onClick={() => {
            setDestination(undefined);
            tabFocus.current?.focus();
          }}
        >
          {tr("一覧に戻る", "Back to list")}
        </button>
      )}
      {destination?.kind === "pull" && (
        <PullDetails
          key={destination.number}
          number={destination.number}
          {...props}
        />
      )}
      {destination?.kind === "issue" && (
        <IssueDetails
          key={destination.number}
          number={destination.number}
          {...props}
        />
      )}
      {destination?.kind === "run" &&
        (run ? (
          <GitHubWorkflow
            key={run.id}
            repo={repo}
            run={run}
            onDraft={props.onDraft}
            confirm={confirm}
            disabled={disabled || query.pending || !!query.error}
            revision={revision}
          />
        ) : (
          !query.pending && (
            <p>
              {tr(
                "この実行は現在の一覧にありません。",
                "This run is no longer in the current list.",
              )}
            </p>
          )
        ))}
      {!destination && tab !== "publish" && (
        <>
          {(tab === "pull" || tab === "issue") && (
            <GitHubOpenForm
              key={tab}
              repo={repo}
              kind={tab}
              onOpen={setDestination}
            />
          )}
          {overview && (
            <GitHubList tab={tab} overview={overview} onOpen={setDestination} />
          )}
        </>
      )}
    </div>
  );
}

function GitHubList({
  tab,
  overview,
  onOpen,
}: {
  tab: Exclude<Tab, "publish">;
  overview: Awaited<ReturnType<Api["githubOverview"]>>;
  onOpen: (target: Destination) => void;
}) {
  const rows =
    tab === "run"
      ? overview.runs.map((run) => (
          <li key={run.id}>
            <button
              type="button"
              className="w-full flex-wrap justify-between whitespace-normal rounded border border-grove-line"
              onClick={() => onOpen({ kind: "run", number: run.id })}
            >
              <span className="min-w-0 break-words">
                {run.name || `#${run.id}`}
              </span>
              <small className="text-grove-dim">
                {run.conclusion ?? run.status}
              </small>
            </button>
          </li>
        ))
      : (tab === "pull" ? overview.pulls : overview.issues).map((item) => (
          <li key={item.number}>
            <button
              type="button"
              className="w-full flex-wrap justify-between gap-x-2 gap-y-0 rounded border border-grove-line whitespace-normal"
              onClick={() =>
                onOpen({
                  kind: tab,
                  number: item.number,
                })
              }
            >
              <span className="min-w-0 break-words">
                #{item.number} {item.title}
              </span>
              {"draft" in item && item.draft === true && (
                <small className="text-grove-dim">Draft</small>
              )}
            </button>
          </li>
        ));
  return (
    <>
      {overview.incomplete && <GitHubPartial />}
      <ul className="m-0 grid min-w-0 list-none gap-1 p-0">{rows}</ul>
      {rows.length === 0 && (
        <p className="text-grove-dim">
          {tr("一覧に項目がありません。", "There are no items in this list.")}
        </p>
      )}
    </>
  );
}

function GitHubOpenForm({
  repo,
  kind,
  onOpen,
}: {
  repo: string;
  kind: "pull" | "issue";
  onOpen: (target: Destination) => void;
}) {
  const [input, setInput] = useState("");
  const [invalid, setInvalid] = useState(false);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = input.trim();
    const url = URL.parse(text);
    const match =
      url?.origin === "https://github.com" && !url.username && !url.password
        ? /^\/([^/]+\/[^/]+)\/(pull|issues)\/([1-9]\d*)(?:\/|$)/.exec(
            url.pathname,
          )
        : null;
    const numeric = /^#?([1-9]\d*)$/.exec(text);
    const matchingUrl =
      match?.[1]?.toLowerCase() === repo.toLowerCase() &&
      match?.[2] === (kind === "pull" ? "pull" : "issues");
    const number = Number(
      numeric?.[1] ?? (matchingUrl ? match?.[3] : undefined),
    );
    if (!Number.isSafeInteger(number) || number < 1) {
      setInvalid(true);
      return;
    }
    onOpen({ kind, number });
  }
  return (
    <form className="grid gap-1" onSubmit={submit}>
      <label className="grid min-w-0 gap-1">
        {kind === "pull"
          ? tr("PR の番号または URL", "PR number or URL")
          : tr("Issue の番号または URL", "Issue number or URL")}
        <input
          className="w-full min-w-0 rounded border border-grove-line bg-grove-dark p-1"
          value={input}
          onChange={(event) => {
            setInput(event.target.value);
            setInvalid(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.nativeEvent.isComposing)
              event.preventDefault();
          }}
          aria-invalid={invalid}
        />
      </label>
      <button className="w-fit" type="submit">
        {tr("開く", "Open")}
      </button>
      {invalid && (
        <p role="alert">
          {tr(
            "選択したリポジトリの番号または GitHub.com の URL を入力してください。",
            "Enter a number or GitHub.com URL for the selected repository.",
          )}
        </p>
      )}
    </form>
  );
}

function PullDetails({
  repo,
  number,
  sessionId,
  local,
  revision,
  onDraft,
  onCreated,
  disabled,
  confirm,
  run,
}: Props & { number: number }) {
  const load = useCallback(
    () => call("githubPull", repo, number, sessionId),
    [repo, number, sessionId],
  );
  const pull = useGitHubQuery(load, revision);
  const linked = local.link?.repo === repo && local.link.number === number;
  const value = pull.value;
  let mergeBlock: string | undefined;
  if (!local.repositories.includes(repo.toLowerCase()))
    mergeBlock = tr(
      "作業先の remote にこのリポジトリがありません。GitHub でマージしてください。",
      "This repository is no longer a local remote. Merge on GitHub.",
    );
  else if (value && value.headRepo?.toLowerCase() !== repo.toLowerCase())
    mergeBlock = tr(
      "送信元リポジトリが異なるか確認できません。GitHub でマージしてください。",
      "The head repository is different or unavailable. Merge on GitHub.",
    );
  else if (
    value &&
    (local.branch !== value.headRef || local.head !== value.headSha)
  )
    mergeBlock = tr(
      `作業先のブランチまたは HEAD が PR と異なります。${value.headRef} の同じ版を開いて再読み込みするか、GitHub でマージしてください。`,
      `The local branch or HEAD differs from this PR. Check out the same revision of ${value.headRef} and refresh, or merge on GitHub.`,
    );
  const updateLink = (link: GitHubLink | null) =>
    void run(async () => {
      await call("githubLink", sessionId, link);
      return link
        ? tr("セッションに PR を紐付けました。", "PR linked to this session.")
        : tr("PR の紐付けを解除しました。", "PR unlinked from this session.");
    });

  return (
    <>
      <GitHubQueryStatus pending={pull.pending} error={pull.error} />
      {linked && pull.error && (
        <button
          type="button"
          className="w-fit whitespace-normal"
          disabled={disabled}
          onClick={() => updateLink(null)}
        >
          {repo} #{number} · {tr("PR の紐付けを解除", "Unlink PR")}
        </button>
      )}
      {value && (
        <GitHubPullDetails
          repo={repo}
          pull={value}
          mergeBlock={mergeBlock}
          sessionId={sessionId}
          revision={revision}
          disabled={disabled || pull.pending || !!pull.error}
          stale={pull.pending || !!pull.error}
          uncertain={local.uncertain}
          confirm={confirm}
          onDraft={onDraft}
          linked={linked && !pull.error}
          link={value.summary}
          onLink={updateLink}
          onCreate={() =>
            void run(async () => {
              const created = await call(
                "githubCreate",
                sessionId,
                repo,
                "pull",
                number,
                value.headSha,
              );
              onCreated(created.id);
            })
          }
        />
      )}
    </>
  );
}

function IssueDetails({
  repo,
  number,
  sessionId,
  revision,
  onCreated,
  disabled,
  run,
}: Props & { number: number }) {
  const load = useCallback(
    () => call("githubIssue", repo, number),
    [repo, number],
  );
  const issue = useGitHubQuery(load, revision);
  const value = issue.value;
  return (
    <>
      <GitHubQueryStatus pending={issue.pending} error={issue.error} />
      {value && (
        <article className="grid min-w-0 gap-2">
          <h3
            className="m-0 break-words font-semibold"
            tabIndex={-1}
            ref={focusGitHubHeading}
          >
            #{value.number} {value.title}
          </h3>
          <p className="break-words text-grove-dim">
            {value.state} · {value.author}
          </p>
          <p className="break-all text-grove-dim">{value.url}</p>
          <p className="whitespace-pre-wrap break-words">{value.body}</p>
          <button
            type="button"
            className="primary w-fit whitespace-normal"
            disabled={disabled || issue.pending || !!issue.error}
            onClick={() =>
              void run(async () => {
                const created = await call(
                  "githubCreate",
                  sessionId,
                  repo,
                  "issue",
                  number,
                );
                onCreated(created.id);
              })
            }
          >
            {tr("Issue から新規セッション", "New session from issue")}
          </button>
        </article>
      )}
    </>
  );
}
