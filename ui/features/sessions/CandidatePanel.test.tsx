// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { CandidatePanel } from "./CandidatePanel.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("共通の版と依頼を明示して候補を作り、古いタスク結果を区別してから指定した候補だけに独立レビューを依頼する", async () => {
  const user = userEvent.setup();
  const source = {
    id: "source",
    name: "親",
    state: "completed" as const,
    archived: 0,
    cwd: "/tmp/a",
    repo: "/repo",
    base: "base",
  };
  let reviewRequested = false;
  const invoke = vi.fn<Window["grove"]["invoke"]>(async (key) => {
    if (key === "candidateIndex")
      return {
        groups: [],
        points: [{ rev: "initial", label: "Before", time: 1000 }],
      };
    if (key === "createCandidates") return "group";
    if (key === "candidateBoard")
      return {
        batch: { id: "group", tree: "initial", prompt: "fix", total: 2 },
        candidates: ["first", "second"].map((id) => ({
          session: { ...source, id, name: id },
          current: id,
          changedFiles: 1,
          canReview: !reviewRequested,
          ...(reviewRequested &&
            id === "second" && {
              reviewer: { id: "review", state: "failed" },
              reviewed: id,
            }),
          job: {
            command: "pnpm test",
            state: "completed",
            revision: "initial",
          },
        })),
      };
    if (key === "reviewCandidate") {
      reviewRequested = true;
      return "review";
    }
    throw Error(key);
  });
  vi.stubGlobal("grove", { invoke });
  const open = vi.fn();
  render(<CandidatePanel sessions={[source]} open={open} />);
  await user.click(screen.getByRole("button", { name: "複数案の作成と比較" }));
  await user.selectOptions(
    screen.getByRole("combobox", { name: "分岐元セッション" }),
    "source",
  );
  await user.click(screen.getByText("同じ版から複数案を作成"));
  await screen.findByRole("option", { name: /initial/ });
  await user.selectOptions(
    screen.getByRole("combobox", { name: "共通の開始版" }),
    "initial",
  );
  await user.type(screen.getByRole("textbox", { name: "共通の依頼" }), "fix");
  await user.click(screen.getByRole("button", { name: "2 案を作成して実行" }));
  expect(invoke).toHaveBeenCalledWith(
    "createCandidates",
    "source",
    "initial",
    "fix",
    2,
  );
  expect(await screen.findAllByText(/候補と別の版/)).toHaveLength(2);
  expect(
    invoke.mock.calls.filter(([key]) => key === "reviewCandidate"),
  ).toHaveLength(0);
  await user.click(
    screen.getAllByRole("button", { name: "独立レビューを開始" })[1],
  );
  expect(invoke).toHaveBeenCalledWith(
    "reviewCandidate",
    "group",
    "second",
    "second",
  );
  expect(await screen.findByText(/送信履歴を確認/)).toBeDefined();
  await user.click(screen.getByRole("button", { name: /レビューを開く/ }));
  expect(open).toHaveBeenCalledExactlyOnceWith("review");
  open.mockClear();
  await user.click(screen.getAllByRole("button", { name: "候補を開く" })[0]);
  expect(open).toHaveBeenCalledExactlyOnceWith("first");
});

it("開始版の取得を再試行し、比較の再表示で途中まで作成した候補と古い版のレビューを確認する", async () => {
  const user = userEvent.setup();
  const source = {
    id: "source",
    name: "請求集計",
    state: "completed" as const,
    archived: 0,
    cwd: "/tmp/source",
    repo: "/repo",
    base: "base",
  };
  const groups = [
    { id: "first", tree: "original", label: "第1回" },
    { id: "second", tree: "previous", label: "第2回" },
  ];
  let indexReads = 0;
  const invoke = vi.fn<Window["grove"]["invoke"]>(async (method, id) => {
    if (method === "candidateIndex") {
      if (indexReads++ === 0) throw Error("read unavailable");
      return {
        groups,
        points: [
          { rev: "previous", label: "Before", time: 1000 },
          { rev: "previous", label: "After", time: 2000 },
        ],
      };
    }
    if (method === "candidateBoard" && id === "second") {
      return {
        batch: { id, tree: "previous", prompt: "欠損値を数える", total: 3 },
        candidates: [
          {
            session: { ...source, id: "partial", name: "空欄を数える案" },
            canReview: true,
            current: "latest",
            reviewer: { id: "review", state: "completed" },
            reviewed: "previous",
          },
        ],
      };
    }
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const open = vi.fn();
  render(<CandidatePanel sessions={[source]} open={open} />);
  await user.click(screen.getByRole("button", { name: "複数案の作成と比較" }));
  await user.selectOptions(
    screen.getByRole("combobox", { name: "分岐元セッション" }),
    "source",
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "開始版を取得できません",
  );
  const update = screen.getByRole("button", { name: "比較を更新" });
  await user.click(update);
  const history = screen.getByRole("combobox", { name: "比較履歴" });
  await user.selectOptions(
    history,
    await within(history).findByRole("option", { name: /第2回/ }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(update);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "作成は途中です",
  );
  expect(screen.getByText("欠損値を数える")).toBeTruthy();
  expect(screen.getByText(/差分未確認/)).toBeTruthy();
  expect(screen.getByText("以前の版へのレビュー")).toBeTruthy();
  const review = screen.getByRole("button", { name: "独立レビューを開始" });
  expect(review).toHaveProperty("disabled", true);
  await user.click(review);
  expect(
    invoke.mock.calls.filter(([method]) => method === "candidateBoard"),
  ).toEqual([["candidateBoard", "second"]]);
  expect(
    invoke.mock.calls.some(([method]) =>
      ["reviewCandidate", "createCandidates"].includes(method),
    ),
  ).toBe(false);
  await user.click(screen.getByRole("button", { name: "候補を開く" }));
  expect(open).toHaveBeenCalledExactlyOnceWith("partial");
});

it.each([
  { state: "成功", history: ["partial", "previous"], refreshFailed: false },
  { state: "失敗", history: ["previous"], refreshFailed: true },
])(
  "候補作成の応答が途切れたら、比較履歴の再取得が「$state」の場合も再実行前の確認を促す",
  async ({ history, refreshFailed }) => {
    const user = userEvent.setup();
    const source = {
      id: "source",
      name: "請求集計",
      state: "completed" as const,
      archived: 0,
      cwd: "/tmp/source",
      repo: "/repo",
      base: "base",
    };
    const points = [{ rev: "original", label: "Before", time: 1000 }];
    const previous = {
      id: "previous",
      tree: "original",
      label: "前回の比較",
    };
    const reply = deferred<void>();
    let indexReads = 0;
    let boardReads = 0;
    const invoke = vi.fn<Window["grove"]["invoke"]>(async (method, id) => {
      if (method === "candidateIndex") {
        const read = ++indexReads;
        if (read === 1) return { groups: [previous], points };
        await reply.promise;
        if (refreshFailed && read === 2) throw Error("history unavailable");
        return {
          groups: [
            { id: "partial", tree: "original", label: "請求集計" },
            previous,
          ],
          points,
        };
      }
      if (method === "createCandidates") throw Error("response interrupted");
      if (method === "candidateBoard" && id === previous.id) {
        if (boardReads++ === 0) throw Error("comparison unavailable");
        return {
          batch: { id, tree: "original", prompt: "前回の依頼", total: 2 },
          candidates: ["first", "second"].map((id) => ({
            session: { ...source, id, name: id },
            canReview: false,
          })),
        };
      }
      throw Error(method);
    });
    vi.stubGlobal("grove", { invoke });
    render(<CandidatePanel sessions={[source]} open={vi.fn()} />);
    await user.click(
      screen.getByRole("button", { name: "複数案の作成と比較" }),
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "分岐元セッション" }),
      source.id,
    );
    await user.click(screen.getByText("同じ版から複数案を作成"));
    const start = screen.getByRole("combobox", { name: "共通の開始版" });
    await user.selectOptions(
      start,
      await within(start).findByRole("option", { name: /original/ }),
    );
    const prompt = screen.getByRole("textbox", { name: "共通の依頼" });
    await user.type(prompt, "請求額を集計する");
    await user.click(
      screen.getByRole("button", { name: "2 案を作成して実行" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "再実行の前に比較履歴、セッション、作成の復旧記録を確認",
    );
    await act(async () => reply.resolve());
    const select = screen.getByRole("combobox", { name: "比較履歴" });
    expect(
      within(select)
        .getAllByRole<HTMLOptionElement>("option")
        .map((option) => option.value),
    ).toEqual(history);
    expect(screen.getByRole("alert").textContent).toContain(
      "再実行の前に比較履歴、セッション、作成の復旧記録を確認",
    );
    const indexError = "比較履歴と開始版を取得できません。";
    const boardError = "選択した比較を取得できません。";
    expect(screen.queryByText(indexError) !== null).toBe(refreshFailed);
    expect(prompt).toHaveProperty("value", "請求額を集計する");
    expect(invoke.mock.calls).toEqual([
      ["candidateIndex", source.id],
      ["createCandidates", source.id, "original", "請求額を集計する", 2],
      ["candidateIndex", source.id],
    ]);
    const update = screen.getByRole("button", { name: "比較を更新" });
    if (refreshFailed) await user.click(update);
    await within(select).findByRole("option", { name: /partial/ });
    expect(invoke).not.toHaveBeenCalledWith("candidateBoard", previous.id);
    expect(screen.queryByText(indexError)).toBeNull();

    await user.selectOptions(select, previous.id);
    await user.click(update);
    expect((await screen.findByRole("alert")).textContent).toContain(
      boardError,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "再実行の前に比較履歴、セッション、作成の復旧記録を確認",
    );

    await user.click(update);
    await screen.findByText("前回の依頼");
    expect(screen.getByRole("alert").textContent).toContain(
      "再実行の前に比較履歴、セッション、作成の復旧記録を確認",
    );
    expect(screen.queryByText(boardError)).toBeNull();
    expect(prompt).toHaveProperty("value", "請求額を集計する");
    expect(
      invoke.mock.calls.filter(([method]) => method === "createCandidates"),
    ).toEqual([
      ["createCandidates", source.id, "original", "請求額を集計する", 2],
    ]);
  },
);
