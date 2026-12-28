// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, test } from "vitest";

afterEach(() => {
  cleanup();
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
