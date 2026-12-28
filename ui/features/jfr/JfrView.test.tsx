// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type {
  JfrProfile,
  JfrResult,
} from "../../../src/modules/jfr/profile.ts";
import { deferred } from "../../../test/deferred.ts";
import { JfrView } from "./JfrView.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const noSamples: JfrProfile = {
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
};

test("選んだ記録の割合、呼び出し元からの順番、スレッドIDを表示する", async () => {
  const root = { name: "app.Task.run", descriptor: "()V" };
  const leaf = { name: "app.Task.work", descriptor: "(I)V" };
  const profile: JfrProfile = {
    samples: 8,
    missingStacks: 5,
    truncatedStacks: 2,
    dataLossEvents: 1,
    methodCount: 31,
    pathCount: 2,
    threadCount: 2,
    methods: [
      { ...leaf, self: 3, inclusive: 3 },
      { ...root, self: 0, inclusive: 2 },
      ...Array.from({ length: 28 }, (_value, index) => ({
        name: `app.Task.helper${index}`,
        descriptor: "()V",
        self: 0,
        inclusive: 0,
      })),
    ],
    paths: [
      { frames: [root, leaf], samples: 2, thread: "42", truncated: true },
      { frames: [leaf], samples: 1, thread: null, truncated: false },
    ],
    threads: [
      { thread: "42", samples: 6 },
      { thread: null, samples: 2 },
    ],
  };
  const invoke = vi.fn().mockResolvedValue({
    kind: "analyzed",
    profile,
    recordingName: "cpu-profile.jfr",
  } satisfies JfrResult);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<JfrView session="java" />);
  await user.click(
    await screen.findByRole("button", { name: "記録を選んで分析" }),
  );
  expect(invoke).toHaveBeenCalledWith("chooseJfr", "java", expect.any(String));
  expect(screen.getByText("cpu-profile.jfr")).toBeDefined();
  const totals = screen.getByLabelText("記録の内訳");
  expect(
    within(totals)
      .getAllByRole("definition")
      .map((value) => value.textContent),
  ).toEqual(["8", "5", "2", "1"]);
  const methods = screen.getByRole("button", { name: "メソッド 31" });
  expect(methods.getAttribute("aria-pressed")).toBe("true");
  const leafRow = screen.getByRole("row", { name: /app\.Task\.work/ });
  expect(within(leafRow).getByText("37.5%")).toBeDefined();
  expect(screen.getByText("上位 30 件を表示しています。")).toBeDefined();

  const paths = screen.getByRole("button", { name: "呼び出し経路 2" });
  await user.click(paths);
  expect(methods.getAttribute("aria-pressed")).toBe("false");
  expect(paths.getAttribute("aria-pressed")).toBe("true");
  const pathsList = screen.getByRole("region", { name: "呼び出し経路の一覧" });
  expect(within(pathsList).getByText("2 · 25%")).toBeDefined();
  expect(within(pathsList).getByText("1 · 12.5%")).toBeDefined();
  expect(within(pathsList).getByText("スレッド未記録")).toBeDefined();
  const summary = within(pathsList).getByText("途中まで").closest("summary");
  if (!summary) throw Error("途中までの経路を展開できません");
  await user.click(summary);
  expect(summary.closest("details")?.open).toBe(true);
  expect(
    within(pathsList)
      .getAllByRole("listitem")
      .slice(0, 2)
      .map((row) => row.textContent),
  ).toEqual(["app.Task.run()V", "app.Task.work(I)V"]);
  expect(screen.queryByText("上位 30 件を表示しています。")).toBeNull();

  await user.click(screen.getByRole("button", { name: "スレッド 2" }));
  expect(
    within(screen.getByRole("row", { name: /スレッド #42/ }))
      .getAllByRole("cell")
      .map((part) => part.textContent),
  ).toEqual(["6", "75%"]);
  expect(
    within(screen.getByRole("row", { name: /スレッド未記録/ }))
      .getAllByRole("cell")
      .map((part) => part.textContent),
  ).toEqual(["2", "25%"]);
});

test("記録を再分析し、サンプル０件とスタックがない場合の表示を区別する", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      kind: "analyzed",
      profile: noSamples,
    } satisfies JfrResult)
    .mockResolvedValueOnce({
      kind: "analyzed",
      profile: {
        ...noSamples,
        samples: 1,
        missingStacks: 1,
        threadCount: 1,
        threads: [{ thread: null, samples: 1 }],
      },
    } satisfies JfrResult);
  vi.stubGlobal("grove", { invoke });
  const opened = vi.fn();
  render(<JfrView session="java" path="logs/cpu.jfr" onOpened={opened} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "分析する" }));
  expect(invoke).toHaveBeenCalledWith(
    "analyzeJfr",
    "java",
    "logs/cpu.jfr",
    expect.any(String),
  );
  expect(screen.getByText(/jdk\.ExecutionSample がありません/)).toBeDefined();
  expect(screen.queryByRole("group", { name: "分析結果の表示" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "再分析する" }));
  expect(opened).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Java メソッドを特定できません。")).toBeDefined();
  await user.click(screen.getByRole("button", { name: "呼び出し経路 0" }));
  expect(screen.getByText("呼び出し経路を特定できません。")).toBeDefined();
  await user.click(screen.getByRole("button", { name: "スレッド 1" }));
  expect(
    screen.getByRole("row", { name: /スレッド未記録 1 100%/ }),
  ).toBeDefined();
});

test("同じ分析の中断は一度だけ送り、完了後はまた分析できる", async () => {
  const pending = deferred<JfrResult>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValueOnce(Error("connection closed"))
    .mockResolvedValue({
      kind: "analyzed",
      profile: noSamples,
    } satisfies JfrResult);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<JfrView session="java" />);
  await user.click(
    await screen.findByRole("button", { name: "記録を選んで分析" }),
  );
  const cancel = screen.getByRole("button", { name: "分析を中断" });
  expect(screen.getByRole("status").textContent).toBe(
    "実行サンプルを読み取っています…",
  );
  await user.click(cancel);
  expect(cancel.getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByRole("status").textContent).toBe("分析を中断しています…");
  await user.click(cancel);
  const request = invoke.mock.calls[0][2];
  expect(invoke.mock.calls).toEqual([
    ["chooseJfr", "java", request],
    ["cancelJfrAnalysis", "java", request],
  ]);
  await act(async () => pending.resolve({ kind: "cancelled" }));
  expect(screen.getByRole("status").textContent).toBe("分析を中断しました。");
  await user.click(screen.getByRole("button", { name: "記録を選んで分析" }));
  expect(invoke.mock.calls[2][2]).not.toBe(request);
  expect(
    await screen.findByText(/jdk\.ExecutionSample がありません/),
  ).toBeDefined();
});

test("別の記録に切り替えた後に古い分析が完了しても結果を表示しない", async () => {
  const pending = deferred<JfrResult>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockRejectedValue(Error("connection closed"));
  vi.stubGlobal("grove", { invoke });
  const opened = vi.fn();
  const user = userEvent.setup();
  const view = render(
    <JfrView key="old" session="java" path="old.jfr" onOpened={opened} />,
  );
  await user.click(await screen.findByRole("button", { name: "分析する" }));
  const request = invoke.mock.calls[0][3];
  view.rerender(
    <JfrView key="new" session="other" path="new.jfr" onOpened={opened} />,
  );
  expect(invoke).toHaveBeenCalledWith("cancelJfrAnalysis", "java", request);
  await act(async () =>
    pending.resolve({
      kind: "analyzed",
      recordingName: "old.jfr",
      profile: noSamples,
    }),
  );
  expect(screen.queryByText("old.jfr")).toBeNull();
  expect(opened).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "分析する" }));
  expect(invoke).toHaveBeenCalledWith(
    "analyzeJfr",
    "other",
    "new.jfr",
    expect.any(String),
  );
  expect(screen.getByRole("alert").textContent).toMatch(
    /一時ディレクトリーの空き容量と JDK を確認/,
  );
});
