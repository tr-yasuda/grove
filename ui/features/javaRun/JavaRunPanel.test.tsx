// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JavaRunState } from "../../../src/modules/java/runContract.ts";
import { deferred } from "../../../test/deferred.ts";
import { JavaRunPanel } from "./JavaRunPanel.tsx";

const session = "report-session";
const path = "src/Report.java";
const initial = {
  id: "java-1",
  path,
  phase: "running",
  mode: "run",
  stdout: "生成済み 3 件\n",
  stderr: "無効な入力を 1 件除外\n",
  clipped: true,
  breakpoints: [],
} satisfies JavaRunState;

const panel = () => within(screen.getByRole("region", { name: "Java の実行" }));
const button = (name: string | RegExp) =>
  panel().getByRole<HTMLButtonElement>("button", { name });
const readAgain = () => act(async () => vi.runOnlyPendingTimersAsync());

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("停止の応答を失っても出力を残し、終了を再確認して次の実行結果を読める", async () => {
  let result: JavaRunState = { ...initial, phase: "compiling" };
  let readFailure = false;
  const stop = vi
    .fn()
    .mockRejectedValueOnce(Error("IPC closed"))
    .mockResolvedValue(true);
  const invoke = vi.fn(
    async (method: string, requestedSession: string, runId?: string) => {
      expect(requestedSession).toBe(session);
      if (method === "javaRunState") {
        if (readFailure) throw Error("status unavailable");
        return result;
      }
      if (method === "stopJavaRun") return stop(runId);
      throw Error(`予期しない要求 ${method}`);
    },
  );
  vi.stubGlobal("grove", { invoke });
  const openLocation = vi.fn();
  const view = render(
    <JavaRunPanel session={session} revision={0} openLocation={openLocation} />,
  );
  await act(async () => {});
  expect(panel().getByRole("status").textContent).toBe("コンパイル中");
  result = initial;
  await readAgain();
  expect(panel().getByRole("status").textContent).toBe("実行中");
  expect(
    within(panel().getByRole("region", { name: "標準出力" })).getByText(
      "生成済み 3 件",
    ),
  ).toBeTruthy();
  expect(
    within(panel().getByRole("region", { name: "標準エラー" })).getByText(
      "無効な入力を 1 件除外",
    ),
  ).toBeTruthy();
  expect(panel().getByText("出力の末尾を表示しています。")).toBeTruthy();

  await act(async () => fireEvent.click(button("停止")));
  expect(panel().getByRole("alert").textContent).toContain(
    "停止要求の応答が届きませんでした",
  );
  readFailure = true;
  await readAgain();
  expect(panel().getByText("実行状態を再取得しています。")).toBeTruthy();
  expect(panel().getByText("生成済み 3 件")).toBeTruthy();
  expect(stop).toHaveBeenCalledExactlyOnceWith("java-1");

  readFailure = false;
  result = { ...initial, phase: "stopping" };
  await readAgain();
  expect(button("停止").disabled).toBe(true);
  result = { ...result, error: "cleanup" };
  await readAgain();
  expect(
    panel().getByText(/プロセスグループの終了を確認できませんでした/),
  ).toBeTruthy();
  await act(async () => fireEvent.click(button("終了を再確認")));
  expect(stop.mock.calls).toEqual([["java-1"], ["java-1"]]);
  expect(panel().queryByText(/停止要求の応答が届きませんでした/)).toBeNull();
  expect(panel().getByRole("status").textContent).toBe("停止処理中");

  result = { ...initial, phase: "finished", stopped: true };
  await readAgain();
  expect(panel().getByRole("status").textContent).toBe("停止しました");
  expect(panel().queryByRole("alert")).toBeNull();
  expect(panel().getByText("生成済み 3 件")).toBeTruthy();
  fireEvent.click(button("閉じる"));
  expect(screen.queryByRole("region", { name: "Java の実行" })).toBeNull();

  result = {
    ...initial,
    id: "java-2",
    phase: "finished",
    exitCode: 0,
    stdout: "2 回目の出力",
    stderr: "",
    clipped: false,
  };
  view.rerender(
    <JavaRunPanel session={session} revision={1} openLocation={openLocation} />,
  );
  await act(async () => {});
  expect(panel().getByRole("status").textContent).toBe("終了コード 0");
  expect(panel().getByText("2 回目の出力")).toBeTruthy();
  expect(
    within(panel().getByRole("region", { name: "標準エラー" })).getByText(
      "出力なし",
    ),
  ).toBeTruthy();
  expect(panel().queryByText("生成済み 3 件")).toBeNull();
});

it("例外で止まった保存版を選び、古い停止点の移動を取り消して新しい停止点だけを操作する", async () => {
  const location = { session, path, line: 12, version: "a".repeat(64) };
  const pause = {
    id: "throw-1",
    frames: [
      {
        index: 0,
        method: "java.util.List.get",
        source: "List.java",
        line: 100,
        variables: [],
      },
      {
        index: 3,
        method: "Report.write",
        source: "Report.java",
        line: 12,
        location,
        variables: [{ name: "count", value: "3" }],
      },
    ],
    exception: {
      type: "IndexOutOfBoundsException",
      caught: false,
      thread: { id: "42", name: "main" },
    },
  } satisfies NonNullable<JavaRunState["pause"]>;
  let result: JavaRunState = {
    ...initial,
    mode: "debug",
    phase: "paused",
    pause,
    breakpoints: [
      { line: 12, bound: true },
      { line: 17, bound: false },
    ],
  };
  const opened = deferred<boolean>();
  const moved = deferred<boolean>();
  const openLocation = vi
    .fn()
    .mockReturnValueOnce(opened.promise)
    .mockRejectedValueOnce(Error("file unavailable"));
  const move = vi
    .fn()
    .mockReturnValueOnce(moved.promise)
    .mockRejectedValueOnce(Error("pause expired"))
    .mockResolvedValueOnce(true);
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "javaRunState") return result;
    if (method === "moveJavaRun") return move(...args);
    throw Error(`予期しない要求 ${method}`);
  });
  vi.stubGlobal("grove", { invoke });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={openLocation} />,
  );
  await act(async () => {});
  expect(panel().getByRole("status").textContent).toBe("一時停止中");
  const exception = within(panel().getByRole("region", { name: "例外停止" }));
  expect(exception.getByText("未捕捉の例外")).toBeTruthy();
  expect(exception.getByText("#42")).toBeTruthy();
  expect(button(/Report\.write/).getAttribute("aria-pressed")).toBe("true");
  expect(panel().getByText("2 フレームを省略")).toBeTruthy();
  expect(
    within(panel().getByRole("region", { name: "ローカル変数" })).getByText(
      "count",
    ),
  ).toBeTruthy();
  expect(panel().getByText("17 行は登録待ち")).toBeTruthy();

  fireEvent.click(button(/List\.get/));
  expect(panel().queryByRole("button", { name: "12 行へ移動" })).toBeNull();
  expect(panel().getByText("表示できる変数はありません。")).toBeTruthy();
  fireEvent.click(button(/Report\.write/));
  fireEvent.click(button("12 行へ移動"));
  expect(openLocation).toHaveBeenCalledExactlyOnceWith(
    location,
    expect.any(AbortSignal),
  );
  const signal: AbortSignal = openLocation.mock.calls[0][1];
  fireEvent.click(button("ステップイン"));
  expect(signal.aborted).toBe(true);
  expect(button("12 行へ移動").disabled).toBe(true);
  expect(button("再開").getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button("再開"));
  expect(move).toHaveBeenCalledExactlyOnceWith(
    session,
    "java-1",
    "throw-1",
    "into",
  );

  const nextLocation = { ...location, line: 20 };
  result = {
    ...result,
    pause: {
      id: "step-2",
      frames: [{ ...pause.frames[1], line: 20, location: nextLocation }],
    },
  };
  await readAgain();
  await act(async () => {
    opened.resolve(false);
    moved.resolve(false);
  });
  expect(panel().queryByRole("alert")).toBeNull();
  expect(button("再開").getAttribute("aria-disabled")).toBe("false");
  await act(async () => fireEvent.click(button("20 行へ移動")));
  expect(openLocation).toHaveBeenLastCalledWith(
    nextLocation,
    expect.any(AbortSignal),
  );
  expect(panel().getByText(/停止時の保存版を開けませんでした/)).toBeTruthy();
  await act(async () => fireEvent.click(button("再開")));
  expect(move).toHaveBeenLastCalledWith(
    session,
    "java-1",
    "step-2",
    "continue",
  );
  expect(panel().getByText(/停止状態が更新されました/)).toBeTruthy();
  await act(async () => fireEvent.click(button("ステップアウト")));
  expect(move).toHaveBeenLastCalledWith(session, "java-1", "step-2", "out");
  expect(panel().queryByText(/停止状態が更新されました/)).toBeNull();
  expect(button("再開").getAttribute("aria-disabled")).toBe("true");

  result = {
    ...result,
    phase: "finished",
    pause: undefined,
    exitCode: 1,
    stderr: "IndexOutOfBoundsException at Report.java:20",
  };
  await readAgain();
  expect(panel().getByRole("status").textContent).toBe("終了コード 1");
  expect(panel().getByText("17 行は未登録")).toBeTruthy();
  expect(
    panel().getByText("IndexOutOfBoundsException at Report.java:20"),
  ).toBeTruthy();
  expect(panel().queryByRole("button", { name: "再開" })).toBeNull();
});

it("新しい実行の表示後に古い状態照会が完了しても結果を書き戻さない", async () => {
  const prior = deferred<JavaRunState>();
  const latest = {
    ...initial,
    id: "java-2",
    phase: "finished",
    error: "compile",
    stdout: "",
    stderr: "Report.java:17: error",
  } satisfies JavaRunState;
  const invoke = vi
    .fn()
    .mockReturnValueOnce(prior.promise)
    .mockResolvedValueOnce(latest);
  vi.stubGlobal("grove", { invoke });
  const openLocation = vi.fn();
  const view = render(
    <JavaRunPanel session={session} revision={0} openLocation={openLocation} />,
  );
  view.rerender(
    <JavaRunPanel session={session} revision={1} openLocation={openLocation} />,
  );
  await act(async () => {});
  await act(async () => prior.resolve(initial));
  expect(panel().getByRole("status").textContent).toBe("実行できませんでした");
  expect(panel().getByRole("alert").textContent).toContain(
    "コンパイルに失敗しました",
  );
  expect(panel().getByText("Report.java:17: error")).toBeTruthy();
  expect(panel().queryByText("生成済み 3 件")).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it("例外停止時に停止を依頼しても再開と同時に送らず、停止が失敗したら同じ停止点から再開できる", async () => {
  const stopped = deferred<boolean>();
  const pause = {
    ...initial,
    mode: "debug",
    phase: "paused",
    pause: {
      id: "pause-1",
      frames: [
        {
          index: 0,
          method: "Unknown.throw",
          source: "Unknown.java",
          line: -1,
          variables: [],
        },
        {
          index: 2,
          method: "Report.write",
          source: "Report.java",
          line: 12,
          variables: [],
        },
      ],
      exception: {
        type: "ReportException",
        caught: true,
        thread: { id: "4", name: "" },
      },
    },
  } satisfies JavaRunState;
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(pause)
    .mockReturnValueOnce(stopped.promise)
    .mockResolvedValueOnce(true);
  vi.stubGlobal("grove", { invoke });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );
  await act(async () => {});
  expect(panel().getByText("捕捉ありの例外")).toBeDefined();
  expect(panel().getByText("1 フレームを省略")).toBeDefined();
  expect(
    button("#1 Unknown.throw · Unknown.java").getAttribute("aria-pressed"),
  ).toBe("true");
  expect(panel().queryByRole("button", { name: /行へ移動/ })).toBeNull();
  fireEvent.click(button("停止"));
  fireEvent.click(button("再開"));
  expect(invoke.mock.calls).toEqual([
    ["javaRunState", session],
    ["stopJavaRun", session, initial.id],
  ]);
  await act(() => stopped.resolve(false));
  expect(panel().getByRole("alert").textContent).toContain(
    "停止要求の応答が届きませんでした",
  );
  await act(async () => fireEvent.click(button("再開")));
  expect(invoke).toHaveBeenLastCalledWith(
    "moveJavaRun",
    session,
    initial.id,
    "pause-1",
    "continue",
  );
});
