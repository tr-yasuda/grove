import { tr } from "../../shared/ja.ts";
import { recoveredPromptStatus, submissionResult } from "./submissionResult.ts";
import { call } from "../../shared/bridge.ts";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import {
  readPreference,
  writePreference,
} from "../../shared/preferenceStorage.ts";
import {
  confirmPromptCopy,
  legacyPromptHash,
  readPromptCopy,
  recoverPrompt,
  savePrompt,
  savePromptCopy,
  type SavedPrompt,
} from "./promptRecovery.ts";

// Retain only pending requests, unsaved drafts and failures that occurred
// off screen. The next subscriber takes ownership of any unseen failure.
const seededHere = new Set<string>();
const retained = new Map<string, SessionSubmission>();
type DraftSaveState =
  | "restoring"
  | "readFailed"
  | "receiptReadFailed"
  | "deliveryUnknown"
  | "conflict"
  | "appending"
  | "saving"
  | "saved"
  | "failed";
type ConflictingDraft = { source: "legacy" | "copy"; text: string };
type Snapshot = {
  draft: string;
  sending: boolean;
  failure: string;
  draftSaveState: DraftSaveState;
  recoveryFailure: boolean;
  conflictingDrafts: ConflictingDraft[];
};
function draftUnavailable(state: DraftSaveState) {
  return (
    state === "restoring" ||
    state === "readFailed" ||
    state === "receiptReadFailed" ||
    state === "deliveryUnknown" ||
    state === "conflict" ||
    state === "appending"
  );
}

async function readPromptAcceptance(sessionId: string, submissionId: string) {
  const accepted = await call("promptAccepted", sessionId, submissionId);
  if (typeof accepted !== "boolean")
    throw Error(
      tr(
        "受付の照会結果を確認できません。",
        "Invalid prompt acceptance response.",
      ),
    );
  return accepted;
}

class SessionSubmission {
  private readonly key: string;
  private readonly listeners = new Set<() => void>();
  private snapshot: Snapshot;
  private editVersion = 0;
  private stored = true;
  private readonly durable = typeof indexedDB !== "undefined";
  private restored?: Promise<void>;
  private recoveredDraft?: string;
  private revision = 0;
  private legacyHash: string | null = null;

  private readonly sessionId: string;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
    this.key = "draft" + sessionId;
    const draft = readPreference(this.key);
    this.snapshot = {
      draft: typeof draft === "string" ? draft : "",
      sending: false,
      failure: "",
      draftSaveState: this.durable ? "restoring" : "saved",
      recoveryFailure: false,
      conflictingDrafts: [],
    };
  }

  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (!this.needsRetention()) retained.delete(this.key);
    return () => {
      this.listeners.delete(listener);
    };
  };

  hasUnsavedDraft() {
    return (
      !this.stored ||
      this.snapshot.draftSaveState === "saving" ||
      this.snapshot.draftSaveState === "appending" ||
      (this.snapshot.draftSaveState === "failed" && this.editVersion > 0)
    );
  }

  private needsRetention() {
    return (
      this.snapshot.sending ||
      !this.stored ||
      this.snapshot.draftSaveState === "restoring" ||
      this.snapshot.draftSaveState === "saving" ||
      this.snapshot.draftSaveState === "appending" ||
      (this.snapshot.recoveryFailure && this.editVersion > 0) ||
      (this.snapshot.failure && !this.listeners.size)
    );
  }

  private publish(change: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...change };
    if (this.needsRetention()) retained.set(this.key, this);
    else retained.delete(this.key);
    for (const listener of this.listeners) listener();
  }

  restoreDraft() {
    if (!this.durable) return;
    if (this.restored) return this.restored;
    retained.set(this.key, this);
    this.restored = recoverPrompt(this.key)
      .then(async (saved) => {
        const copy = readPromptCopy(this.key);
        const latest =
          copy && (!saved || copy.revision > saved.revision) ? copy : saved;
        const previous = readPreference(this.key);
        const legacy = typeof previous === "string" ? previous : null;
        this.legacyHash = await legacyPromptHash(legacy);
        this.revision = latest?.revision ?? 0;
        const conflicts: ConflictingDraft[] = [];
        if (
          copy &&
          saved &&
          copy.revision === saved.revision &&
          copy.text !== saved.text
        )
          conflicts.push({ source: "copy", text: copy.text });
        if (
          latest &&
          legacy !== null &&
          this.legacyHash !== latest.legacyHash &&
          legacy !== latest.text &&
          !conflicts.some(({ text }) => text === legacy)
        )
          conflicts.push({ source: "legacy", text: legacy });
        let accepted = false;
        if (latest?.submissionId) {
          try {
            accepted = await readPromptAcceptance(
              this.sessionId,
              latest.submissionId,
            );
          } catch (error) {
            this.publish({
              draft: latest.text,
              draftSaveState: "receiptReadFailed",
              recoveryFailure: true,
              failure: String(error),
            });
            return;
          }
        }
        const recovery = recoveredPromptStatus(
          !!latest?.submissionId,
          accepted,
        );
        if (latest && recovery === "deliveryUnknown") {
          this.publish({
            draft: latest.text,
            draftSaveState: "deliveryUnknown",
            recoveryFailure: false,
            conflictingDrafts: conflicts,
          });
          return;
        }
        if (latest && conflicts.length) {
          this.publish({
            draft: recovery === "cleared" ? "" : latest.text,
            draftSaveState: "conflict",
            recoveryFailure: false,
            conflictingDrafts: conflicts,
          });
          return;
        }
        if (
          recovery === "draft" &&
          latest &&
          latest === saved &&
          latest.legacyHash === this.legacyHash
        ) {
          confirmPromptCopy(this.key, latest);
          this.recoveredDraft = latest.text;
          this.publish({
            draft: latest.text,
            draftSaveState: "saved",
            recoveryFailure: false,
          });
          return;
        }
        const draft = accepted ? "" : (latest?.text ?? legacy);
        if (draft === null) {
          this.publish({ draftSaveState: "saved", recoveryFailure: false });
          return;
        }
        return this.saveRecovery(draft).then(() => {});
      })
      .catch(() => {
        this.publish({
          draft: readPromptCopy(this.key)?.text ?? this.snapshot.draft,
          draftSaveState: "readFailed",
          recoveryFailure: true,
        });
      });
    return this.restored;
  }

  retryRestore = () => {
    this.restored = undefined;
    this.publish({
      draftSaveState: "restoring",
      recoveryFailure: false,
      failure: "",
    });
  };

  chooseDraft = (text: string) => {
    if (
      this.snapshot.draftSaveState !== "conflict" &&
      this.snapshot.draftSaveState !== "deliveryUnknown"
    )
      return;
    this.editVersion++;
    this.publish({ conflictingDrafts: [] });
    void this.saveRecovery(text);
  };

  private draftRecord(draft: string, submissionId?: string): SavedPrompt {
    return {
      text: draft,
      revision: ++this.revision,
      legacyHash: this.legacyHash,
      ...(submissionId && { submissionId }),
    };
  }

  private saveRecovery(draft: string, publishAfterSave = false) {
    const version = this.editVersion;
    const record = this.draftRecord(draft);
    this.publish({
      ...(publishAfterSave ? {} : { draft }),
      failure: "",
      draftSaveState: publishAfterSave ? "appending" : "saving",
    });
    if (!publishAfterSave) savePromptCopy(this.key, record);
    return savePrompt(this.key, record).then(
      () => {
        if (version !== this.editVersion) return false;
        if (publishAfterSave) savePromptCopy(this.key, record, true);
        else confirmPromptCopy(this.key, record);
        this.recoveredDraft = draft;
        this.publish({
          draft,
          draftSaveState: "saved",
          recoveryFailure: false,
        });
        return true;
      },
      () => {
        if (version === this.editVersion)
          this.publish({
            draftSaveState: "failed",
            recoveryFailure: true,
          });
        return false;
      },
    );
  }

  restoreInitialDraft(text: string) {
    if (
      draftUnavailable(this.snapshot.draftSaveState) ||
      (this.snapshot.recoveryFailure && !this.editVersion)
    )
      return false;
    const saved = this.durable ? this.recoveredDraft : readPreference(this.key);
    if (!this.editVersion && typeof saved !== "string") {
      seededHere.add(this.key);
      this.edit(text);
    } else if (!this.stored) {
      this.edit(this.snapshot.draft);
    }
    return (
      !seededHere.has(this.key) &&
      !this.editVersion &&
      typeof saved === "string" &&
      this.snapshot.draftSaveState === "saved"
    );
  }

  private persistEdit(draft: string, stored: boolean) {
    this.editVersion++;
    this.stored = stored;
    this.publish({
      draft,
      failure: "",
      draftSaveState: stored ? "saved" : "failed",
    });
  }

  edit = (draft: string) => {
    if (draftUnavailable(this.snapshot.draftSaveState)) return;
    if (!this.durable) {
      this.persistEdit(draft, writePreference(this.key, draft));
      return;
    }
    this.editVersion++;
    void this.saveRecovery(draft);
  };

  append = (text: string, preserveReviewRecords = false) => {
    if (draftUnavailable(this.snapshot.draftSaveState) || this.snapshot.sending)
      return false;
    const previous = this.snapshot.draft;
    const draft = previous ? previous + "\n\n" + text : text;
    if (preserveReviewRecords && this.durable) {
      this.editVersion++;
      return this.saveRecovery(draft, true);
    }
    if (!preserveReviewRecords) {
      this.edit(draft);
      return true;
    }
    if (!writePreference(this.key, draft, { preserveReviewRecords }))
      return false;
    this.persistEdit(draft, true);
    return true;
  };

  send = async (
    kind: "prompt" | "review",
    request: (submissionId?: string) => Promise<unknown>,
    sameView: () => boolean,
    displayedDraft?: string,
  ) => {
    if (
      this.snapshot.sending ||
      (kind === "prompt" &&
        (draftUnavailable(this.snapshot.draftSaveState) ||
          (displayedDraft !== undefined &&
            displayedDraft !== this.snapshot.draft)))
    )
      return false;
    const submittedVersion = this.editVersion;
    this.publish({ sending: true, failure: "" });
    let submissionId: string | undefined;
    if (kind === "prompt" && this.durable) {
      submissionId = crypto.randomUUID();
      const record = this.draftRecord(this.snapshot.draft, submissionId);
      try {
        await savePrompt(this.key, record);
        if (this.editVersion === submittedVersion)
          savePromptCopy(this.key, record, true);
      } catch {
        this.publish({
          sending: false,
          failure: tr(
            "送信前の記録を保存できなかったため、依頼は送信していません。",
            "The prompt was not sent because its submission could not be saved.",
          ),
        });
        return false;
      }
    }
    let failure: string | undefined;
    try {
      await request(submissionId);
    } catch (error) {
      failure =
        String(error) ||
        tr("依頼を送信できませんでした。", "Couldn't send your request.");
      if (submissionId) {
        let receipt: boolean | undefined;
        try {
          receipt = await readPromptAcceptance(this.sessionId, submissionId);
        } catch (lookupError) {
          failure += "\n" + String(lookupError);
        }
        if (receipt === true) failure = undefined;
        else if (this.editVersion === submittedVersion) {
          this.publish({
            sending: false,
            draftSaveState:
              receipt === false ? "deliveryUnknown" : "receiptReadFailed",
            failure,
          });
          return false;
        }
      }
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

export function hasUnsavedPromptDrafts() {
  return Array.from(retained.values()).some((submission) =>
    submission.hasUnsavedDraft(),
  );
}

// Activity is keyed by session. Resolve a retained request again on remount.
export function useSubmission(sessionId: string, initialDraft?: string) {
  const [submission] = useState(
    () => retained.get("draft" + sessionId) ?? new SessionSubmission(sessionId),
  );
  const snapshot = useSyncExternalStore(
    submission.subscribe,
    submission.getSnapshot,
  );
  const restoring = snapshot.draftSaveState === "restoring";
  useLayoutEffect(() => {
    let active = true;
    function restoreInitial() {
      if (
        !active ||
        !initialDraft ||
        !submission.restoreInitialDraft(initialDraft)
      )
        return;
      void call("initialDraftStored", sessionId).catch(() => {
        window.alert(
          tr(
            "初期下書きの保存を確認できませんでした。再度開くと保存を再試行します。",
            "Could not confirm draft storage. Reopen this session to retry.",
          ),
        );
      });
    }
    const restored = submission.restoreDraft();
    if (restored) void restored.then(restoreInitial);
    else restoreInitial();
    return () => {
      active = false;
    };
  }, [sessionId, initialDraft, submission, restoring]);
  return {
    ...snapshot,
    draftUnavailable: draftUnavailable(snapshot.draftSaveState),
    setDraft: submission.edit,
    addToDraft: submission.append,
    send: submission.send,
    retryRestore: submission.retryRestore,
    chooseDraft: submission.chooseDraft,
  };
}
