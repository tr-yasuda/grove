// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { GitHubPanel } from "./GitHubPanel.tsx";

const session = {
  id: "session-a",
  name: "Session A",
  repo: "/repo",
  cwd: "/worktree",
  base: "a".repeat(40),
  state: "ready" as const,
  archived: 0 as const,
};

const pull = {
  number: 42,
  title: "Update settings",
  body: "Settings copy",
  state: "open",
  author: "contributor",
  url: "https://github.com/owner/repo/pull/42",
  draft: false,
};

const viewer = { id: 101, login: "review-operator" };

const run = {
  id: 1234,
  name: "Build application",
  status: "completed",
  conclusion: "failure",
  url: "https://github.com/owner/repo/actions/runs/1234",
  headSha: "f".repeat(40),
  attempt: 2,
};

function renderPanel(
  invoke: ReturnType<typeof vi.fn>,
  onDraft = vi.fn(),
  onCreated = vi.fn(),
) {
  vi.stubGlobal("grove", { invoke });
  return render(
    <GitHubPanel
      session={session}
      onClose={vi.fn()}
      onDraft={onDraft}
      onCreated={onCreated}
    />,
  );
}

beforeEach(() => {
  Object.assign(window.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
    close(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
});

afterEach(() => {
  localStorage.clear();
  cleanup();
  Reflect.deleteProperty(window.HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(window.HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

it("作業中のリポジトリの PR を一覧で確認できる", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({ repositories: ["owner/repo"] })
    .mockResolvedValueOnce({
      pulls: [pull],
      issues: [],
      runs: [],
      incomplete: false,
    });
  renderPanel(invoke);
  expect(
    await screen.findByRole("button", { name: /#42 Update settings/ }),
  ).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    ["githubLocal", "session-a"],
    ["githubOverview", "owner/repo"],
  ]);
});

it("差分と一致するスレッドの行と内容を依頼欄へ渡す", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({ repositories: ["owner/repo"] })
    .mockResolvedValueOnce({
      pulls: [pull],
      issues: [],
      runs: [],
      incomplete: false,
    })
    .mockResolvedValueOnce({
      ...pull,
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
      baseRef: "main",
      headRef: "feature",
      diff: "diff --git a/settings.ts b/settings.ts\n--- a/settings.ts\n+++ b/settings.ts\n@@ -1 +1 @@\n-old option\n+new option\n",
      threads: [
        {
          id: "thread-1",
          path: "settings.ts",
          line: 1,
          side: "RIGHT",
          isResolved: false,
          isOutdated: false,
          comments: [
            {
              id: 100,
              body: "Preserve whitespace",
              author: "reviewer",
              url: pull.url,
            },
          ],
        },
        {
          id: "thread-2",
          path: "settings.ts",
          line: 1,
          side: "RIGHT",
          isResolved: false,
          isOutdated: true,
          comments: [
            {
              id: 200,
              body: "Earlier draft",
              author: "reviewer",
              url: pull.url,
            },
          ],
        },
      ],
      checks: [],
      runs: [],
      incomplete: false,
    });
  const onDraft = vi.fn();
  renderPanel(invoke, onDraft);
  fireEvent.click(
    await screen.findByRole("button", { name: /#42 Update settings/ }),
  );
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /settings\.ts.*1/ }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "修正依頼の下書きに追加" }),
  );
  expect(onDraft).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("settings.ts:1 (RIGHT)"),
  );
  expect(onDraft.mock.calls[0]?.[0]).toContain("new option");
  expect(onDraft.mock.calls[0]?.[0]).toContain("base ブランチの先端");
  expect(onDraft.mock.calls[0]?.[0]).toContain("GitHub の PR 差分上の行番号");
  expect(onDraft.mock.calls[0]?.[0]).toContain("Preserve whitespace");
  expect(onDraft.mock.calls[0]?.[0]).not.toContain("Earlier draft");
  expect(invoke).toHaveBeenLastCalledWith(
    "githubPull",
    "owner/repo",
    42,
    "session-a",
  );
});

it("Actions の再実行は対象の版と試行回数を確認してから送る", async () => {
  const local = { repositories: ["owner/repo"] };
  const overview = { pulls: [], issues: [], runs: [run], incomplete: false };
  const invoke = vi.fn().mockImplementation(async (key) => {
    if (key === "githubLocal") return local;
    if (key === "githubOverview") return overview;
    if (key === "githubViewer") return viewer;
    if (key === "githubAcknowledge") return;
    if (key === "githubExecute")
      return { result: "再実行を依頼しました", receipt: "received" };
    throw Error(String(key));
  });
  renderPanel(invoke);
  fireEvent.click(await screen.findByRole("button", { name: "Actions" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Build application/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "再実行の確認" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("owner/repo");
  expect(dialog.textContent).toContain(run.headSha);
  expect(invoke.mock.calls.some(([key]) => key === "githubExecute")).toBe(
    false,
  );
  expect(await screen.findByText(viewer.login)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "実行する" }));
  expect(await screen.findByText("再実行を依頼しました")).toBeTruthy();
  expect(invoke.mock.calls).toContainEqual([
    "githubExecute",
    "session-a",
    "owner/repo",
    { kind: "rerun", runId: 1234, headSha: run.headSha, attempt: 2 },
    viewer.id,
  ]);
});

it("再実行の結果が不明なら結果確認を受け付けるまで再実行を止める", async () => {
  let receipt: string | undefined;
  const invoke = vi.fn().mockImplementation(async (key) => {
    if (key === "githubLocal")
      return { repositories: ["owner/repo"], uncertain: receipt };
    if (key === "githubOverview")
      return { pulls: [], issues: [], runs: [run], incomplete: false };
    if (key === "githubViewer") return viewer;
    if (key === "githubExecute") {
      receipt = "owner/repo run 1234 · rerun";
      throw Error("応答を受信できませんでした");
    }
    if (key === "githubAcknowledge") {
      receipt = undefined;
      return;
    }
    throw Error(String(key));
  });
  renderPanel(invoke);
  fireEvent.click(await screen.findByRole("button", { name: "Actions" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Build application/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "再実行の確認" }));
  expect(await screen.findByText(viewer.login)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "実行する" }));
  const checked = await screen.findByRole("button", { name: "未反映" });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "再実行の確認" })
      .disabled,
  ).toBe(true);
  expect(
    invoke.mock.calls.filter(([key]) => key === "githubExecute"),
  ).toHaveLength(1);
  fireEvent.click(checked);
  await vi.waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "再実行の確認" })
        .disabled,
    ).toBe(false),
  );
  expect(invoke.mock.calls).toContainEqual([
    "githubAcknowledge",
    "session-a",
    "owner/repo run 1234 · rerun",
    false,
  ]);
});

it("選択した試行の失敗ジョブログから抜粋を依頼欄へ渡す", async () => {
  const log = "checking files\nerror: expected 5\nfinished";
  const invoke = vi.fn().mockImplementation(async (key) => {
    if (key === "githubLocal") return { repositories: ["owner/repo"] };
    if (key === "githubOverview")
      return { pulls: [], issues: [], runs: [run], incomplete: false };
    if (key === "githubLogs")
      return {
        jobs: [{ id: 1, name: "Test settings", url: `${run.url}/job/1`, log }],
        incomplete: false,
      };
    throw Error(String(key));
  });
  const onDraft = vi.fn();
  renderPanel(invoke, onDraft);
  fireEvent.click(await screen.findByRole("button", { name: "Actions" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Build application/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "失敗ジョブのログ" }));
  const text = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Test settings",
  });
  text.focus();
  text.setSelectionRange(15, 32);
  fireEvent.select(text);
  fireEvent.click(
    screen.getByRole("button", { name: "選択したログを依頼の下書きに追加" }),
  );
  expect(invoke).toHaveBeenLastCalledWith("githubLogs", "owner/repo", 1234, 2);
  expect(onDraft).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("error: expected 5"),
  );
  expect(onDraft.mock.calls[0]?.[0]).not.toContain("checking files");
  expect(onDraft.mock.calls[0]?.[0]).not.toContain("finished");
});

it("Issue の URL を照合して作成したセッションへ移動する", async () => {
  const issue = {
    number: 11,
    title: "Escape quotation marks",
    body: "Keep the quotation marks when saving.",
    state: "open",
    url: "https://github.com/owner/repo/issues/11",
    author: "contributor",
  };
  const invoke = vi.fn().mockImplementation(async (key) => {
    if (key === "githubLocal") return { repositories: ["owner/repo"] };
    if (key === "githubOverview")
      return { pulls: [], issues: [issue], runs: [], incomplete: false };
    if (key === "githubIssue") return issue;
    if (key === "githubCreate") return { ...session, id: "session-issue" };
    throw Error(String(key));
  });
  const onCreated = vi.fn();
  renderPanel(invoke, vi.fn(), onCreated);
  fireEvent.click(await screen.findByRole("button", { name: "Issues" }));
  fireEvent.change(
    screen.getByRole("textbox", { name: "Issue の番号または URL" }),
    { target: { value: "https://github.com/elsewhere/repo/issues/11" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "開く" }));
  expect(screen.getByRole("alert").textContent).toContain("選択したリポジトリ");
  expect(invoke.mock.calls.some(([key]) => key === "githubIssue")).toBe(false);
  fireEvent.change(
    screen.getByRole("textbox", { name: "Issue の番号または URL" }),
    { target: { value: issue.url } },
  );
  fireEvent.click(screen.getByRole("button", { name: "開く" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Issue から新規セッション" }),
  );
  expect(invoke.mock.calls).toContainEqual([
    "githubCreate",
    "session-a",
    "owner/repo",
    "issue",
    11,
  ]);
  await vi.waitFor(() =>
    expect(onCreated).toHaveBeenCalledExactlyOnceWith("session-issue"),
  );
});

it("GitHub アカウントを確認できるまで外部操作を送らず、確認後はそのアカウントを指定する", async () => {
  let authenticated = false;
  const invoke = vi.fn().mockImplementation(async (key) => {
    if (key === "githubLocal") return { repositories: ["owner/repo"] };
    if (key === "githubOverview")
      return { pulls: [], issues: [], runs: [run], incomplete: false };
    if (key === "githubViewer") {
      if (!authenticated) throw Error("認証を確認してください");
      return viewer;
    }
    if (key === "githubAcknowledge") return;
    if (key === "githubExecute")
      return { result: "再実行を依頼しました", receipt: "received" };
    throw Error(String(key));
  });
  renderPanel(invoke);
  fireEvent.click(await screen.findByRole("button", { name: "Actions" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Build application/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "再実行の確認" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "認証を確認してください",
  );
  const execute = screen.getByRole<HTMLButtonElement>("button", {
    name: "実行する",
  });
  expect(execute.disabled).toBe(true);
  fireEvent.click(execute);
  expect(invoke.mock.calls.some(([key]) => key === "githubExecute")).toBe(
    false,
  );
  authenticated = true;
  fireEvent.click(screen.getByRole("button", { name: "アカウントを再確認" }));
  expect(await screen.findByText(viewer.login)).toBeTruthy();
  fireEvent.click(execute);
  expect(invoke.mock.calls).toContainEqual([
    "githubExecute",
    "session-a",
    "owner/repo",
    { kind: "rerun", runId: 1234, headSha: run.headSha, attempt: 2 },
    viewer.id,
  ]);
  expect(await screen.findByText("再実行を依頼しました")).toBeTruthy();
});

it("プッシュでは作業ツリーと送信先を確認し、GitHub アカウントを照会しない", async () => {
  const local = {
    id: session.id,
    repositories: ["owner/repo"],
    pushRepositories: ["owner/repo"],
    branch: "feature",
    head: "a".repeat(40),
  };
  const invoke = vi.fn().mockImplementation(async (key) => {
    if (key === "githubLocal") return local;
    if (key === "githubOverview")
      return { pulls: [], issues: [], runs: [], incomplete: false };
    if (key === "githubAcknowledge") return;
    if (key === "githubExecute")
      return { result: "プッシュしました", receipt: "received" };
    throw Error(String(key));
  });
  renderPanel(invoke);
  fireEvent.click(await screen.findByRole("button", { name: "公開" }));
  fireEvent.click(screen.getByRole("button", { name: "プッシュを確認" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("/worktree");
  expect(dialog.textContent).toContain("owner/repo / feature");
  fireEvent.click(screen.getByRole("button", { name: "実行する" }));
  expect(await screen.findByText("プッシュしました")).toBeTruthy();
  expect(invoke.mock.calls).toContainEqual([
    "githubAcknowledge",
    session.id,
    "received",
  ]);
  expect(invoke.mock.calls.some(([key]) => key === "githubViewer")).toBe(false);
  expect(invoke.mock.calls).toContainEqual([
    "githubExecute",
    "session-a",
    "owner/repo",
    {
      kind: "push",
      branch: "feature",
      head: local.head,
    },
  ]);
});

it("パネルを離れてから Issue セッションが作成された場合は画面を移動しない", async () => {
  const issue = {
    number: 11,
    title: "Escape quotation marks",
    body: "Keep the quotation marks when saving.",
    state: "open",
    url: "https://github.com/owner/repo/issues/11",
    author: "contributor",
  };
  const creation = deferred<{ id: string }>();
  const invoke = vi.fn().mockImplementation(async (key) => {
    if (key === "githubLocal") return { repositories: ["owner/repo"] };
    if (key === "githubOverview")
      return { pulls: [], issues: [issue], runs: [], incomplete: false };
    if (key === "githubIssue") return issue;
    if (key === "githubCreate") return creation.promise;
    throw Error(String(key));
  });
  const onCreated = vi.fn();
  const panel = renderPanel(invoke, vi.fn(), onCreated);
  fireEvent.click(await screen.findByRole("button", { name: "Issues" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /#11 Escape quotation marks/ }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Issue から新規セッション" }),
  );
  panel.unmount();
  await act(async () => {
    creation.resolve({ id: "session-issue" });
  });
  expect(onCreated).not.toHaveBeenCalled();
});

it("結果確認時に同じ PR の返信先と解決対象を識別できる", async () => {
  const invoke = vi.fn(async (key) => {
    if (key === "githubLocal")
      return {
        repositories: ["owner/repo"],
        uncertain: "owner/repo #42 · thread T42 · resolve",
      };
    if (key === "githubOverview")
      return { pulls: [pull], issues: [], runs: [], incomplete: false };
    if (key === "githubPull")
      return {
        ...pull,
        headSha: run.headSha,
        baseSha: session.base,
        diff: "",
        checks: [],
        runs: [],
        threads: [
          {
            id: "T42",
            path: "settings.ts",
            line: null,
            side: "RIGHT",
            comments: [{ id: 91, author: "reviewer", body: "comment" }],
          },
        ],
      };
    throw Error(key);
  });
  renderPanel(invoke);
  fireEvent.click(
    await screen.findByRole("button", { name: /#42 Update settings/ }),
  );
  expect(await screen.findByText("thread T42 · discussion_r91")).toBeTruthy();
});

it("送信中に開き直しても完了まで待ち、応答消失後は結果確認を求める", async () => {
  const result = deferred<void>();
  const local: { repositories: string[]; uncertain?: string } = {
    repositories: ["owner/repo"],
  };
  const invoke = vi.fn(async (key) => {
    if (key === "githubLocal") return { ...local };
    if (key === "githubOverview")
      return { pulls: [], issues: [], runs: [run], incomplete: false };
    if (key === "githubViewer") return viewer;
    if (key === "githubExecute") {
      await result.promise;
      throw Error("切断");
    }
    throw Error(key);
  });
  const panel = renderPanel(invoke);
  fireEvent.click(await screen.findByRole("button", { name: "Actions" }));
  fireEvent.click(
    await screen.findByRole("button", { name: /Build application/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "再実行の確認" }));
  await screen.findByText(viewer.login);
  fireEvent.click(screen.getByRole("button", { name: "実行する" }));
  panel.unmount();
  renderPanel(invoke);
  expect(
    (await screen.findByRole<HTMLButtonElement>("button", { name: "Actions" }))
      .disabled,
  ).toBe(true);
  local.uncertain = "owner/repo run 1234";
  await act(async () => result.resolve());
  expect(await screen.findByRole("button", { name: "未反映" })).toBeTruthy();
});

it("紐付けた PR を取得できなくても対象を確認して紐付けを解除できる", async () => {
  const invoke = vi.fn(async (key) => {
    if (key === "githubLocal")
      return {
        repositories: ["owner/repo"],
        link: { repo: "owner/repo", number: 42 },
      };
    if (key === "githubOverview")
      return { pulls: [], issues: [], runs: [], incomplete: false };
    if (key === "githubPull") throw Error("404");
    if (key === "githubLink") return;
    throw Error(key);
  });
  renderPanel(invoke);
  fireEvent.click(
    await screen.findByRole("button", { name: /#42.*紐付けを解除/ }),
  );
  expect(invoke.mock.calls).toContainEqual(["githubLink", session.id, null]);
});

it("選んだ remote が消えたら残ったリポジトリを表示する", async () => {
  let repositories = ["owner/repo", "owner/other"];
  const invoke = vi.fn(async (key, repo) => {
    if (key === "githubLocal") return { repositories };
    if (key === "githubOverview")
      return {
        pulls: [{ ...pull, title: repo }],
        issues: [],
        runs: [],
        incomplete: false,
      };
    throw Error(key);
  });
  renderPanel(invoke);
  fireEvent.change(
    await screen.findByRole("combobox", { name: "リポジトリ" }),
    { target: { value: "owner/other" } },
  );
  await screen.findByRole("button", { name: "#42 owner/other" });
  repositories = ["owner/repo"];
  fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
  expect(
    await screen.findByRole("button", { name: "#42 owner/repo" }),
  ).toBeTruthy();
});

it("作業先が読めない場合も前回の送信記録を確認できる", async () => {
  const invoke = vi.fn(async (key) => {
    if (key === "githubLocal")
      return {
        worktreeError: "作業先を確認できません",
        uncertain: "review #12",
      };
    if (key === "githubAcknowledge") return;
    throw Error(key);
  });
  renderPanel(invoke);
  expect(await screen.findByText("作業先を確認できません")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "未反映" }));
  expect(invoke.mock.calls).toContainEqual([
    "githubAcknowledge",
    session.id,
    "review #12",
    false,
  ]);
});

it.each([
  ["反映済み", false, ""],
  ["未反映", false, "送信した本文"],
  ["反映済み", true, "追記した本文"],
] as const)(
  "再起動後に%sを選択した場合の下書きを区別する（再編集 %s）",
  async (choice, edited, expected) => {
    let draftVersion: string | undefined;
    let uncertain: string | undefined;
    const invoke = vi.fn(async (key, ...args) => {
      if (key === "githubLocal")
        return {
          id: session.id,
          repositories: ["owner/repo"],
          pushRepositories: ["owner/repo"],
          branch: "feature",
          head: run.headSha,
          uncertain,
          draftVersion,
        };
      if (key === "githubOverview")
        return { pulls: [], issues: [], runs: [], incomplete: false };
      if (key === "githubBranch")
        return args[1] === "feature" ? run.headSha : session.base;
      if (key === "githubViewer") return viewer;
      if (key === "githubExecute") {
        draftVersion = args[4];
        uncertain = "createPull";
        throw Error("切断");
      }
      if (key === "githubAcknowledge") {
        uncertain = undefined;
        return;
      }
      throw Error(key);
    });
    const pane = renderPanel(invoke);
    fireEvent.click(await screen.findByRole("button", { name: "公開" }));
    const body = () =>
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "PR の本文" });
    for (const [name, value] of [
      ["ベースブランチ", "main"],
      ["PR のタイトル", "修正"],
      ["PR の本文", "送信した本文"],
    ])
      fireEvent.change(screen.getByRole("textbox", { name }), {
        target: { value },
      });
    fireEvent.click(screen.getByRole("button", { name: "Draft PR を確認" }));
    await screen.findByText(viewer.login);
    fireEvent.click(screen.getByRole("button", { name: "実行する" }));
    await screen.findByText("createPull");
    expect(draftVersion).toEqual(expect.any(String));
    if (edited) fireEvent.change(body(), { target: { value: "追記した本文" } });
    pane.unmount();
    renderPanel(invoke);
    fireEvent.click(await screen.findByRole("button", { name: choice }));
    await vi.waitFor(() => expect(uncertain).toBeUndefined());
    fireEvent.click(await screen.findByRole("button", { name: "公開" }));
    expect(body().value).toBe(expected);
    expect(
      invoke.mock.calls.filter(([key]) => key === "githubExecute"),
    ).toHaveLength(1);
  },
);

it("強制終了で反映済みの古い下書きが戻っても公開欄に復元しない", async () => {
  const version = crypto.randomUUID();
  const key =
    "draft:github:pull:" +
    JSON.stringify([session.id, "owner/repo", "feature", null]);
  localStorage.setItem(
    key,
    JSON.stringify({
      version,
      value: { base: "main", title: "公開済み", body: "反映済み" },
    }),
  );
  const invoke = vi.fn(async (key) => {
    if (key === "githubLocal")
      return {
        id: session.id,
        repositories: ["owner/repo"],
        pushRepositories: ["owner/repo"],
        branch: "feature",
        head: run.headSha,
        appliedVersions: [version],
      };
    if (key === "githubOverview")
      return { pulls: [], issues: [], runs: [], incomplete: false };
    throw Error(key);
  });
  renderPanel(invoke);
  fireEvent.click(await screen.findByRole("button", { name: "公開" }));
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "PR のタイトル" })
      .value,
  ).toBe("");
});
