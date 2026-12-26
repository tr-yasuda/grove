import { ForkHistory } from "../sessions/ForkHistory.tsx";
import { UsagePanel } from "./UsagePanel.tsx";
import { useDraftFocus } from "./useDraftFocus.ts";
import { Reanchor } from "../review/Reanchor.tsx";
import { OutcomeRecovery } from "./OutcomeRecovery.tsx";
import { AnswerRequest } from "./AnswerRequest.tsx";
import { ActivityLog } from "./ActivityLog.tsx";
import { chord, isCompositionKey, shortcuts } from "../settings/keyboard.ts";
import {
  lazy,
  Suspense,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Note, Session } from "../../../src/store.ts";
import { call } from "../../shared/bridge.ts";
import { useSubmission } from "./useSubmission.ts";
import { ArrowUp, ChevronDown, Square } from "../../shared/icons.ts";
import { english, ja, tr } from "../../shared/ja.ts";

const GitHubPanel = lazy(async () => ({
  default: (await import("../github/GitHubPanel.tsx")).GitHubPanel,
}));
const GitLabPanel = lazy(async () => ({
  default: (await import("../gitlab/GitLabPanel.tsx")).GitLabPanel,
}));
const FOLLOW_OUTPUT_THRESHOLD_PX = 50;
// Keep aligned with the event store's page size for older-history navigation.
const ACTIVITY_PAGE_SIZE = 150;
const PROMPT_ROWS = 3;
const SHORT_REVISION_LENGTH = 8;

export type Detail = Awaited<ReturnType<typeof call<"detail">>>;
export function Activity({
  session,
  onCreated,
  promptShortcut = shortcuts["Focus prompt"],
  detail,
  until,
  page,
  open,
  rev,
}: {
  session: Session;
  onCreated?: (id: string) => void;
  promptShortcut?: string;
  detail: Detail;
  until?: number;
  page: (untilSequence?: number) => void;
  open: (reviewNote: Note) => void;
  rev: string;
}) {
  const { events, asks, notes } = detail,
    sessionId = session.id;
  const viewingHistory = until !== undefined;
  const agent = session.provider === "claude" ? "Claude Code" : "Codex";
  const { draft, setDraft, addToDraft, sending, send, failure } = useSubmission(
    sessionId,
    detail.initialDraft?.id === sessionId
      ? detail.initialDraft.body
      : undefined,
  );
  const activityViewport = useRef<HTMLDivElement>(null),
    followLatest = useRef(true);
  const savedScroll = useRef(0);
  const [rerunFocusRequest, setRerunFocusRequest] = useState<symbol>();
  const previousBottom = useRef(0);
  const [providerPanel, setProviderPanel] = useState<"github" | "gitlab">();
  const returnFocus = useRef<"prompt" | "github" | "gitlab" | undefined>(
    undefined,
  );
  const githubButton = useRef<HTMLButtonElement>(null);
  const gitlabButton = useRef<HTMLButtonElement>(null);
  const prompt = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (providerPanel || !returnFocus.current) return;
    if (followLatest.current) previousBottom.current = 0;
    if (
      returnFocus.current !== "prompt" &&
      activityViewport.current &&
      !followLatest.current
    )
      activityViewport.current.scrollTop = savedScroll.current;
    const controls = { github: githubButton, gitlab: gitlabButton, prompt };
    controls[returnFocus.current].current?.focus();
    returnFocus.current = undefined;
  }, [providerPanel]);
  useLayoutEffect(() => {
    if (rerunFocusRequest) activityViewport.current?.focus();
  }, [rerunFocusRequest]);
  const [filter, setFilter] = useState("Activity");
  const { draftLinks, followMove } = useDraftFocus(
    sessionId,
    rev,
    until,
    filter,
  );
  // Keep session drafts mounted when paging. Only the tab and scroll
  // position belong to a particular history page.
  const [previousCursor, setPreviousCursor] = useState(until);
  if (previousCursor !== until) {
    setPreviousCursor(until);
    setFilter("Activity");
  }
  useLayoutEffect(() => {
    followLatest.current = true;
    previousBottom.current = 0;
  }, [until]);
  // A reply belongs to the view that submitted it. Moving away and back
  // must also invalidate it, even if the cursor has the same value again.
  const pendingNavigation = useRef<symbol | undefined>(undefined);
  useLayoutEffect(
    () => () => {
      pendingNavigation.current = undefined;
    },
    [sessionId, until, filter, providerPanel],
  );

  async function sendFromHere(
    kind: "prompt" | "review",
    request: () => Promise<unknown>,
  ) {
    const submission = Symbol();
    pendingNavigation.current = submission;
    const sameView = () => pendingNavigation.current === submission;
    const shouldFollow = await send(kind, request, sameView);
    if (!sameView()) return;
    pendingNavigation.current = undefined;
    if (!shouldFollow) return;
    followLatest.current = true;
    previousBottom.current = 0;
    setFilter("Activity");
    page();
  }
  const isRunning = ["running", "waiting"].includes(session.state),
    currentRequest = asks[0],
    pendingNotes = notes.filter((reviewNote) => !reviewNote.sent),
    unconfirmedNotes = pendingNotes.filter(
      (reviewNote) => reviewNote.delivery === "uncertain",
    ),
    hasStaleNotes = pendingNotes.some(
      (reviewNote) => reviewNote.target !== rev,
    ),
    reviewBlocked =
      !!detail.pendingOutcome ||
      isRunning ||
      sending ||
      !!session.archived ||
      pendingNotes.some((reviewNote) => reviewNote.delivery === "sending");
  const rerunBlocked =
    isRunning || sending || !!session.archived || !!detail.pendingOutcome;
  const taskRerun = useMemo(
    () => ({
      session: sessionId,
      blocked: rerunBlocked,
      onStarted: () => {
        setRerunFocusRequest(Symbol());
        followLatest.current = true;
        previousBottom.current = 0;
        page();
      },
    }),
    [sessionId, rerunBlocked, page],
  );
  async function sendReview() {
    if (reviewBlocked || hasStaleNotes || !pendingNotes.length) return;
    const noteIds = pendingNotes.map((reviewNote) => reviewNote.id);
    if (
      unconfirmedNotes.length &&
      !window.confirm(
        tr(
          "前回の修正依頼がすでに届いている場合、同じ作業が再び実行されます。履歴と差分を確認しましたか？ 再送するには「OK」を押してください。",
          `The last review may have reached ${agent}. Sending again could repeat the same work. Check the history and diff first. Send again?`,
        ),
      )
    )
      return;
    await sendFromHere("review", () =>
      unconfirmedNotes.length
        ? call(
            "run",
            sessionId,
            "",
            noteIds,
            undefined,
            unconfirmedNotes.map((note) => note.retryToken),
          )
        : call("run", sessionId, "", noteIds),
    );
  }
  useLayoutEffect(() => {
    const viewport = activityViewport.current;
    if (!viewport || !followLatest.current) return;
    // A detail update can arrive before the browser dispatches scroll.
    const bottom = viewport.scrollHeight - viewport.clientHeight;
    if (
      previousBottom.current - viewport.scrollTop >=
      FOLLOW_OUTPUT_THRESHOLD_PX
    )
      trackPosition(viewport, Math.min(previousBottom.current, bottom));
    if (followLatest.current) {
      viewport.scrollTo(0, viewport.scrollHeight);
      previousBottom.current = bottom;
      viewport.style.overflowAnchor = "none";
    }
  }, [events, until, filter, providerPanel]);
  async function submit() {
    if (
      !draft.trim() ||
      isRunning ||
      sending ||
      session.archived ||
      detail.pendingOutcome
    )
      return;
    await sendFromHere("prompt", () => call("run", sessionId, draft));
  }
  function trackPosition(
    viewport: HTMLDivElement,
    bottom = viewport.scrollHeight - viewport.clientHeight,
  ) {
    savedScroll.current = viewport.scrollTop;
    previousBottom.current = bottom;
    followLatest.current =
      bottom - viewport.scrollTop < FOLLOW_OUTPUT_THRESHOLD_PX;
    // Dropping the first of 150 events otherwise looks like scrolling up.
    viewport.style.overflowAnchor = followLatest.current ? "none" : "";
    if (!followLatest.current) pendingNavigation.current = undefined;
  }
  function openProviderPanel(provider: "github" | "gitlab") {
    const viewport = activityViewport.current;
    if (viewport) {
      // The last scroll event may still be queued when the log unmounts.
      trackPosition(viewport);
    }
    setProviderPanel(provider);
  }
  function appendDraft(text: string, preserveReviewRecords = false) {
    if (!addToDraft(text, preserveReviewRecords)) return false;
    returnFocus.current = "prompt";
    setProviderPanel(undefined);
    setFilter("Activity");
    page();
    return true;
  }

  if (providerPanel === "gitlab")
    return (
      <Suspense fallback={<div>GitLab…</div>}>
        <GitLabPanel
          session={sessionId}
          archived={!!session.archived}
          onClose={() => {
            returnFocus.current = "gitlab";
            setProviderPanel(undefined);
          }}
          onDraft={(text) => appendDraft(text, true)}
        />
      </Suspense>
    );
  if (providerPanel === "github" && onCreated)
    return (
      <Suspense fallback={<div>GitHub…</div>}>
        <GitHubPanel
          session={session}
          onCreated={(created) => {
            setProviderPanel(undefined);
            onCreated(created);
          }}
          onClose={() => {
            returnFocus.current = "github";
            setProviderPanel(undefined);
          }}
          onDraft={appendDraft}
        />
      </Suspense>
    );
  return (
    <section className="panel activity">
      <div className="tabs">
        {["Activity", "Tools", "Review"].map((tabName) => (
          <button
            type="button"
            key={tabName}
            aria-pressed={filter === tabName}
            className={filter === tabName ? "active" : ""}
            onClick={() => {
              followLatest.current = true;
              previousBottom.current = 0;
              setFilter(tabName);
            }}
          >
            {ja(tabName)}
            {tabName === "Review" && notes.length > 0 ? ` ${notes.length}` : ""}
          </button>
        ))}
        {onCreated && (
          <button
            type="button"
            ref={githubButton}
            onClick={() => openProviderPanel("github")}
          >
            GitHub
          </button>
        )}
        {onCreated && (
          <button
            type="button"
            ref={gitlabButton}
            onClick={() => openProviderPanel("gitlab")}
          >
            GitLab
          </button>
        )}
        <span
          className={`state ${session.state}`}
          data-testid="state"
          aria-live="polite"
        >
          {ja(session.state)}
        </span>
      </div>
      <div
        className="stream flex-1 px-[16px] pb-[10px]"
        role="log"
        tabIndex={-1}
        aria-live="off"
        aria-label={ja(filter)}
        ref={activityViewport}
        onScroll={(event) => trackPosition(event.currentTarget)}
      >
        {filter !== "Review" && (
          <>
            {filter === "Activity" && detail.origin && (
              <ForkHistory
                agent={agent}
                key={sessionId}
                id={sessionId}
                origin={detail.origin}
              />
            )}
            {events.length === ACTIVITY_PAGE_SIZE && events[0].seq > 1 && (
              <button type="button" onClick={() => page(events[0].seq - 1)}>
                {tr("以前の履歴", "Earlier activity")}
              </button>
            )}
            {viewingHistory && !events.length ? (
              <div className="hint">
                {tr("これより前の履歴はありません。", "No earlier activity.")}
              </div>
            ) : (
              <ActivityLog
                agent={agent}
                events={events}
                filter={filter}
                observed={rev}
                taskRerun={taskRerun}
              />
            )}
            {viewingHistory && (
              <button type="button" onClick={() => page()}>
                <ChevronDown /> {tr("最新の履歴", "Latest activity")}
              </button>
            )}
          </>
        )}
        {filter === "Review" && !notes.length && (
          <div className="hint">
            {tr(
              "差分の行を選択して Alt+C でコメントを追加できます。",
              "Select lines in the diff and press Alt+C to add a comment.",
            )}
          </div>
        )}
        {notes
          .filter(
            (reviewNote) =>
              filter === "Review" || (!viewingHistory && !reviewNote.sent),
          )
          .map((reviewNote) => (
            <article key={reviewNote.id} data-testid="note">
              <button
                type="button"
                className="link"
                ref={(link) => {
                  if (link) draftLinks.current.set(reviewNote.id, link);
                  else draftLinks.current.delete(reviewNote.id);
                }}
                onClick={() => open(reviewNote)}
              >
                {reviewNote.path} ·{" "}
                {reviewNote.side === "old"
                  ? tr("変更前", "Before")
                  : tr("変更後", "After")}{" "}
                {english ? "L" : ""}
                {reviewNote.start}
                {reviewNote.end === reviewNote.start
                  ? ""
                  : `–${reviewNote.end}`}
                {tr(" 行目", "")}
              </button>
              <pre>{reviewNote.text}</pre>
              <small>
                {reviewNote.sent
                  ? tr("送信済み · ", "Sent · ")
                  : reviewNote.delivery === "uncertain"
                    ? tr("送信結果不明 · ", "Delivery unknown · ")
                    : reviewNote.delivery === "sending"
                      ? tr("送信中 · ", "Sending · ")
                      : tr("下書き · ", "Draft · ")}
                {rev && reviewNote.target !== rev
                  ? tr("旧版 · ", "Outdated · ")
                  : ""}
                {reviewNote.target.slice(0, SHORT_REVISION_LENGTH)}
              </small>
              {rev &&
                reviewNote.target !== rev &&
                reviewNote.delivery === "draft" &&
                !reviewNote.sent && (
                  <Reanchor
                    key={rev}
                    followMove={followMove}
                    note={reviewNote}
                    target={rev}
                    disabled={reviewBlocked}
                  />
                )}
              {!reviewNote.sent && (
                <button
                  type="button"
                  disabled={
                    isRunning ||
                    sending ||
                    !!detail.pendingOutcome ||
                    reviewNote.delivery === "sending"
                  }
                  onClick={() => call("discard", sessionId, reviewNote.id)}
                >
                  {tr("破棄", "Discard")}
                </button>
              )}
            </article>
          ))}
      </div>
      {detail.pendingOutcome && (
        <OutcomeRecovery key={sessionId} sessionId={sessionId} />
      )}
      {pendingNotes.length > 0 && (
        <>
          {(hasStaleNotes || unconfirmedNotes.length > 0) && (
            <output style={{ paddingInline: 14, color: "#e6b86f" }}>
              {hasStaleNotes
                ? tr(
                    "差分が変わりました。旧版の指摘を最新の行に付け直してください。",
                    "The diff changed. Reattach outdated comments before sending.",
                  )
                : tr(
                    "送信結果不明。再送すると同じ作業が繰り返される可能性があります。",
                    "Delivery unknown. Resending may repeat the work.",
                  )}
            </output>
          )}
          <button
            type="button"
            className="submit"
            data-testid="submit-review"
            disabled={reviewBlocked || hasStaleNotes}
            onClick={sendReview}
          >
            {unconfirmedNotes.length
              ? tr("再送を確認", "Confirm resend")
              : tr("修正を依頼", "Send review")}{" "}
            · {pendingNotes.length}
          </button>
        </>
      )}
      {currentRequest && (
        <AnswerRequest
          key={currentRequest.id}
          sessionId={sessionId}
          request={currentRequest}
        />
      )}
      {failure && <div role="alert">{failure}</div>}
      <div className="composer">
        <textarea
          ref={prompt}
          data-testid="prompt"
          id="prompt"
          rows={PROMPT_ROWS}
          aria-label={tr(`${agent} への依頼`, `Request for ${agent}`)}
          placeholder={tr(
            `${agent} に依頼する内容を入力…`,
            `Ask ${agent} to make a change…`,
          )}
          value={draft}
          onChange={(inputEvent) => setDraft(inputEvent.target.value)}
          onKeyDown={(keyEvent) => {
            if (
              !isCompositionKey(keyEvent.nativeEvent) &&
              chord(keyEvent.nativeEvent) === promptShortcut
            ) {
              keyEvent.preventDefault();
              keyEvent.stopPropagation();
              if (!keyEvent.repeat) void submit();
            }
          }}
        />
        <div className="bar">
          <span className="dot" />
          {agent}{" "}
          <small>
            {session.thread
              ? tr("会話を再開", "Resume thread")
              : tr("新しい会話", "New thread")}
          </small>
          {session.provider !== "claude" && (
            <UsagePanel
              key={sessionId}
              session={sessionId}
              usage={detail.usage}
            />
          )}
          {isRunning ? (
            <button
              type="button"
              className="stop"
              onClick={() => call("interrupt", sessionId)}
            >
              <Square />
              {tr("中断", "Stop")}
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={
                !draft.trim() ||
                sending ||
                !!session.archived ||
                !!detail.pendingOutcome
              }
              data-testid="send"
              title={`${tr("送信", "Send")} · ${promptShortcut}`}
              aria-label={tr("送信", "Send")}
              onClick={submit}
            >
              <ArrowUp />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
