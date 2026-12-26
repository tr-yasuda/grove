// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type { Confirmation } from "./confirmation.ts";
import { GitHubPublish } from "./GitHubPublish.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const repo = "octo/project";
const head = "a".repeat(40);
const tree = "b".repeat(40);
const local = {
  id: "session-a",
  head,
  branch: "grove/topic",
  staged: true,
  tree,
  stagedFiles: ["README.md"],
  pushRepositories: [repo],
  link: undefined,
};

it("ステージ済みファイルと入力したメッセージをコミット前に確認する", () => {
  const confirm = vi.fn();
  const invoke = vi.fn();
  vi.stubGlobal("grove", { invoke });
  render(
    <GitHubPublish repo={repo} local={local} confirm={confirm} revision={0} />,
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: "コミットメッセージ" }),
    {
      target: { value: "docs: 起動手順を修正する" },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "コミットを確認" }));
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      details: expect.stringContaining("README.md"),
      action: expect.objectContaining({
        kind: "commit",
        head,
        tree,
        message: "docs: 起動手順を修正する",
      }),
    }),
  );
  expect(invoke).not.toHaveBeenCalled();
});

it("別セッションから戻ると下書きが復元され、コミット成功時はメッセージだけを消す", () => {
  const confirm = vi.fn<(request: Confirmation) => void>();
  const pane = render(
    <GitHubPublish repo={repo} local={local} confirm={confirm} revision={0} />,
  );
  const message = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "コミットメッセージ",
    });
  const body = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "PR の本文" });
  fireEvent.change(message(), {
    target: { value: "docs: 起動手順を修正する" },
  });
  fireEvent.change(body(), { target: { value: "手順を整理した。" } });
  fireEvent.click(screen.getByRole("button", { name: "コミットを確認" }));
  const commit = confirm.mock.calls[0][0];
  pane.rerender(
    <GitHubPublish
      repo={repo}
      local={{ ...local, id: "session-b" }}
      confirm={confirm}
      revision={0}
    />,
  );
  expect(message().value).toBe("");
  expect(body().value).toBe("");
  pane.rerender(
    <GitHubPublish repo={repo} local={local} confirm={confirm} revision={0} />,
  );
  expect(message().value).toBe("docs: 起動手順を修正する");
  expect(body().value).toBe("手順を整理した。");
  act(() => commit.onSuccess?.());
  pane.rerender(
    <GitHubPublish
      repo={repo}
      local={{ ...local, head: "f".repeat(40) }}
      confirm={confirm}
      revision={1}
    />,
  );
  expect(message().value).toBe("");
  expect(body().value).toBe("手順を整理した。");
});

it("現在の HEAD と送信先をプッシュ前に確認する", () => {
  const confirm = vi.fn();
  const invoke = vi.fn();
  vi.stubGlobal("grove", { invoke });
  render(
    <GitHubPublish repo={repo} local={local} confirm={confirm} revision={0} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "プッシュを確認" }));
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      details: expect.stringContaining(repo),
      action: { kind: "push", head, branch: local.branch },
    }),
  );
  expect(invoke).not.toHaveBeenCalled();
});

it("紐付けた PR を更新するときはローカルのブランチ名と異なるフォークの送信先を確認する", async () => {
  const linked = { repo, number: 17, ci: "—", unresolved: null };
  const headRepo = "contributor/project";
  const remoteHead = "c".repeat(40);
  const invoke = vi.fn().mockResolvedValue({
    ...linked,
    state: "open",
    headRepo,
    headRef: "fix/setup",
    headSha: remoteHead,
  });
  const confirm = vi.fn<(request: Confirmation) => void>();
  vi.stubGlobal("grove", { invoke });
  render(
    <GitHubPublish
      repo={repo}
      local={{ ...local, link: linked, pushRepositories: [headRepo] }}
      confirm={confirm}
      revision={0}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "紐付けた PR を更新" }));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("githubPull", repo, 17);
  await waitFor(() =>
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        details: expect.stringContaining(
          `フォークへの送信先: ${headRepo} / fix/setup`,
        ),
        action: {
          kind: "pushToPull",
          head,
          branch: local.branch,
          number: 17,
          headRepo,
          headRef: "fix/setup",
          headSha: remoteHead,
        },
      }),
    ),
  );
});

it.each([
  {
    state: "closed",
    headSha: "c".repeat(40),
    headRepo: repo,
    notice: "PR は開いていません",
  },
  {
    state: "open",
    headSha: head,
    headRepo: repo,
    notice: "現在の HEAD が反映されています",
  },
  {
    state: "open",
    headSha: "c".repeat(40),
    headRepo: "contributor/project",
    notice: "プッシュできません",
  },
])(
  "紐付けた PR の更新条件を満たさないときは $notice と表示する",
  async ({ notice, ...pull }) => {
    vi.stubGlobal("grove", {
      invoke: vi
        .fn()
        .mockResolvedValue({ ...pull, number: 17, headRef: "feature" }),
    });
    const confirm = vi.fn();
    render(
      <GitHubPublish
        repo={repo}
        local={{
          ...local,
          link: { repo, number: 17, ci: "—", unresolved: null },
        }}
        confirm={confirm}
        revision={0}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "紐付けた PR を更新" }));
    expect((await screen.findByRole("alert")).textContent).toContain(notice);
    expect(confirm).not.toHaveBeenCalled();
  },
);

it("プッシュ先が設定されていないリポジトリでは公開操作だけを止める", () => {
  const confirm = vi.fn();
  const invoke = vi.fn();
  vi.stubGlobal("grove", { invoke });
  render(
    <GitHubPublish
      repo={repo}
      local={{ ...local, pushRepositories: ["octo/fork"] }}
      confirm={confirm}
      revision={0}
    />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "ベースブランチ" }), {
    target: { value: "main" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "PR のタイトル" }), {
    target: { value: "起動手順を修正する" },
  });
  const push = screen.getByRole<HTMLButtonElement>("button", {
    name: "プッシュを確認",
  });
  const draft = screen.getByRole<HTMLButtonElement>("button", {
    name: "Draft PR を確認",
  });
  expect(push.disabled).toBe(true);
  expect(draft.disabled).toBe(true);
  fireEvent.click(push);
  fireEvent.click(draft);
  expect(invoke).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.change(
    screen.getByRole("textbox", { name: "コミットメッセージ" }),
    {
      target: { value: "docs: 起動手順を修正する" },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "コミットを確認" }));
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      action: expect.objectContaining({ kind: "commit" }),
    }),
  );
});

it("Draft PR を作る前に GitHub のベースと公開済みコミットを照合する", async () => {
  const confirm = vi.fn();
  const baseSha = "c".repeat(40);
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(baseSha)
    .mockResolvedValueOnce(head);
  vi.stubGlobal("grove", { invoke });
  render(
    <GitHubPublish repo={repo} local={local} confirm={confirm} revision={0} />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "ベースブランチ" }), {
    target: { value: "main" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "PR のタイトル" }), {
    target: { value: "起動手順を修正する" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "PR の本文" }), {
    target: { value: "初回のセットアップを更新した。" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Draft PR を確認" }));
  expect(invoke.mock.calls).toEqual([
    ["githubBranch", repo, "main"],
    ["githubBranch", repo, local.branch],
  ]);
  await waitFor(() =>
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        details: expect.stringContaining(repo),
        action: {
          kind: "createDraft",
          base: "main",
          head: local.branch,
          baseSha,
          headSha: head,
          title: "起動手順を修正する",
          body: "初回のセットアップを更新した。",
        },
      }),
    ),
  );
});

it("送信後に開き直した画面で、送信した PR の下書きと新しい入力を区別する", async () => {
  const confirm = vi.fn<(request: Confirmation) => void>();
  vi.stubGlobal("grove", {
    invoke: vi.fn((_method, _repo, branch) =>
      Promise.resolve(branch === local.branch ? head : "c".repeat(40)),
    ),
  });
  const publish = (
    <GitHubPublish repo={repo} local={local} confirm={confirm} revision={0} />
  );
  const input = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "PR のタイトル" });
  const first = render(publish);
  fireEvent.change(screen.getByRole("textbox", { name: "ベースブランチ" }), {
    target: { value: "main" },
  });
  fireEvent.change(input(), { target: { value: "起動手順を修正する" } });
  fireEvent.click(screen.getByRole("button", { name: "Draft PR を確認" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  first.unmount();

  const reopened = render(publish);
  expect(input().value).toBe("起動手順を修正する");
  fireEvent.change(input(), { target: { value: "環境変数を文書に追記する" } });
  act(() => confirm.mock.calls[0][0].onSuccess?.());
  expect(input().value).toBe("環境変数を文書に追記する");
  fireEvent.click(screen.getByRole("button", { name: "Draft PR を確認" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
  reopened.unmount();

  render(publish);
  expect(input().value).toBe("環境変数を文書に追記する");
  act(() => confirm.mock.calls[1][0].onSuccess?.());
  expect(input().value).toBe("");
});

it("現在の HEAD がプッシュされていないときは入力を残して確認を止める", async () => {
  const confirm = vi.fn();
  vi.stubGlobal("grove", {
    invoke: vi
      .fn()
      .mockResolvedValueOnce("c".repeat(40))
      .mockResolvedValueOnce("d".repeat(40)),
  });
  render(
    <GitHubPublish repo={repo} local={local} confirm={confirm} revision={0} />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "ベースブランチ" }), {
    target: { value: "main" },
  });
  const title = screen.getByRole<HTMLInputElement>("textbox", {
    name: "PR のタイトル",
  });
  fireEvent.change(title, { target: { value: "起動手順を修正する" } });
  fireEvent.click(screen.getByRole("button", { name: "Draft PR を確認" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "プッシュしてから",
  );
  expect(confirm).not.toHaveBeenCalled();
  expect(title.value).toBe("起動手順を修正する");
});

it("GitHub 照会中に作業先の HEAD が変わると古い版の確認を開かない", async () => {
  const confirm = vi.fn();
  const result = deferred<string>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce("c".repeat(40))
    .mockReturnValueOnce(result.promise)
    .mockResolvedValueOnce("c".repeat(40))
    .mockResolvedValueOnce("e".repeat(40));
  vi.stubGlobal("grove", { invoke });
  const pane = render(
    <GitHubPublish repo={repo} local={local} confirm={confirm} revision={0} />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: "ベースブランチ" }), {
    target: { value: "main" },
  });
  const title = screen.getByRole<HTMLInputElement>("textbox", {
    name: "PR のタイトル",
  });
  fireEvent.change(title, { target: { value: "起動手順を修正する" } });
  const review = screen.getByRole("button", { name: "Draft PR を確認" });
  fireEvent.click(review);
  pane.rerender(
    <GitHubPublish
      repo={repo}
      local={{ ...local, head: "e".repeat(40) }}
      confirm={confirm}
      revision={1}
    />,
  );
  await act(async () => result.resolve(head));
  expect(confirm).not.toHaveBeenCalled();
  expect(title.value).toBe("起動手順を修正する");
  fireEvent.click(review);
  await waitFor(() =>
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        action: expect.objectContaining({
          kind: "createDraft",
          headSha: "e".repeat(40),
        }),
      }),
    ),
  );
});
