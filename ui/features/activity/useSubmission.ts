import { tr } from "../../shared/ja.ts";
import { submissionResult } from "./submissionResult.ts";
import { useState, useSyncExternalStore } from "react";
import {
  readPreference,
  writePreference,
} from "../../shared/preferenceStorage.ts";

// Retain only pending requests, unsaved drafts and failures that occurred
// off screen. The next subscriber takes ownership of any unseen failure.
const retained = new Map<string, SessionSubmission>();
type Snapshot = { draft: string; sending: boolean; failure: string };
class SessionSubmission {
  private readonly key: string;
  private readonly listeners = new Set<() => void>();
  private snapshot: Snapshot;
  private editVersion = 0;
  private stored = true;

  constructor(sessionId: string) {
    this.key = "draft" + sessionId;
    const draft = readPreference(this.key);
    this.snapshot = {
      draft: typeof draft === "string" ? draft : "",
      sending: false,
      failure: "",
    };
  }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (!this.snapshot.sending && this.stored) retained.delete(this.key);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish(change: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...change };
    if (
      this.snapshot.sending ||
      !this.stored ||
      (this.snapshot.failure && !this.listeners.size)
    )
      retained.set(this.key, this);
    else retained.delete(this.key);
    for (const listener of this.listeners) listener();
  }

  edit = (draft: string) => {
    this.editVersion++;
    this.stored = writePreference(this.key, draft);
    this.publish({ draft, failure: "" });
  };

  send = async (
    kind: "prompt" | "review",
    request: () => Promise<unknown>,
    sameView: () => boolean,
  ) => {
    if (this.snapshot.sending) return false;
    const submittedVersion = this.editVersion;
    this.publish({ sending: true, failure: "" });
    let failure: string | undefined;
    try {
      await request();
    } catch (error) {
      failure =
        String(error) ||
        tr("依頼を送信できませんでした。", "Couldn't send your request.");
    }
    const result = submissionResult(
      kind,
      failure === undefined,
      this.editVersion === submittedVersion,
      sameView(),
    );
    if (result.clearDraft) this.edit("");
    this.publish({ sending: false, failure: failure ?? "" });
    return result.followLatest;
  };
}

// Activity is keyed by session. Resolve a retained request again on remount.
export function useSubmission(sessionId: string) {
  const [submission] = useState(
    () => retained.get("draft" + sessionId) ?? new SessionSubmission(sessionId),
  );
  const snapshot = useSyncExternalStore(
    submission.subscribe,
    submission.getSnapshot,
  );
  return { ...snapshot, setDraft: submission.edit, send: submission.send };
}

export function seedIssueDraft(sessionId: string, text: string) {
  const draft =
    retained.get("draft" + sessionId) ?? new SessionSubmission(sessionId);
  if (!draft.getSnapshot().draft) draft.edit(text);
}
