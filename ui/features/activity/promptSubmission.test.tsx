// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import * as promptRecovery from "./promptRecovery.ts";
import { hasUnsavedPromptDrafts, useSubmission } from "./useSubmission.ts";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("旧版に残る依頼文を厳密に保存し、次回は保存済みの空欄から古い本文を復活させない", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  const recover = vi
    .spyOn(promptRecovery, "recoverPrompt")
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({
      text: "",
      revision: 2,
      legacyHash: createHash("sha256")
        .update(JSON.stringify("旧版の依頼文"))
        .digest("hex"),
    });
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockResolvedValue(undefined);
  localStorage.setItem("draftlegacy", JSON.stringify("旧版の依頼文"));

  const legacy = renderHook(() => useSubmission("legacy", "Issue の本文"));
  await waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  expect(save).toHaveBeenCalledExactlyOnceWith("draftlegacy", {
    text: "旧版の依頼文",
    revision: 1,
    legacyHash: createHash("sha256")
      .update(JSON.stringify("旧版の依頼文"))
      .digest("hex"),
  });
  expect(legacy.result.current.draft).toBe("旧版の依頼文");
  expect(legacy.result.current.draftSaveState).toBe("saved");
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "initialDraftStored",
    "legacy",
  );

  legacy.unmount();
  const reopened = renderHook(() => useSubmission("legacy"));
  await waitFor(() =>
    expect(reopened.result.current.draftSaveState).toBe("saved"),
  );
  expect(recover).toHaveBeenCalledTimes(2);
  expect(reopened.result.current.draft).toBe("");
  expect(save).toHaveBeenCalledTimes(1);
});

it("続けて入力した依頼文は最新の書き込みが完了するまで保存中と扱う", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    text: "以前の本文",
    revision: 7,
    legacyHash: null,
  });
  const earlier = deferred<void>();
  const latest = deferred<void>();
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockReturnValueOnce(earlier.promise)
    .mockReturnValueOnce(latest.promise)
    .mockResolvedValue(undefined);
  const composition = renderHook(() => useSubmission("successive"));
  expect(composition.result.current.draftSaveState).toBe("restoring");
  await act(async () => {});
  expect(composition.result.current.draft).toBe("以前の本文");

  act(() => {
    composition.result.current.setDraft("一つ目");
    composition.result.current.setDraft("最新の入力");
  });
  expect(save.mock.calls).toEqual([
    ["draftsuccessive", { text: "一つ目", revision: 8, legacyHash: null }],
    ["draftsuccessive", { text: "最新の入力", revision: 9, legacyHash: null }],
  ]);
  const confirmedCopy = () =>
    JSON.parse(
      localStorage.getItem("grove.prompt.copy.draftsuccessive") ?? "null",
    )?.confirmed;
  expect(composition.result.current.draftSaveState).toBe("saving");
  expect(confirmedCopy()).toBe(0);
  await act(async () => earlier.resolve());
  expect(composition.result.current.draft).toBe("最新の入力");
  expect(composition.result.current.draftSaveState).toBe("saving");
  expect(confirmedCopy()).toBe(0);
  await act(async () => latest.resolve());
  expect(composition.result.current.draftSaveState).toBe("saved");
  expect(confirmedCopy()).toBe(1);
  await act(async () => {
    await composition.result.current.send(
      "prompt",
      async () => {},
      () => true,
    );
  });
  expect(save).toHaveBeenNthCalledWith(3, "draftsuccessive", {
    text: "最新の入力",
    revision: 10,
    legacyHash: null,
    submissionId: expect.any(String),
  });
  expect(save).toHaveBeenLastCalledWith("draftsuccessive", {
    text: "",
    revision: 11,
    legacyHash: null,
  });
  expect(composition.result.current.draft).toBe("");
  expect(composition.result.current.draftSaveState).toBe("saved");
});

it("復旧用の保存に失敗しても書きかけを保持し、次の編集で保存できる", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue(undefined);
  vi.spyOn(promptRecovery, "savePrompt")
    .mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"))
    .mockResolvedValue(undefined);
  const composition = renderHook(() => useSubmission("failed-save"));
  await act(async () => {});
  await act(async () => composition.result.current.setDraft("書きかけ"));
  expect(composition.result.current.recoveryFailure).toBe(true);
  expect(composition.result.current.draftSaveState).toBe("failed");

  composition.unmount();
  const reopened = renderHook(() => useSubmission("failed-save"));
  expect(reopened.result.current.draft).toBe("書きかけ");
  expect(hasUnsavedPromptDrafts()).toBe(true);
  await act(async () => reopened.result.current.setDraft("書きかけの続き"));
  expect(reopened.result.current.draft).toBe("書きかけの続き");
  expect(reopened.result.current.draftSaveState).toBe("saved");
  expect(reopened.result.current.recoveryFailure).toBe(false);
  expect(hasUnsavedPromptDrafts()).toBe(false);
});

it("復旧先を読めない間は旧版の表示を保持し、Issue の本文で上書きしない", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(promptRecovery, "recoverPrompt").mockRejectedValue(
    new Error("read"),
  );
  const save = vi.spyOn(promptRecovery, "savePrompt");
  const invoke = vi.fn();
  vi.stubGlobal("grove", { invoke });
  localStorage.setItem("draftfailed-read", JSON.stringify("前回確認した本文"));
  const composition = renderHook(() =>
    useSubmission("failed-read", "Issue の本文"),
  );
  await act(async () => {});
  expect(composition.result.current.draft).toBe("前回確認した本文");
  expect(composition.result.current.recoveryFailure).toBe(true);
  expect(composition.result.current.draftSaveState).toBe("readFailed");
  expect(save).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it("localStorage の容量不足だけでは IndexedDB の保存を妨げない", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue(undefined);
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockResolvedValue(undefined);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  const composition = renderHook(() => useSubmission("full-local"));
  await act(async () => {});
  await act(async () => composition.result.current.setDraft("依頼の本文"));
  expect(save).toHaveBeenCalledExactlyOnceWith("draftfull-local", {
    text: "依頼の本文",
    revision: 1,
    legacyHash: null,
  });
  expect(composition.result.current.draftSaveState).toBe("saved");
});

it("送信後の空欄が新しい保存先だけに残った場合は古い本文の再送を促さない", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  const flushDraftStorage = vi
    .fn()
    .mockRejectedValue(new Error("flush failed"));
  vi.stubGlobal("grove", { flushDraftStorage });
  const sent = { text: "", revision: 9, legacyHash: null };
  localStorage.setItem("grove.prompt.copy.draftsent", JSON.stringify(sent));
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    text: "すでに送信した本文",
    revision: 8,
    legacyHash: null,
  });
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockResolvedValue(undefined);
  const composition = renderHook(() => useSubmission("sent"));
  await act(async () => {});
  expect(composition.result.current.draft).toBe("");
  expect(composition.result.current.conflictingDrafts).toEqual([]);
  expect(save).toHaveBeenCalledExactlyOnceWith("draftsent", {
    ...sent,
    revision: 10,
  });
  expect(flushDraftStorage).toHaveBeenCalledOnce();
});

it("旧版が本文を更新した場合は新版の下書きと両方を選べるまで送信を再開しない", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("grove", { invoke: vi.fn() });
  localStorage.setItem("draftdowngrade", JSON.stringify(""));
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    text: "新版で入力した本文",
    revision: 3,
    legacyHash: createHash("sha256")
      .update(JSON.stringify("移行元の本文"))
      .digest("hex"),
  });
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockResolvedValue(undefined);
  const composition = renderHook(() =>
    useSubmission("downgrade", "別の初期下書き"),
  );
  await waitFor(() =>
    expect(composition.result.current.draftSaveState).toBe("conflict"),
  );
  expect(composition.result.current.draft).toBe("新版で入力した本文");
  expect(composition.result.current.conflictingDrafts).toEqual([
    { source: "legacy", text: "" },
  ]);
  expect(save).not.toHaveBeenCalled();
  const send = vi.fn();
  await act(async () => {
    composition.result.current.setDraft("古い候補も消える入力");
    expect(
      await composition.result.current.send("prompt", send, () => true),
    ).toBe(false);
  });
  expect(send).not.toHaveBeenCalled();
  expect(composition.result.current.draft).toBe("新版で入力した本文");
  expect(save).not.toHaveBeenCalled();

  await act(async () => composition.result.current.chooseDraft(""));
  expect(composition.result.current.draft).toBe("");
  expect(composition.result.current.conflictingDrafts).toEqual([]);
  expect(save).toHaveBeenCalledExactlyOnceWith("draftdowngrade", {
    text: "",
    revision: 4,
    legacyHash: createHash("sha256").update(JSON.stringify("")).digest("hex"),
  });
});

it("読込失敗後に再読込して確定本文を表示し、古いキャッシュを送らない", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  localStorage.setItem("draftretry-load", JSON.stringify("古い本文"));
  vi.spyOn(promptRecovery, "recoverPrompt")
    .mockRejectedValueOnce(new Error("read"))
    .mockResolvedValueOnce({
      text: "確定本文",
      revision: 3,
      legacyHash: createHash("sha256")
        .update(JSON.stringify("古い本文"))
        .digest("hex"),
    });
  const composition = renderHook(() => useSubmission("retry-load"));
  await act(async () => {});
  expect(composition.result.current.draftSaveState).toBe("readFailed");
  await act(async () => composition.result.current.retryRestore());
  await waitFor(() =>
    expect(composition.result.current.draftSaveState).toBe("saved"),
  );
  expect(composition.result.current.draft).toBe("確定本文");
});

it("GitLab の追記に失敗した場合は元の本文を残し、再試行の確定後にだけ追記する", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    text: "元の本文",
    revision: 1,
    legacyHash: null,
  });
  const committed = deferred<void>();
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockRejectedValueOnce(new Error("disk full"))
    .mockReturnValueOnce(committed.promise);
  const composition = renderHook(() => useSubmission("gitlab-append"));
  await act(async () => {});
  await act(async () => {
    expect(await composition.result.current.addToDraft("指摘", true)).toBe(
      false,
    );
  });
  expect(composition.result.current.draft).toBe("元の本文");
  expect(promptRecovery.readPromptCopy("draftgitlab-append")).toBeUndefined();

  let appended: boolean | Promise<boolean> | undefined;
  act(() => {
    appended = composition.result.current.addToDraft("指摘", true);
  });
  expect(composition.result.current.draft).toBe("元の本文");
  expect(composition.result.current.draftSaveState).toBe("appending");
  await act(async () => committed.resolve());
  expect(await appended).toBe(true);
  expect(composition.result.current.draft).toBe("元の本文\n\n指摘");
  expect(save).toHaveBeenLastCalledWith("draftgitlab-append", {
    text: "元の本文\n\n指摘",
    revision: 3,
    legacyHash: null,
  });
});

it("同じ版番号の保存先に異なる本文がある場合はどちらも選べる", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  const copy = { text: "もう一方の本文", revision: 2, legacyHash: null };
  localStorage.setItem("grove.prompt.copy.draftsplit", JSON.stringify(copy));
  localStorage.setItem("draftsplit", JSON.stringify(copy.text));
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    ...copy,
    text: "IndexedDB の本文",
  });
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockResolvedValue(undefined);
  const composition = renderHook(() => useSubmission("split"));
  await waitFor(() =>
    expect(composition.result.current.draftSaveState).toBe("conflict"),
  );
  expect(composition.result.current.draft).toBe("IndexedDB の本文");
  expect(composition.result.current.conflictingDrafts).toEqual([
    { source: "copy", text: "もう一方の本文" },
  ]);
  await act(async () => composition.result.current.chooseDraft(copy.text));
  expect(composition.result.current.draft).toBe(copy.text);
  expect(save).toHaveBeenCalledExactlyOnceWith("draftsplit", {
    ...copy,
    revision: 3,
    legacyHash: createHash("sha256")
      .update(JSON.stringify(copy.text))
      .digest("hex"),
  });
});

it("読込中に同じセッションを開き直しても下書きの復元処理を共有する", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  const read = deferred<promptRecovery.SavedPrompt>();
  const recover = vi
    .spyOn(promptRecovery, "recoverPrompt")
    .mockReturnValue(read.promise);
  const first = renderHook(() => useSubmission("reopened-pending"));
  first.unmount();
  const reopened = renderHook(() => useSubmission("reopened-pending"));
  expect(recover).toHaveBeenCalledExactlyOnceWith("draftreopened-pending");
  await act(async () =>
    read.resolve({ text: "前回の本文", revision: 5, legacyHash: null }),
  );
  expect(reopened.result.current.draft).toBe("前回の本文");
  expect(reopened.result.current.draftSaveState).toBe("saved");
});

it("初期下書きの受取確認が失敗しても確定した本文を保持する", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  const alert = vi.fn();
  vi.stubGlobal("alert", alert);
  const invoke = vi.fn().mockRejectedValue(new Error("IPC"));
  vi.stubGlobal("grove", { invoke });
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    text: "確定した本文",
    revision: 2,
    legacyHash: null,
  });
  const composition = renderHook(() =>
    useSubmission("confirmation", "旧い初期候補"),
  );
  await act(async () => {});
  expect(composition.result.current.draft).toBe("確定した本文");
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "initialDraftStored",
    "confirmation",
  );
  expect(alert).toHaveBeenCalledOnce();
});

it("受付済みの依頼は IPC 応答前に停止しても下書きとして再提示しない", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  const invoke = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("grove", { invoke });
  const interrupted = {
    text: "すでに受け付けた本文",
    revision: 3,
    legacyHash: null,
    submissionId: "00000000-0000-4000-8000-000000000001",
  };
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue(interrupted);
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockResolvedValue(undefined);
  const reopened = renderHook(() => useSubmission("accepted-prompt"));
  await act(async () => {});
  expect(reopened.result.current.draft).toBe("");
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "promptAccepted",
    "accepted-prompt",
    interrupted.submissionId,
  );
  expect(save).toHaveBeenCalledExactlyOnceWith("draftaccepted-prompt", {
    text: "",
    revision: 4,
    legacyHash: null,
  });
});

it("送信前の記録が確定するまで依頼を送らず、確定に失敗しても本文を保持する", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    text: "保存してから送る",
    revision: 4,
    legacyHash: null,
  });
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockRejectedValueOnce(new Error("QuotaExceededError"));
  const composition = renderHook(() => useSubmission("send-not-recorded"));
  await act(async () => {});
  const request = vi.fn();
  await act(async () => {
    expect(
      await composition.result.current.send("prompt", request, () => true),
    ).toBe(false);
  });
  expect(save).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
  expect(composition.result.current.draft).toBe("保存してから送る");
});

it("受付未確認の本文は履歴を確認して選ぶまで再送できない", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("grove", { invoke: vi.fn().mockResolvedValue(false) });
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    text: "受け付けたか不明",
    revision: 5,
    legacyHash: null,
    submissionId: "00000000-0000-4000-8000-000000000002",
  });
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockResolvedValue(undefined);
  const reopened = renderHook(() => useSubmission("unknown-prompt"));
  await act(async () => {});
  expect(reopened.result.current.draftSaveState).toBe("deliveryUnknown");
  const request = vi.fn();
  await act(async () => {
    expect(
      await reopened.result.current.send("prompt", request, () => true),
    ).toBe(false);
  });
  expect(request).not.toHaveBeenCalled();
  await act(async () =>
    reopened.result.current.chooseDraft("受け付けたか不明"),
  );
  expect(reopened.result.current.draftSaveState).toBe("saved");
  expect(save).toHaveBeenCalledExactlyOnceWith("draftunknown-prompt", {
    text: "受け付けたか不明",
    revision: 6,
    legacyHash: null,
  });
  expect(request).not.toHaveBeenCalled();
});

it("送信の応答が途切れても同じ試行の受付を確認できれば空欄にする", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    text: "応答を失う依頼",
    revision: 6,
    legacyHash: null,
  });
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockResolvedValue(undefined);
  const invoke = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("grove", { invoke });
  const composition = renderHook(() => useSubmission("lost-reply"));
  await waitFor(() =>
    expect(composition.result.current.draftSaveState).toBe("saved"),
  );
  const request = vi.fn().mockRejectedValue(new Error("lost response"));
  await act(async () => {
    expect(
      await composition.result.current.send("prompt", request, () => true),
    ).toBe(true);
  });
  const submissionId = request.mock.calls[0][0];
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "promptAccepted",
    "lost-reply",
    submissionId,
  );
  expect(save).toHaveBeenLastCalledWith("draftlost-reply", {
    text: "",
    revision: 8,
    legacyHash: null,
  });
  expect(composition.result.current.draft).toBe("");
});

it.each([false, true])(
  "受付を照会できない場合は本文を保持し、送信の選択を保留する（応答なし %s）",
  async (missing) => {
    vi.stubGlobal("indexedDB", {});
    vi.stubGlobal("crypto", webcrypto);
    const invoke = missing
      ? vi.fn().mockResolvedValue(undefined)
      : vi.fn().mockRejectedValue(new Error("disconnected"));
    vi.stubGlobal("grove", { invoke });
    vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
      text: "受付の照会待ち",
      revision: 3,
      legacyHash: null,
      submissionId: "00000000-0000-4000-8000-000000000003",
    });
    const composition = renderHook(() => useSubmission("receipt-unavailable"));
    await waitFor(() =>
      expect(composition.result.current.draftSaveState).toBe(
        "receiptReadFailed",
      ),
    );
    expect(composition.result.current.draft).toBe("受付の照会待ち");
    expect(composition.result.current.failure).toContain(
      missing ? "受付の照会結果を確認できません" : "disconnected",
    );
    expect(composition.result.current.draftUnavailable).toBe(true);
  },
);

it("追記が確定した直後に古い画面から送信しても元の本文を送らない", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    text: "旧画面の本文",
    revision: 1,
    legacyHash: null,
  });
  vi.spyOn(promptRecovery, "savePrompt").mockResolvedValue(undefined);
  const composition = renderHook(() => useSubmission("stale-append"));
  await waitFor(() =>
    expect(composition.result.current.draftSaveState).toBe("saved"),
  );
  const request = vi.fn();
  await act(async () => {
    expect(await composition.result.current.addToDraft("追記", true)).toBe(
      true,
    );
    expect(
      await composition.result.current.send(
        "prompt",
        request,
        () => true,
        "旧画面の本文",
      ),
    ).toBe(false);
  });
  expect(request).not.toHaveBeenCalled();
  expect(composition.result.current.draft).toBe("旧画面の本文\n\n追記");
});
