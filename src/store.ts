import type { JobEvidence } from "./modules/build/jobResult.ts";
import type { ScreenshotOutcome } from "./modules/build/comparisonScreenshot.ts";
import { saveComparisonScreenshot } from "./persistence/comparisonScreenshots.ts";
import { DatabaseSync } from "node:sqlite";
import { atomic, migrateAndRecover } from "./persistence/migrations.ts";
import { advance, type SessionEvent } from "./modules/sessions/lifecycle.ts";
import { sessionSchema, type Session } from "./modules/sessions/session.ts";
import { ActivityRepository } from "./modules/activity/repository.ts";
import { ReviewRepository } from "./modules/review/repository.ts";
import type { Comment, Note } from "./modules/review/comment.ts";
export type { Session, Comment, Note };
export type TestCheckpointRef = { id: string; before: string };
export type TurnError =
  | string
  | {
      kind:
        | "taskRerunTreeChanged"
        | "taskRerunDefinitionChanged"
        | "taskModuleChanged"
        | "taskModuleTreeChanged"
        | "karmaTaskExited"
        | "karmaReportRejected"
        | "karmaTaskInterrupted";
      text: string;
    };
export type BufferedOutput = { kind: "delta" | "output"; text: string };
export type { Entry, Point } from "./modules/activity/records.ts";

// One connection owns every session, review and activity transaction.
export class Store {
  readonly db: DatabaseSync;
  private readonly activity: ActivityRepository;
  private readonly reviews: ReviewRepository;
  constructor(path: string) {
    this.db = new DatabaseSync(path);

    try {
      migrateAndRecover(this.db);
      this.activity = new ActivityRepository(this.db);
      this.reviews = new ReviewRepository(this.db);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  atomic(operation: () => void) {
    atomic(this.db, operation);
  }
  transition(id: string, event: SessionEvent) {
    const phase = this.get(id).state;
    const nextPhase = advance(phase, event);
    if (phase !== nextPhase) this.state(id, nextPhase);
    return nextPhase;
  }
  setThread(id: string, thread: string) {
    this.db.prepare("UPDATE sessions SET thread=? WHERE id=?").run(thread, id);
  }
  rename(id: string, name: string) {
    this.db.prepare("UPDATE sessions SET name=? WHERE id=?").run(name, id);
  }
  archive(id: string, archived: boolean) {
    this.db
      .prepare("UPDATE sessions SET archived=? WHERE id=?")
      .run(+archived, id);
  }
  add(session: Session) {
    this.db
      .prepare(
        "INSERT INTO sessions(id,name,repo,cwd,base,state,archived,thread,provider) VALUES(?,?,?,?,?,?,?,?,?)",
      )
      .run(
        session.id,
        session.name,
        session.repo,
        session.cwd,
        session.base,
        session.state,
        session.archived,
        session.thread ?? null,
        session.provider ?? "codex",
      );
  }
  list() {
    return this.db
      .prepare("SELECT * FROM sessions ORDER BY rowid DESC")
      .all()
      .map((row) => sessionSchema.parse(row));
  }
  get(id: string) {
    const session = this.db
      .prepare("SELECT * FROM sessions WHERE id=?")
      .get(id);
    if (!session) throw Error("セッションが見つかりません。");
    return sessionSchema.parse(session);
  }
  state(id: string, state: Session["state"]) {
    this.db.prepare("UPDATE sessions SET state=? WHERE id=?").run(state, id);
  }
  recordPromptAcceptance(sessionId: string, submissionId: string) {
    this.db
      .prepare("INSERT INTO prompt_submissions(sid,submission_id) VALUES(?,?)")
      .run(sessionId, submissionId);
  }

  promptAccepted(sessionId: string, submissionId: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM prompt_submissions WHERE sid=? AND submission_id=?",
      )
      .get(sessionId, submissionId);
  }

  log(sessionId: string, kind: string, text: string) {
    return this.activity.log(sessionId, kind, text);
  }
  events(sessionId: string, until?: number) {
    return this.activity.events(sessionId, until);
  }
  jobResult(sessionId: string, sequence: number) {
    return this.activity.jobResult(sessionId, sequence);
  }
  history(after?: number) {
    return this.activity.history(after);
  }
  point(
    sessionId: string,
    rev: string,
    label: string,
    time?: number,
    testRun?: TestCheckpointRef,
  ) {
    if (!testRun) return this.activity.point(sessionId, rev, label, time);
    this.atomic(() => {
      this.activity.point(sessionId, rev, label, time);
      this.db
        .prepare(
          "INSERT INTO job_checkpoints(sid,run_id,before_revision,after_revision) VALUES(?,?,?,?)",
        )
        .run(sessionId, testRun.id, testRun.before, rev);
    });
  }
  testAfterRevision(sessionId: string, runId: string, before: string) {
    const revision = this.db
      .prepare(
        "SELECT after_revision FROM job_checkpoints WHERE sid=? AND run_id=? AND before_revision=?",
      )
      .get(sessionId, runId, before)?.after_revision;
    return typeof revision === "string" ? revision : undefined;
  }
  latestRevision(sessionId: string) {
    return this.activity.latestRevision(sessionId);
  }
  points(sessionId: string) {
    return this.activity.points(sessionId);
  }
  note(sessionId: string, note: Comment) {
    return this.reviews.note(sessionId, note);
  }
  initialDraft(id: string) {
    const row = this.db
      .prepare("SELECT body FROM initial_drafts WHERE sid=?")
      .get(id);
    if (!row) return;
    if (typeof row.body !== "string")
      throw Error("初期下書きを読み取れません。");
    return { initialDraft: { id, body: row.body } };
  }
  clearInitialDraft(id: string) {
    this.db.prepare("DELETE FROM initial_drafts WHERE sid=?").run(id);
  }
  notes(sessionId: string) {
    return this.reviews.notes(sessionId);
  }
  discard(sessionId: string, noteId: string) {
    this.reviews.discard(sessionId, noteId);
  }
  beginReview(
    id: string,
    notes: Note[],
    confirmations: string[],
    rev: string,
    prompt: string,
  ) {
    this.atomic(() => {
      this.reviews.claimForDelivery(id, notes, confirmations, rev);
      this.point(id, rev, "Before");
      this.log(id, "user", prompt);
    });
  }
  finish(
    id: string,
    state: "completed" | "failed" | "interrupted",
    reviewIds: string[],
    error?: TurnError,
    bufferedOutput?: BufferedOutput,
    jobEvidence?: JobEvidence,
    screenshot?: ScreenshotOutcome,
  ) {
    this.atomic(() => {
      const phase = this.get(id).state;
      if (phase !== "running" && phase !== "waiting")
        throw Error("セッションは実行中ではありません。");
      this.reviews.settleDelivery(id, reviewIds, state === "completed");
      if (bufferedOutput)
        this.log(id, bufferedOutput.kind, bufferedOutput.text);
      if (typeof error === "string" && error) this.log(id, "error", error);
      if (typeof error === "object") this.log(id, error.kind, error.text);
      if (jobEvidence)
        this.log(id, "jobResult", JSON.stringify({ ...jobEvidence, state }));
      if (screenshot)
        saveComparisonScreenshot(this.db, id, state, screenshot, jobEvidence);
      const terminalEvent = {
        completed: "complete",
        failed: "fail",
        interrupted: "cancel",
      } as const;
      if (this.transition(id, terminalEvent[state]) !== state)
        throw Error("セッションは実行中ではありません。");
    });
  }
}
