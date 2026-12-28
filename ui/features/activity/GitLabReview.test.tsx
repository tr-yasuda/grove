// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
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

it("GitLab の指摘から下書きを作るとき保存に失敗しても、既存の依頼と選択を保って再試行できる", async () => {
  const open = vi.fn();
  const invoke = vi.fn(async (key: string) => {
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
