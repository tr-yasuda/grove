// 下書きはセッション、閲覧位置は送信元の画面に属する。
// 同じ文面への再編集や同じ履歴への再訪でも世代が変わる。
export function submissionResult(
  kind: "prompt" | "review",
  accepted: boolean,
  draftUnchanged: boolean,
  viewUnchanged: boolean,
) {
  return {
    clearDraft: accepted && kind === "prompt" && draftUnchanged,
    followLatest: accepted && viewUnchanged,
  };
}

export function recoveredPromptStatus(
  hasPendingSubmission: boolean,
  accepted: boolean,
) {
  if (!hasPendingSubmission) return "draft";
  return accepted ? "cleared" : "deliveryUnknown";
}
