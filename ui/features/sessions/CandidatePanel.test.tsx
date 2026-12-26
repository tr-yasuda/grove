// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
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
