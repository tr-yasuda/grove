// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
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

const pausedWithOrder = {
  ...initial,
  mode: "debug",
  phase: "paused",
  pause: {
    id: "pause-with-order",
    frames: [
      {
        index: 0,
        method: "Report.main",
        source: "Report.java",
        line: 7,
        variables: [{ name: "order", value: "Report @732", reference: 1 }],
      },
      {
        index: 1,
        method: "Report.helper",
        source: "Report.java",
        line: 11,
        variables: [{ name: "counter", value: "24" }],
      },
    ],
  },
} satisfies JavaRunState;

it("停止中のローカル変数を開くと、その停止のインスタンスフィールドを表示する", async () => {
  const invoke = vi.fn(async (operation: string) => {
    if (operation === "javaRunState") return pausedWithOrder;
    if (operation === "inspectJavaRunValue")
      return {
        kind: "values",
        values: [{ name: "quantity", value: "42", declaringType: "Report" }],
      };
    throw Error(`予期しない要求 ${operation}`);
  });
  vi.stubGlobal("grove", { invoke });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );
  await act(async () => {});
  await act(async () => fireEvent.click(button("order を展開")));
  expect(invoke).toHaveBeenCalledWith(
    "inspectJavaRunValue",
    session,
    "java-1",
    pausedWithOrder.pause.id,
    1,
    0,
  );
  const variables = within(
    panel().getByRole("region", { name: "ローカル変数" }),
  );
  expect(variables.getByText("quantity")).toBeTruthy();
  expect(variables.getByText("Report")).toBeTruthy();
  expect(variables.getByText("42")).toBeTruthy();
});

it("リストの末尾からフィールドを開き、読み直してから要素の先頭に戻る", async () => {
  const unavailable = deferred<unknown>();
  const fields = deferred<unknown>();
  const firstPage = {
    kind: "values",
    listElements: true,
    values: Array.from({ length: 24 }, (_, index) => ({
      name: `[${index}]`,
      value: `"要素 ${index}"`,
    })),
    nextOffset: 24,
  };
  const inspect = vi
    .fn()
    .mockResolvedValueOnce(firstPage)
    .mockResolvedValueOnce({
      kind: "values",
      listElements: true,
      values: [{ name: "[24]", value: '"末尾"' }],
    })
    .mockReturnValueOnce(unavailable.promise)
    .mockReturnValueOnce(fields.promise)
    .mockResolvedValueOnce(firstPage);
  vi.stubGlobal("grove", {
    invoke: async (method: string, ...args: unknown[]) => {
      if (method === "javaRunState") return pausedWithOrder;
      if (method === "inspectJavaRunValue") return inspect(...args.slice(4));
      throw Error(`予期しない要求 ${method}`);
    },
  });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );

  await act(async () => {});
  await act(async () => fireEvent.click(button("order を展開")));
  expect(panel().getByText('"要素 0"')).toBeTruthy();
  await act(async () => fireEvent.click(button("次の範囲")));
  expect(panel().getByText('"末尾"')).toBeTruthy();
  await act(async () => fireEvent.click(button("フィールドを表示")));
  expect(button("要素を表示").getAttribute("aria-disabled")).toBe("true");
  await act(async () => fireEvent.click(button("要素を表示")));
  expect(inspect.mock.calls).toEqual([[0], [24], [0, "fields"]]);
  unavailable.resolve({ kind: "unavailable" });
  await act(async () => {});
  await act(async () => fireEvent.click(button("もう一度読み取る")));
  expect(button("もう一度読み取る").getAttribute("aria-disabled")).toBe("true");
  await act(async () => fireEvent.click(button("もう一度読み取る")));
  expect(inspect.mock.calls.slice(3)).toEqual([[0, "fields"]]);
  fields.resolve({
    kind: "values",
    values: [
      { name: "size", value: "25", declaringType: "java.util.ArrayList" },
    ],
  });
  await act(async () => {});
  expect(panel().getByText("size")).toBeTruthy();
  expect(panel().queryByRole("button", { name: "次の範囲" })).toBeNull();
  await act(async () => fireEvent.click(button("要素を表示")));
  expect(panel().getByText('"要素 0"')).toBeTruthy();
  expect(panel().queryByText("size")).toBeNull();
  expect(inspect.mock.calls).toEqual([
    [0],
    [24],
    [0, "fields"],
    [0, "fields"],
    [0],
  ]);
});

it("空のリストを展開してもフィールドを開ける", async () => {
  vi.stubGlobal("grove", {
    invoke: async (method: string, ...args: unknown[]) => {
      if (method === "javaRunState") return pausedWithOrder;
      if (method === "inspectJavaRunValue")
        return args[5] === "fields"
          ? { kind: "values", values: [{ name: "size", value: "0" }] }
          : { kind: "values", listElements: true, values: [] };
      throw Error(`予期しない要求 ${method}`);
    },
  });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );
  await act(async () => {});
  await act(async () => fireEvent.click(button("order を展開")));
  expect(panel().getByText("要素がありません。")).toBeTruthy();
  expect(panel().queryByRole("button", { name: "次の範囲" })).toBeNull();
  await act(async () => fireEvent.click(button("フィールドを表示")));
  expect(panel().getByText("size")).toBeTruthy();
  expect(panel().getByText("0")).toBeTruthy();
});

it("変数の展開中に再開すると、前の停止の応答を表示しない", async () => {
  const late = deferred<unknown>();
  const move = deferred<boolean>();
  let state: JavaRunState = pausedWithOrder;
  vi.stubGlobal("grove", {
    invoke: async (method: string) => {
      if (method === "javaRunState") return state;
      if (method === "inspectJavaRunValue") return late.promise;
      if (method === "moveJavaRun") return move.promise;
      throw Error(`予期しない要求 ${method}`);
    },
  });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );
  await act(async () => {});
  await act(async () => fireEvent.click(button("order を展開")));
  expect(panel().getByText("値を読み取り中…")).toBeTruthy();
  await act(async () => fireEvent.click(button("再開")));
  late.resolve({
    kind: "values",
    listElements: true,
    values: [{ name: "古い数量", value: "999" }],
  });
  await act(async () => {});
  expect(panel().queryByText("古い数量")).toBeNull();
  expect(panel().queryByText("要素（停止時の内部状態）")).toBeNull();
  move.resolve(true);
  state = {
    ...pausedWithOrder,
    pause: { ...pausedWithOrder.pause, id: "new-pause" },
  };
  await readAgain();
  expect(button("order を展開").getAttribute("aria-expanded")).toBe("false");
  expect(panel().queryByText("古い数量")).toBeNull();
  expect(panel().queryByText("要素（停止時の内部状態）")).toBeNull();
});

it("フレームを選び直すと、以前のフレームの遅い応答と展開状態を表示しない", async () => {
  const late = deferred<unknown>();
  vi.stubGlobal("grove", {
    invoke: async (method: string) => {
      if (method === "javaRunState") return pausedWithOrder;
      if (method === "inspectJavaRunValue") return late.promise;
      throw Error(`予期しない要求 ${method}`);
    },
  });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );
  await act(async () => {});
  await act(async () => fireEvent.click(button("order を展開")));
  await act(async () => fireEvent.click(button(/Report.helper/)));
  late.resolve({
    kind: "values",
    values: [{ name: "古い数量", value: "999" }],
  });
  await act(async () => {});
  expect(panel().getByText("counter")).toBeTruthy();
  expect(panel().queryByText("古い数量")).toBeNull();
  await act(async () => fireEvent.click(button(/Report.main/)));
  expect(button("order を展開").getAttribute("aria-expanded")).toBe("false");
});

it("ページを移動しても同じ要素の循環を判別し、参照の上限を表示する", async () => {
  const inspect = vi.fn(async (offset: number) =>
    offset === 0
      ? {
          kind: "values",
          values: [{ name: "self", value: "Report @732", reference: 1 }],
          nextOffset: 24,
        }
      : {
          kind: "values",
          values: [
            { name: "[24]", value: "Report @999", referenceLimited: true },
          ],
          previousOffset: 0,
        },
  );
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "javaRunState") return pausedWithOrder;
      if (operation === "inspectJavaRunValue") return inspect(Number(args[4]));
      throw Error(`予期しない要求 ${operation}`);
    },
  });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );
  await act(async () => {});
  await act(async () => fireEvent.click(button("order を展開")));
  expect(panel().getByText("循環参照")).toBeTruthy();
  expect(panel().queryByRole("button", { name: "self を展開" })).toBeNull();
  const next = button("次の範囲");
  next.focus();
  await act(async () => fireEvent.click(next));
  expect(inspect.mock.calls).toEqual([[0], [24]]);
  expect(next.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(next);
  expect(panel().getByText("[24]")).toBeTruthy();
  expect(panel().getByText("表示できる参照数の上限に達しました")).toBeTruthy();
  await act(async () => fireEvent.click(button("前の範囲")));
  expect(inspect.mock.calls).toEqual([[0], [24], [0]]);
  expect(panel().getByText("self")).toBeTruthy();
});

it("応答の失敗と空の値を区別し、閉じて再び開くと読み直す", async () => {
  const inspect = vi
    .fn()
    .mockResolvedValueOnce({ kind: "busy" })
    .mockRejectedValueOnce(Error("IPC closed"))
    .mockResolvedValueOnce({ kind: "values", values: [] });
  vi.stubGlobal("grove", {
    invoke: async (operation: string) => {
      if (operation === "javaRunState") return pausedWithOrder;
      if (operation === "inspectJavaRunValue") return inspect();
      throw Error(`予期しない要求 ${operation}`);
    },
  });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );
  await act(async () => {});
  await act(async () => fireEvent.click(button("order を展開")));
  expect(panel().getByRole("alert").textContent).toMatch(/別の値を読み取り中/);
  await act(async () => fireEvent.click(button("order を折りたたむ")));
  await act(async () => fireEvent.click(button("order を展開")));
  expect(panel().getByRole("alert").textContent).toMatch(
    /値を取得できませんでした/,
  );
  await act(async () => fireEvent.click(button("order を折りたたむ")));
  await act(async () => fireEvent.click(button("order を展開")));
  expect(
    panel().getByText("表示できるフィールドや要素はありません。"),
  ).toBeTruthy();
  expect(inspect).toHaveBeenCalledTimes(3);
});

it.each(["再開", "停止"])(
  "%sの要求が失敗すると、展開した値とページ位置を維持する",
  async (action) => {
    const inspect = vi.fn(async (offset: number) =>
      offset === 0
        ? {
            kind: "values",
            values: [{ name: "[0]", value: "最初の値" }],
            nextOffset: 24,
          }
        : {
            kind: "values",
            values: [{ name: "[24]", value: "次の範囲の値" }],
            previousOffset: 0,
          },
    );
    const actionResult = deferred<boolean>();
    vi.stubGlobal("grove", {
      invoke: async (operation: string, ...args: unknown[]) => {
        if (operation === "javaRunState") return pausedWithOrder;
        if (operation === "inspectJavaRunValue")
          return inspect(Number(args[4]));
        if (operation === "moveJavaRun" || operation === "stopJavaRun")
          return actionResult.promise;
        throw Error(`予期しない要求 ${operation}`);
      },
    });
    render(
      <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
    );
    await act(async () => {});
    await act(async () => fireEvent.click(button("order を展開")));
    await act(async () => fireEvent.click(button("次の範囲")));
    expect(panel().getByText("次の範囲の値")).toBeTruthy();
    await act(async () => fireEvent.click(button(action)));
    expect(panel().queryByRole("region", { name: "ローカル変数" })).toBeNull();
    await act(async () => actionResult.resolve(false));
    expect(panel().getByRole("alert")).toBeTruthy();
    expect(button("order を折りたたむ").getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(panel().getByText("次の範囲の値")).toBeTruthy();
    expect(button("次の範囲").getAttribute("aria-disabled")).toBe("true");
    expect(inspect.mock.calls).toEqual([[0], [24]]);
  },
);

it("3ページ目の取得に失敗したときは同じ範囲を再試行でき、前の範囲にも戻れる", async () => {
  const inspect = vi
    .fn()
    .mockResolvedValueOnce({
      kind: "values",
      values: [{ name: "[0]", value: "first" }],
      nextOffset: 24,
    })
    .mockResolvedValueOnce({
      kind: "values",
      values: [{ name: "[24]", value: "second" }],
      nextOffset: 48,
    })
    .mockResolvedValueOnce({ kind: "unavailable" })
    .mockResolvedValueOnce({
      kind: "values",
      values: [{ name: "[48]", value: "third" }],
    })
    .mockResolvedValueOnce({
      kind: "values",
      values: [{ name: "[24]", value: "second" }],
      nextOffset: 48,
    })
    .mockResolvedValueOnce({ kind: "unavailable" })
    .mockResolvedValueOnce({
      kind: "values",
      values: [{ name: "[24]", value: "second" }],
      nextOffset: 48,
    });
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "javaRunState") return pausedWithOrder;
      if (operation === "inspectJavaRunValue") return inspect(args[4]);
      throw Error(`予期しない要求 ${operation}`);
    },
  });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );
  await act(async () => {});
  await act(async () => fireEvent.click(button("order を展開")));
  await act(async () => fireEvent.click(button("次の範囲")));
  await act(async () => fireEvent.click(button("次の範囲")));
  expect(panel().getByRole("alert")).toBeTruthy();
  expect(button("前の範囲").getAttribute("aria-disabled")).toBe("false");
  await act(async () => fireEvent.click(button("もう一度読み取る")));
  expect(panel().getByText("third")).toBeTruthy();
  await act(async () => fireEvent.click(button("前の範囲")));
  await act(async () => fireEvent.click(button("次の範囲")));
  expect(panel().getByRole("alert")).toBeTruthy();
  await act(async () => fireEvent.click(button("前の範囲")));
  expect(panel().getByText("second")).toBeTruthy();
  expect(inspect.mock.calls).toEqual([[0], [24], [48], [48], [24], [48], [24]]);
});

it("12段展開すると、それより深い参照は表示だけに留める", async () => {
  const inspect = vi.fn(async (reference: number) => ({
    kind: "values",
    values: [
      { name: `level${reference}`, value: "Report", reference: reference + 1 },
    ],
  }));
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "javaRunState") return pausedWithOrder;
      if (operation === "inspectJavaRunValue") return inspect(Number(args[3]));
      throw Error(`予期しない要求 ${operation}`);
    },
  });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );
  await act(async () => {});
  await act(async () => fireEvent.click(button("order を展開")));
  for (let depth = 1; depth < 12; depth++)
    await act(async () => fireEvent.click(button(`level${depth} を展開`)));
  expect(inspect).toHaveBeenCalledTimes(12);
  expect(panel().getByText("level12")).toBeTruthy();
  expect(panel().getByText("展開できる深さの上限に達しました")).toBeTruthy();
  expect(panel().queryByRole("button", { name: "level12 を展開" })).toBeNull();
});

it("JVM の再開確認が届いてから実行中と表示する", async () => {
  let state: JavaRunState = pausedWithOrder;
  vi.stubGlobal("grove", {
    invoke: async (operation: string) => {
      if (operation === "javaRunState") return state;
      if (operation === "moveJavaRun") {
        state = { ...initial, mode: "debug", resuming: true };
        return true;
      }
      throw Error(`予期しない要求 ${operation}`);
    },
  });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );
  await act(async () => {});
  await act(async () => fireEvent.click(button("再開")));
  await readAgain();
  expect(panel().getByText("再開処理中")).toBeTruthy();
  expect(panel().queryByRole("region", { name: "ローカル変数" })).toBeNull();
  state = { ...initial, mode: "debug" };
  await readAgain();
  expect(panel().getByText("実行中")).toBeTruthy();
});

it("Enter で再試行すると読み取り中と失敗時にボタンへ留まり、成功時も選択位置を保つ", async () => {
  vi.useRealTimers();
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  const third = deferred<unknown>();
  const failure = { kind: "unavailable" };
  const success = {
    kind: "values",
    values: [{ name: "quantity", value: "42" }],
  };
  const inspect = vi
    .fn()
    .mockResolvedValueOnce(failure)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockResolvedValueOnce(failure)
    .mockReturnValueOnce(third.promise);
  vi.stubGlobal("grove", {
    invoke: async (operation: string) => {
      if (operation === "javaRunState") return pausedWithOrder;
      if (operation === "inspectJavaRunValue") return inspect();
      throw Error(`予期しない要求 ${operation}`);
    },
  });
  const user = userEvent.setup();
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );
  await act(async () => {});
  await act(async () => fireEvent.click(button("order を展開")));

  const retry = button("もう一度読み取る");
  retry.focus();
  await user.keyboard("{Enter}");
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  await act(async () => first.resolve(failure));
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-disabled")).toBe("false");

  await user.keyboard("{Enter}");
  const collapse = button("order を折りたたむ");
  await act(async () => second.resolve(success));
  expect(document.activeElement).toBe(collapse);
  expect(panel().getByText("quantity")).toBeTruthy();
  await act(async () => fireEvent.click(collapse));
  await act(async () => fireEvent.click(button("order を展開")));

  button("もう一度読み取る").focus();
  await user.keyboard("{Enter}");
  const resume = button("再開");
  const returnedToExpander = vi.fn();
  button("order を折りたたむ").addEventListener("focus", returnedToExpander);
  resume.focus();
  await act(async () => third.resolve(success));
  expect(document.activeElement).toBe(resume);
  expect(returnedToExpander).not.toHaveBeenCalled();
});

it("宣言元の長い名前を持つ同名フィールドを読み上げ名で区別する", async () => {
  const qualified = "p".repeat(217);
  const child = `${qualified}…p.Example [#117]`;
  const parent = `${qualified}…p.Parent [#121]`;
  const inspect = vi.fn(async (reference: number) => ({
    kind: "values",
    values:
      reference === 1
        ? [
            {
              name: "value",
              value: "java.lang.Object @422",
              reference: 2,
              declaringType: child,
            },
            {
              name: "value",
              value: "java.lang.Object @424",
              reference: 3,
              declaringType: parent,
            },
          ]
        : [],
  }));
  vi.stubGlobal("grove", {
    invoke: async (operation: string, ...args: unknown[]) => {
      if (operation === "javaRunState") return pausedWithOrder;
      if (operation === "inspectJavaRunValue") return inspect(Number(args[3]));
      throw Error(`予期しない要求 ${operation}`);
    },
  });
  render(
    <JavaRunPanel session={session} revision={0} openLocation={vi.fn()} />,
  );
  await act(async () => {});
  await act(async () => fireEvent.click(button("order を展開")));
  expect(button(`value (${child}) を展開`)).toBeTruthy();
  await act(async () => fireEvent.click(button(`value (${parent}) を展開`)));
  expect(inspect.mock.calls).toEqual([[1], [3]]);
});
