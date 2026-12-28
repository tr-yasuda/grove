// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { createHash, webcrypto } from "node:crypto";
import { deferred } from "../../../test/deferred.ts";
import * as promptRecovery from "./promptRecovery.ts";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { Activity, type Detail } from "./Activity.tsx";
import type { Session } from "../../../src/store.ts";

const session: Session = {
  id: "gitlab-review",
  name: "設定変更",
  repo: "/example",
  cwd: "/example/worktree",
  state: "ready",
  archived: 0,
  base: "",
};
const detail: Detail = { events: [], asks: [], notes: [], points: [] };

afterEach(() => {
  cleanup();
  localStorage.clear();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openReview() {
  const open = vi.fn();
  const invoke = vi.fn(async (key: string) => {
    if (key === "promptAccepted") return false;
    if (key === "githubLocal") return { repositories: [] };
    if (key === "gitlabProjects") return ["group/subgroup/project"];
    if (key === "gitlabReview")
      return {
        title: "設定名を変更",
        url: "https://gitlab.com/group/subgroup/project/-/merge_requests/7",
        version: {
          head: "b".repeat(40),
          start: "a".repeat(40),
          base: "c".repeat(40),
        },
        files: [
          {
            oldPath: "settings.ts",
            newPath: "settings.ts",
            status: "modified",
            patch: "@@ -1 +1 @@\n-old\n+new\n",
          },
        ],
        discussions: [
          {
            id: "review-thread",
            notes: [
              {
                id: 24,
                body: "設定の参照先も更新してください。",
                author: "reviewer",
              },
            ],
            location: {
              oldPath: "settings.ts",
              newPath: "settings.ts",
              lines: [{ marker: "+", newLine: 1, text: "new" }],
            },
            status: "current",
            fingerprint: "e".repeat(64),
          },
        ],
      };
    if (key === "gitlabDraft")
      return "GitLab MR !7\n設定の参照先も更新してください。";
    throw new Error(`想定外の操作 ${key}`);
  });
  vi.stubGlobal("grove", { invoke });
  HTMLElement.prototype.scrollTo = vi.fn();
  localStorage.setItem("draft" + session.id, JSON.stringify("既存の依頼文"));
  const user = userEvent.setup();
  render(
    <Activity
      session={session}
      detail={detail}
      rev=""
      page={vi.fn()}
      open={open}
      onCreated={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "GitLab" }));
  await user.type(await screen.findByRole("textbox", { name: "MR 番号" }), "7");
  await user.click(screen.getByRole("button", { name: "MR を読み込む" }));
  expect(
    await screen.findByText("設定の参照先も更新してください。"),
  ).toBeDefined();
  await user.click(
    screen.getByRole("checkbox", { name: /設定の参照先も更新/ }),
  );
  return { user, invoke };
}

it("GitLab の指摘から下書きを作るとき保存に失敗しても、既存の依頼と選択を保って再試行できる", async () => {
  const { user, invoke } = await openReview();
  const storage = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
  const append = screen.getByRole("button", { name: "修正依頼の下書きに追加" });
  await user.click(append);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "下書きを保存できません",
  );
  expect(localStorage.getItem("draft" + session.id)).toBe(
    JSON.stringify("既存の依頼文"),
  );
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", {
      name: /設定の参照先も更新/,
    }).checked,
  ).toBe(true);
  storage.mockRestore();
  await user.click(append);
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Codex への依頼",
  });
  expect(draft.value).toBe(
    "既存の依頼文\n\nGitLab MR !7\n設定の参照先も更新してください。",
  );
  expect(document.activeElement).toBe(draft);
  expect(invoke.mock.calls.map(([key]) => key)).toEqual([
    "gitlabProjects",
    "gitlabReview",
    "gitlabDraft",
    "gitlabDraft",
  ]);
});

it("GitLab の追記確定前に履歴へ戻っても元の本文をボタンやキーで送れない", async () => {
  const committed = deferred<void>();
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    text: "既存の依頼文",
    revision: 1,
    legacyHash: createHash("sha256")
      .update(JSON.stringify("既存の依頼文"))
      .digest("hex"),
  });
  const save = vi
    .spyOn(promptRecovery, "savePrompt")
    .mockReturnValueOnce(committed.promise)
    .mockResolvedValue(undefined);
  const { user, invoke } = await openReview();

  await user.click(
    screen.getByRole("button", { name: "修正依頼の下書きに追加" }),
  );
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  await user.click(screen.getByRole("button", { name: "履歴に戻る" }));
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Codex への依頼",
  });
  const send = screen.getByRole<HTMLButtonElement>("button", {
    name: /^送信$/,
  });
  expect(input.value).toBe("既存の依頼文");
  expect(send.disabled).toBe(true);
  await user.click(send);
  input.focus();
  await user.keyboard("{Control>}{Enter}{/Control}");
  expect(invoke.mock.calls.map(([key]) => key)).toEqual([
    "gitlabProjects",
    "gitlabReview",
    "gitlabDraft",
  ]);
  await act(async () => committed.resolve());
  expect(input.value).toBe(
    "既存の依頼文\n\nGitLab MR !7\n設定の参照先も更新してください。",
  );
  expect(send.disabled).toBe(false);
});

it("依頼の受付確認が必要な間もGitHubとMRを閲覧でき、依頼欄への追記だけを止める", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(promptRecovery, "recoverPrompt").mockResolvedValue({
    text: "既存の依頼文",
    revision: 1,
    legacyHash: createHash("sha256")
      .update(JSON.stringify("既存の依頼文"))
      .digest("hex"),
    submissionId: "00000000-0000-4000-8000-000000000004",
  });
  const { user, invoke } = await openReview();
  expect(
    screen.getByRole<HTMLButtonElement>("button", {
      name: "修正依頼の下書きに追加",
    }).disabled,
  ).toBe(true);
  expect(invoke).toHaveBeenCalledWith(
    "gitlabReview",
    session.id,
    "group/subgroup/project",
    7,
  );
  expect(invoke.mock.calls.some(([key]) => key === "gitlabDraft")).toBe(false);

  await user.click(screen.getByRole("button", { name: "履歴に戻る" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "受付記録が見つかりません",
  );
  await user.click(screen.getByRole("button", { name: /^GitHub$/ }));
  await screen.findByRole("region", { name: "GitHub" });
  expect(invoke).toHaveBeenCalledWith("githubLocal", session.id);
});
