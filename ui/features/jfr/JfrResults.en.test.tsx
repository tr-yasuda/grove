// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { JfrResult } from "../../../src/modules/jfr/profile.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem("grove.locale");
});

test("英語設定で件数と割合を表示し、JFRが採取したスレッドIDをそのまま示す", async () => {
  localStorage.setItem("grove.locale", "en");
  const { JfrResults } = await import("./JfrResults.tsx");
  render(
    <JfrResults
      profile={{
        samples: 2_000,
        missingStacks: 2_000,
        truncatedStacks: 0,
        dataLossEvents: 0,
        methodCount: 0,
        pathCount: 0,
        threadCount: 2,
        methods: [],
        paths: [],
        threads: [
          { thread: "9007199254740993", samples: 1_995 },
          { thread: null, samples: 5 },
        ],
      }}
    />,
  );
  expect(screen.getByText("No Java methods were identified.")).toBeDefined();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Threads 2" }));
  const first = screen.getByRole("row", { name: /Thread #9007199254740993/ });
  expect(
    within(first)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["1,995", "99.8%"]);
  const unknown = screen.getByRole("row", { name: /Thread unavailable/ });
  expect(
    within(unknown)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["5", "0.3%"]);
});

test("外部比較先のファイルを開けないとき、英語で記録の保存先とリンクの場合の対処を示す", async () => {
  localStorage.setItem("grove.locale", "en");
  const { JfrView } = await import("./JfrView.tsx");
  const analyzed = {
    kind: "analyzed",
    profile: {
      samples: 0,
      missingStacks: 0,
      truncatedStacks: 0,
      dataLossEvents: 0,
      methodCount: 0,
      pathCount: 0,
      threadCount: 0,
      methods: [],
      paths: [],
      threads: [],
    },
  } satisfies JfrResult;
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(analyzed)
    .mockResolvedValueOnce({ kind: "changed" });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<JfrView session="java" path="profiles/baseline.jfr" />);
  await user.click(await screen.findByRole("button", { name: /^Analyze$/ }));
  await user.click(
    screen.getByRole("button", { name: "Choose recording to compare" }),
  );
  expect(invoke.mock.calls[1].slice(0, 2)).toEqual(["chooseJfr", "java"]);
  expect(screen.getByRole("alert").textContent).toMatch(
    /^Could not open the JFR file\. Check that the completed \.jfr file is still at its saved location, then reopen it\. For a symbolic or hard link, make and open a copy of the recording\./,
  );
  expect(screen.getByLabelText("Recording totals")).toBeDefined();
});
