// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type {
  NodeProperties,
  NodeRunState,
  NodeVariable,
} from "../../../src/modules/nodeRun/contract.ts";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import { deferred } from "../../../test/deferred.ts";
import { NodeRunPanel } from "./NodeRunPanel.tsx";

const session = "orders-session";
const path = "orders.mjs";
const location: WorktreeLocation = {
  session,
  path,
  line: 18,
  version: "a".repeat(64),
};
const frame = {
  functionName: "calculateTotal",
  label: path,
  line: 18,
  location,
};

function debugState(overrides: Partial<NodeRunState> = {}): NodeRunState {
  return {
    id: "debug-run",
    path,
    mode: "debug",
    phase: "paused",
    stdout: "",
    stderr: "",
    clipped: false,
    pause: { id: "pause-1", frames: [frame] },
    ...overrides,
  };
}

const stack = () =>
  within(screen.getByRole("region", { name: "コールスタック" }));
const variables = () => within(screen.getByRole("region", { name: "変数" }));
const openLocation = async () => true;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("操作待ちの古い停止位置から遅れてエラーが返っても、新しい停止位置でステップ操作を続けられる", async () => {
  const user = userEvent.setup();
  const oldMove = deferred<boolean>();
  let current = debugState();
  const move = vi
    .fn()
    .mockReturnValueOnce(oldMove.promise)
    .mockRejectedValueOnce(new Error("rejected"))
    .mockResolvedValue(true);
  const invoke = vi.fn((method: string, ...args: unknown[]) => {
    if (method === "moveNodeRun") return move(...args);
    if (method === "inspectNodeFrame") return Promise.resolve([]);
    return Promise.resolve(current);
  });
  vi.stubGlobal("grove", { invoke });
  render(
    <NodeRunPanel
      session={session}
      launch={{ started: current }}
      openLocation={openLocation}
    />,
  );
  await user.click(screen.getByRole("button", { name: "ステップイン" }));
  await user.click(screen.getByRole("button", { name: "ステップイン" }));
  expect(move.mock.calls).toEqual([
    [session, current.id, "pause-1", "stepInto"],
  ]);
  expect(screen.queryByRole("region", { name: "コールスタック" })).toBeNull();

  current = debugState({
    pause: {
      id: "pause-2",
      reason: "exception",
      frames: [
        { functionName: "v8Internal", label: "node:internal", line: 2 },
        frame,
      ],
    },
  });
  expect(await screen.findByText("例外で停止")).toBeTruthy();
  expect(
    stack().getByRole("button", { name: /calculateTotal/, pressed: true }),
  ).toBeTruthy();
  await act(async () => oldMove.resolve(false));
  expect(screen.queryByRole("alert")).toBeNull();

  await user.click(screen.getByRole("button", { name: "ステップアウト" }));
  expect(screen.getByRole("alert").textContent).toBe(
    "現在の停止位置に操作を送れませんでした。",
  );
  await user.click(screen.getByRole("button", { name: "ステップアウト" }));
  expect(move.mock.calls.slice(1)).toEqual([
    [session, current.id, "pause-2", "stepOut"],
    [session, current.id, "pause-2", "stepOut"],
  ]);
  expect(screen.queryByRole("alert")).toBeNull();

  current = debugState({
    phase: "finished",
    pause: undefined,
    exitCode: 1,
    stderr: "注文を読み込めません",
  });
  expect(await screen.findByText("終了コード 1")).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "標準エラー" })).getByText(
      "注文を読み込めません",
    ),
  ).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "実行結果を閉じる" }));
  expect(screen.queryByRole("region", { name: "Node.js の実行" })).toBeNull();
});

it("変数を閉じてすぐ展開し直しても、閉じたときに残っていた応答が新しい表示を上書きしない", async () => {
  const user = userEvent.setup();
  const oldProperties = deferred<NodeProperties>();
  const currentProperties: NodeProperties = {
    properties: [
      { name: "reference", handle: "row-object", value: "Object" },
      { name: "stack", value: "", unavailable: "lazyStack" },
      { name: "constructor", value: "", unavailable: "referenceLimit" },
      { name: "total", value: "—", unavailable: "accessor" },
      { name: "proxy", value: "Proxy", unavailable: "proxy" },
      { name: "shared", value: "Uint8Array(1)", unavailable: "growableBuffer" },
      { name: "huge", value: "Array(1025)", unavailable: "indexedLimit" },
      { name: "pending", value: "—", unavailable: "unreadable" },
      { name: "state", value: "confirmed" },
    ],
    truncated: true,
  };
  const inspect = vi
    .fn()
    .mockReturnValueOnce(oldProperties.promise)
    .mockResolvedValueOnce({
      properties: [],
      truncated: false,
      unavailable: "readFailed",
    })
    .mockRejectedValueOnce(Error("connection lost"))
    .mockResolvedValue(currentProperties);
  const results: NodeVariable[] = [
    { name: "row", handle: "row-object", value: "Object", scope: "local" },
    { name: " ", value: "unnamed", scope: "block" },
  ];
  const run = debugState();
  vi.stubGlobal("grove", {
    invoke: (method: string, ...args: unknown[]) => {
      if (method === "inspectNodeValue") return inspect(...args);
      if (method === "inspectNodeFrame") return Promise.resolve(results);
      return Promise.resolve(run);
    },
  });
  render(<NodeRunPanel session={session} openLocation={openLocation} />);

  const expand = () => variables().getByRole("button", { name: "row を展開" });
  const collapse = () =>
    variables().getByRole("button", { name: "row を折りたたむ" });
  await user.click(await screen.findByRole("button", { name: "row を展開" }));
  expect(variables().getByText("値を確認中…")).toBeTruthy();
  await user.click(collapse());
  await user.click(expand());
  expect(variables().getByRole("alert").textContent).toMatch(
    /閉じてから再度展開してください/,
  );
  await act(async () =>
    oldProperties.resolve({
      properties: [{ name: "old", value: "stale response" }],
      truncated: false,
    }),
  );
  expect(variables().queryByText("stale response")).toBeNull();

  await user.click(collapse());
  await user.click(expand());
  expect(variables().getByRole("alert").textContent).toMatch(
    /閉じてから再度展開してください/,
  );
  await user.click(collapse());
  await user.click(expand());
  expect(inspect.mock.calls).toEqual([
    [session, run.id, "pause-1", 0, "row-object"],
    [session, run.id, "pause-1", 0, "row-object"],
    [session, run.id, "pause-1", 0, "row-object"],
    [session, run.id, "pause-1", 0, "row-object"],
  ]);
  expect(variables().getByText("confirmed")).toBeTruthy();
  expect(variables().getByText('" "')).toBeTruthy();
  expect(variables().getByText("循環参照")).toBeTruthy();
  expect(
    variables().queryByRole("button", { name: "reference を展開" }),
  ).toBeNull();
  expect(variables().getByText("先頭 9 件を表示しています")).toBeTruthy();
  expect(variables().getByText("スタックの値は取得しません")).toBeTruthy();
  expect(
    variables().getByText("表示できる参照数の上限に達しました"),
  ).toBeTruthy();
  for (const [reason, property] of [
    ["アクセサー", "total"],
    ["展開できません", "proxy"],
    ["拡張可能な共有バッファー", "shared"],
    ["要素数が上限を超えています", "huge"],
    ["値を取得できません", "pending"],
  ]) {
    expect(variables().getByText(reason!).closest("li")?.textContent).toContain(
      property,
    );
    expect(
      variables().queryByRole("button", { name: `${property} を展開` }),
    ).toBeNull();
  }
});

it("変数を読めなかったフレームから切り替え、空の値を確認して深い展開の上限で止まる", async () => {
  const user = userEvent.setup();
  const run = debugState({
    pause: {
      id: "nested-values",
      frames: [frame, { functionName: "entry", label: path, line: 25 }],
    },
  });
  const inspect = vi.fn(async (handle: string): Promise<NodeProperties> => {
    if (handle === "empty") return { properties: [], truncated: false };
    const level = Number(handle) + 1;
    return {
      properties: [
        { name: `level ${level}`, value: "Object", handle: String(level) },
      ],
      truncated: false,
    };
  });
  const readFrame = vi.fn(async (index: number): Promise<NodeVariable[]> => {
    if (index === 0) throw Error("frame unavailable");
    return [
      { name: "empty", value: "Object", scope: "local", handle: "empty" },
      { name: "level 0", value: "Object", scope: "local", handle: "0" },
    ];
  });
  vi.stubGlobal("grove", {
    invoke: (
      method: string,
      _session: string,
      _run: string,
      _pause: string,
      index: number,
      handle: string,
    ) => {
      if (method === "inspectNodeFrame") return readFrame(index);
      if (method === "inspectNodeValue") return inspect(handle);
      return Promise.resolve(run);
    },
  });
  render(<NodeRunPanel session={session} openLocation={openLocation} />);

  expect((await screen.findByRole("alert")).textContent).toBe(
    "変数を取得できませんでした。",
  );
  await user.click(stack().getByRole("button", { name: /entry/ }));
  await user.click(
    await variables().findByRole("button", { name: "empty を展開" }),
  );
  expect(
    await variables().findByText("自身のプロパティはありません"),
  ).toBeTruthy();
  expect(variables().queryByRole("alert")).toBeNull();

  for (let level = 0; level < 12; level++) {
    await user.click(
      await variables().findByRole("button", { name: `level ${level} を展開` }),
    );
  }
  expect(
    await variables().findByText("展開できる深さの上限に達しました"),
  ).toBeTruthy();
  expect(
    variables().queryByRole("button", { name: "level 12 を展開" }),
  ).toBeNull();
  expect(inspect).not.toHaveBeenCalledWith("12");
});

it("新しい実行を開いた後に前の停止要求が失敗しても、新しい実行の結果を表示する", async () => {
  const user = userEvent.setup();
  const pendingStop = deferred<undefined>();
  let current = debugState({ phase: "running", pause: undefined });
  const invoke = vi.fn((method: string) =>
    method === "stopNodeRun"
      ? pendingStop.promise.then(() => {
          throw Error("stop reply rejected");
        })
      : Promise.resolve(current),
  );
  vi.stubGlobal("grove", { invoke });
  const view = render(
    <NodeRunPanel
      session={session}
      launch={{ started: current }}
      openLocation={openLocation}
    />,
  );
  await user.click(screen.getByRole("button", { name: "停止" }));
  expect(invoke).toHaveBeenCalledWith("stopNodeRun", session, "debug-run");
  current = debugState({
    id: "latest-run",
    path: "latest.mjs",
    phase: "finished",
    pause: undefined,
    exitSignal: "SIGTERM",
  });
  await act(async () =>
    view.rerender(
      <NodeRunPanel
        session={session}
        launch={{ started: current }}
        openLocation={openLocation}
      />,
    ),
  );
  await act(async () => pendingStop.resolve(undefined));
  expect(screen.getByText("latest.mjs")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("終了 SIGTERM");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("CPU 計測で別のフレームを続けて開くと、古い移動の失敗で新しい位置の表示を妨げない", async () => {
  const user = userEvent.setup();
  const abandoned = deferred<boolean>();
  const latest = { ...location, line: 25 };
  const navigate = vi
    .fn()
    .mockReturnValueOnce(abandoned.promise)
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(Error("saved version changed"))
    .mockResolvedValueOnce(true);
  let current = debugState({
    id: "profile-run",
    mode: "cpu",
    phase: "finished",
    pause: undefined,
    exitCode: 0,
    cpuProfile: {
      kind: "ready",
      totalSamples: 2000,
      frames: [
        {
          functionName: "calculateTotal",
          label: path,
          line: location.line,
          samples: 800,
          location,
        },
        {
          functionName: "writeReport",
          label: path,
          line: latest.line,
          samples: 400,
          location: latest,
        },
        { functionName: "(idle)", label: "", line: 0, samples: 400 },
        { functionName: "(program)", label: "", line: 0, samples: 300 },
        {
          functionName: "(garbage collector)",
          label: "",
          line: 0,
          samples: 50,
        },
        { functionName: "", label: "node:internal", line: 0, samples: 50 },
      ],
    },
  });
  vi.stubGlobal("grove", { invoke: () => Promise.resolve(current) });
  const view = render(
    <NodeRunPanel
      session={session}
      launch={{ started: current }}
      openLocation={navigate}
    />,
  );
  const profile = within(screen.getByRole("region", { name: "CPU 計測結果" }));
  expect(
    profile.getByText(/待機を含むメインスレッドの全 2,000 サンプル/),
  ).toBeTruthy();
  expect(
    within(profile.getByRole("row", { name: /calculateTotal/ })).getByRole(
      "cell",
      { name: "40%" },
    ),
  ).toBeTruthy();
  for (const row of [
    "待機",
    "プログラム",
    "ガベージコレクション",
    "名前なし",
  ]) {
    expect(
      within(profile.getByRole("row", { name: new RegExp(row) })).queryByRole(
        "button",
      ),
    ).toBeNull();
  }
  await user.click(profile.getByRole("button", { name: "calculateTotal" }));
  await user.click(profile.getByRole("button", { name: "writeReport" }));
  expect(navigate).toHaveBeenLastCalledWith(latest, expect.any(AbortSignal));
  expect(navigate.mock.calls[0][1].aborted).toBe(true);
  await act(async () => abandoned.resolve(false));
  expect(profile.queryByRole("alert")).toBeNull();

  await user.click(profile.getByRole("button", { name: "writeReport" }));
  expect((await profile.findByRole("alert")).textContent).toMatch(
    /保存した版を確認/,
  );
  await user.click(profile.getByRole("button", { name: "calculateTotal" }));
  expect(navigate).toHaveBeenLastCalledWith(location, expect.any(AbortSignal));
  expect(profile.queryByRole("alert")).toBeNull();

  current = debugState({
    id: "profile-without-samples",
    mode: "cpu",
    phase: "finished",
    pause: undefined,
    exitCode: 1,
    cpuProfile: { kind: "unavailable" },
  });
  await act(async () =>
    view.rerender(
      <NodeRunPanel
        session={session}
        launch={{ started: current }}
        openLocation={navigate}
      />,
    ),
  );
  expect(screen.getByText(/CPU サンプルを取得できませんでした/)).toBeTruthy();
  expect(screen.queryByRole("table", { name: "上位フレーム" })).toBeNull();
});

it("開始直後に実行状態を読めなくても再取得し、停止点と出力を表示する", async () => {
  const user = userEvent.setup();
  const retry = deferred<NodeRunState>();
  const running = debugState({ phase: "starting", pause: undefined });
  let current = running;
  const readState = vi
    .fn()
    .mockRejectedValueOnce(Error("connection lost"))
    .mockReturnValueOnce(retry.promise)
    .mockImplementation(async () => current);
  const invoke = vi.fn((method: string) => {
    if (method === "nodeRunState") return readState();
    if (method === "inspectNodeFrame") return Promise.resolve([]);
    return Promise.resolve(undefined);
  });
  vi.stubGlobal("grove", { invoke });
  render(
    <NodeRunPanel
      session={session}
      launch={{ started: running }}
      openLocation={openLocation}
    />,
  );
  expect(screen.getByRole("status").textContent).toBe("起動中");
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /再取得しています/,
  );
  const step = screen.getByRole("button", { name: "ステップオーバー" });
  expect(step.getAttribute("aria-disabled")).toBe("true");
  await user.click(step);
  expect(invoke.mock.calls.flat()).not.toContain("moveNodeRun");

  current = debugState({
    pause: { id: "top-level", frames: [{ ...frame, functionName: "" }] },
    breakpoints: [
      { line: 18, bound: true },
      { line: 20, bound: false },
    ],
    clipped: true,
    stdout: "最後の行",
  });
  await act(async () => retry.resolve(current));
  expect(
    await screen.findByRole("button", { name: /トップレベル/, pressed: true }),
  ).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  const breakpoints = within(screen.getByRole("region", { name: "停止点" }));
  expect(breakpoints.getByText("18 行")).toBeTruthy();
  expect(breakpoints.getByText("20 行には停止できません")).toBeTruthy();
  expect(screen.getByText("出力の末尾を表示しています。")).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "標準出力" })).getByText(
      "最後の行",
    ),
  ).toBeTruthy();

  current = { ...current, phase: "stopping", pause: undefined, stopped: true };
  expect(await screen.findByText("停止処理中")).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "停止" }).disabled,
  ).toBe(true);
  current = { ...current, phase: "finished", exitSignal: "SIGKILL" };
  expect(await screen.findByText("停止しました")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "ステップオーバー" })).toBeNull();
});

it.each([
  ["inspector", /Inspector と通信できなかった/],
  [
    "exceptionSettings",
    /例外停止を設定できなかったため、スクリプトを開始せずに/,
  ],
  ["sourceChanged", /読み込まれた内容が一致しなかったため停止/],
] as const)(
  "デバッグが %s で終了したら詳細を表示し、終了結果を閉じられる",
  async (error, detail) => {
    const user = userEvent.setup();
    const run = debugState({ phase: "finished", pause: undefined, error });
    vi.stubGlobal("grove", { invoke: () => Promise.resolve(run) });
    render(
      <NodeRunPanel
        session={session}
        launch={{ started: run }}
        openLocation={openLocation}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("実行できませんでした");
    expect(screen.getByRole("alert").textContent).toMatch(detail);
    expect(screen.queryByRole("button", { name: "再開" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "実行結果を閉じる" }));
    expect(screen.queryByRole("region", { name: "Node.js の実行" })).toBeNull();
  },
);

it("変数を読めない内部フレームで停止しても、検証済みの呼び出し元を開いて再開できる", async () => {
  const user = userEvent.setup();
  const navigate = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(Error("location request lost"));
  const run = debugState({
    pause: {
      id: "pause-promise",
      reason: "promiseRejection",
      frames: [
        {
          functionName: "asyncInternal",
          label: "node:internal",
          line: 54,
          valuesUnavailable: "otherContext",
        },
        { ...frame, valuesUnavailable: "readerUnavailable" },
      ],
    },
  });
  const invoke = vi.fn((method: string) => {
    if (method === "inspectNodeFrame") return Promise.resolve(undefined);
    if (method === "moveNodeRun") return Promise.resolve(true);
    return Promise.resolve(run);
  });
  vi.stubGlobal("grove", { invoke });
  render(
    <NodeRunPanel
      session={session}
      launch={{ started: run }}
      openLocation={navigate}
    />,
  );
  expect(screen.getByText("Promise の拒否で停止")).toBeTruthy();
  const openSelected = () =>
    stack().getByRole("button", { name: "選択位置を開く" });
  await user.click(stack().getByRole("button", { name: /asyncInternal/ }));
  expect(stack().queryByRole("button", { name: "選択位置を開く" })).toBeNull();
  expect(
    variables().getByText(/別の JavaScript 実行コンテキスト/),
  ).toBeTruthy();
  await user.click(stack().getByRole("button", { name: /calculateTotal/ }));
  expect(
    variables().getByText(/変数の読み取りを開始できませんでした/),
  ).toBeTruthy();
  await user.click(openSelected());
  expect(navigate).toHaveBeenCalledWith(location, expect.any(AbortSignal));
  await user.click(openSelected());
  expect(screen.getByRole("alert").textContent).toMatch(
    /実行時の位置を開けませんでした/,
  );
  await user.click(screen.getByRole("button", { name: "再開" }));
  expect(invoke).toHaveBeenCalledWith(
    "moveNodeRun",
    session,
    run.id,
    "pause-promise",
    "resume",
  );
});

it("CPU サンプルの破棄を送れなかった場合は再試行でき、受理された後は繰り返し要求できない", async () => {
  const user = userEvent.setup();
  let current = debugState({
    mode: "cpu",
    phase: "stopping",
    pause: undefined,
  });
  const stop = vi
    .fn()
    .mockRejectedValueOnce(Error("connection lost"))
    .mockImplementationOnce(async () => {
      current = { ...current, cpuProfileDiscardRequested: true };
    });
  vi.stubGlobal("grove", {
    invoke: (method: string, ...args: unknown[]) =>
      method === "stopNodeRun" ? stop(...args) : Promise.resolve(current),
  });
  render(
    <NodeRunPanel
      session={session}
      launch={{ started: current }}
      openLocation={openLocation}
    />,
  );
  const discard = () => screen.getByRole("button", { name: "計測結果を破棄" });
  expect(screen.getByRole("status").textContent).toBe("計測結果を読み込み中");
  await user.click(discard());
  expect(screen.getByRole("alert").textContent).toBe(
    "停止要求を送れませんでした。",
  );
  expect((discard() as HTMLButtonElement).disabled).toBe(false);

  await user.click(discard());
  expect(await screen.findByText("計測結果を破棄中")).toBeTruthy();
  expect((discard() as HTMLButtonElement).disabled).toBe(true);
  await user.click(discard());
  expect(stop.mock.calls).toEqual([
    [session, current.id],
    [session, current.id],
  ]);
  expect(screen.queryByRole("alert")).toBeNull();

  current = {
    ...current,
    phase: "finished",
    cpuProfile: { kind: "discarded" },
  };
  expect(
    await screen.findByText("この実行のサンプルを破棄しました。"),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "計測結果を破棄" })).toBeNull();
});

it.each([
  [
    "signal",
    "停止を再試行",
    "プロセスグループの終了を確認できませんでした。",
    undefined,
    "停止しました",
  ],
  [
    "confirmation",
    "終了を再確認",
    "起動したプロセスは終了しました。子プロセスの終了を確認できませんでした。",
    29,
    "終了コード 29",
  ],
] as const)(
  "シェルの停止失敗 %s の状態に応じて操作を切り替え、終了結果を表示する",
  async (stopFailed, action, explanation, exitCode, result) => {
    const user = userEvent.setup();
    let state: NodeRunState = {
      id: "shell-run",
      path: "report.sh",
      mode: "run",
      interpreter: "sh",
      phase: "stopping",
      stopped: stopFailed === "signal",
      stopFailed,
      stdout: "途中まで処理しました\n",
      stderr: "",
      clipped: false,
    };
    const invoke = vi.fn().mockImplementation((operation: string) => {
      if (operation === "stopNodeRun") {
        state = {
          ...state,
          stopFailed: undefined,
          exitCode,
          phase: "finished",
        };
        return Promise.resolve();
      }
      return Promise.resolve(state);
    });
    vi.stubGlobal("grove", { invoke });
    render(
      <NodeRunPanel
        session={session}
        launch={{ started: state }}
        openLocation={openLocation}
      />,
    );
    const panel = within(
      screen.getByRole("region", { name: "シェルスクリプトの実行" }),
    );
    expect(panel.getByRole("alert").textContent).toBe(explanation);
    await user.click(panel.getByRole("button", { name: action }));
    expect(invoke).toHaveBeenCalledWith("stopNodeRun", session, "shell-run");
    await panel.findByText(result);
    expect(panel.queryByRole("alert")).toBeNull();
    expect(panel.getByText("途中まで処理しました")).toBeDefined();
  },
);

it("Groovy の途中出力を残し、Groovy の実行に失敗したことを表示する", async () => {
  const state: NodeRunState = {
    id: "groovy-run",
    path: "集計.groovy",
    mode: "run",
    interpreter: "groovy",
    phase: "finished",
    stdout: "1件処理しました\n",
    stderr: "",
    clipped: false,
    error: "failed",
  };
  vi.stubGlobal("grove", { invoke: vi.fn().mockResolvedValue(state) });
  render(
    <NodeRunPanel
      session={session}
      launch={{ started: state }}
      openLocation={openLocation}
    />,
  );
  const panel = within(
    screen.getByRole("region", { name: "Groovy スクリプトの実行" }),
  );
  expect(panel.getByText("Groovy", { exact: true })).toBeDefined();
  expect(panel.getByText("1件処理しました")).toBeDefined();
  expect(panel.getByRole("alert").textContent).toBe(
    "Groovy スクリプトの実行に失敗しました。",
  );
});
