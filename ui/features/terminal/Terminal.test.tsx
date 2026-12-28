// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import Shell from "./Terminal.tsx";

const terminalWrites = vi.hoisted(() => ({
  write: vi.fn((_text: string, parsed?: () => void) => parsed?.()),
  writeln: vi.fn(),
  onData: vi.fn<(receive: (data: string) => void) => void>(),
  dispose: vi.fn(),
  size: { cols: 80, rows: 24 },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    static strings = {};
    get cols() {
      return terminalWrites.size.cols;
    }
    get rows() {
      return terminalWrites.size.rows;
    }
    write = terminalWrites.write;
    writeln = terminalWrites.writeln;
    open() {}
    loadAddon() {}
    focus() {}
    onData = terminalWrites.onData;
    dispose = terminalWrites.dispose;
  },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  terminalWrites.size = { cols: 80, rows: 24 };
});

function openShell(invoke: Window["grove"]["invoke"], session = "session") {
  let resize!: () => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  let receive!: Parameters<Window["grove"]["on"]>[0];
  const unsubscribe = vi.fn();
  vi.stubGlobal("grove", {
    invoke,
    on(callback: typeof receive) {
      receive = callback;
      return unsubscribe;
    },
  });
  const view = render(<Shell id={session} />);
  const pane = screen.getByRole("region", { name: "ターミナル" });
  let width = 800;
  Object.defineProperties(pane, {
    clientWidth: { get: () => width },
    clientHeight: { value: 200 },
  });
  return {
    view,
    resize,
    receive,
    unsubscribe,
    setWidth(next: number) {
      width = next;
      resize();
    },
    type: (text: string) => terminalWrites.onData.mock.calls[0][0](text),
  };
}

it.each([true, false])(
  "端末の解析完了通知が失われて停止しても開き直せる（表示中＝%s）",
  async (visible) => {
    const invoke = vi.fn(async (key: string, ..._args: unknown[]) => {
      if (key === "terminalDrained") throw Error("IPC unavailable");
    });
    const { resize, receive, setWidth } = openShell(invoke);
    resize();
    await Promise.resolve();
    const firstConsumer = invoke.mock.calls[0]?.[5];
    expect(firstConsumer).toBeTruthy();
    if (!visible) setWidth(0);
    receive("session", "pending output", "token");
    await Promise.resolve();
    expect(terminalWrites.writeln).toHaveBeenCalledTimes(visible ? 1 : 0);
    if (visible) setWidth(0);
    setWidth(800);
    const nextAttach = invoke.mock.calls.at(-1);
    expect(nextAttach?.[0]).toBe("terminal");
    expect(nextAttach?.[5]).not.toEqual(firstConsumer);
  },
);

it("端末が接続されるまでの入力を同じセッションへ順に送り、待機中のサイズ変更を反映する", async () => {
  const attaching = deferred<unknown>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockReturnValueOnce(attaching.promise)
    .mockResolvedValue(undefined);
  const terminal = openShell(invoke, "orders");
  terminal.resize();
  terminal.type("echo ");
  terminal.type("注文\r");
  terminalWrites.size = { cols: 70, rows: 20 };
  terminal.resize();
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "terminal",
    "orders",
    80,
    24,
    false,
    expect.any(String),
  );
  attaching.resolve(undefined);
  await waitFor(() =>
    expect(invoke.mock.calls.slice(1)).toEqual([
      ["input", "orders", "echo 注文\r"],
      ["terminal", "orders", 70, 20, true],
    ]),
  );
  terminal.type("pwd\r");
  expect(invoke).toHaveBeenLastCalledWith("input", "orders", "pwd\r");
  terminal.receive("another", "他の作業先の出力", "wrong");
  terminal.receive("orders");
  terminal.receive("orders", "受信した出力");
  terminal.receive("orders", "受信確認が必要な出力", "drain-3");
  expect(terminalWrites.write.mock.calls).toEqual([
    ["受信した出力"],
    ["受信確認が必要な出力", expect.any(Function)],
  ]);
  expect(invoke).toHaveBeenLastCalledWith(
    "terminalDrained",
    "orders",
    "drain-3",
  );
});

it("接続を待つ入力が上限を超えたら後続の端末に流さず、開き直して新しい入力だけを送る", async () => {
  const attaching = deferred<unknown>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockReturnValueOnce(attaching.promise)
    .mockResolvedValue(undefined);
  const terminal = openShell(invoke);
  terminal.resize();
  terminal.type("x".repeat(1_048_576));
  expect(terminalWrites.writeln).not.toHaveBeenCalled();
  terminal.type("\r");
  expect(terminalWrites.writeln).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("入力が長すぎます。"),
  );
  attaching.resolve(undefined);
  await attaching.promise;
  terminal.type("echo 古いコマンド\r");
  expect(
    invoke.mock.calls.filter(([operation]) => operation === "input"),
  ).toEqual([]);
  terminal.setWidth(0);
  terminal.setWidth(800);
  terminal.type("echo 新しいコマンド\r");
  await waitFor(() =>
    expect(
      invoke.mock.calls.filter(([operation]) => operation === "input"),
    ).toEqual([["input", "session", "echo 新しいコマンド\r"]]),
  );
});

it("接続中に端末を隠して開き直すと、前の接続を待っていた打鍵だけを破棄する", async () => {
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockResolvedValue(undefined);
  const terminal = openShell(invoke);
  terminal.resize();
  terminal.type("開く前の入力");
  terminal.setWidth(0);
  terminal.setWidth(800);
  terminal.type("開き直した後の入力");
  first.resolve(undefined);
  await first.promise;
  expect(invoke.mock.calls.map(([operation]) => operation)).toEqual([
    "terminal",
    "terminal",
  ]);
  second.resolve(undefined);
  await waitFor(() =>
    expect(invoke.mock.calls.slice(2)).toEqual([
      ["input", "session", "開き直した後の入力"],
    ]),
  );
});

it("表示中に入力を送れなければ制御文字を含まないエラーを表示し、閉じた端末の受信確認は送らない", async () => {
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(Error("接続\u001bを失いました"));
  const terminal = openShell(invoke);
  terminal.resize();
  await Promise.resolve();
  terminal.type("pwd\r");
  await waitFor(() =>
    expect(terminalWrites.writeln).toHaveBeenCalledExactlyOnceWith(
      "\r\n入力を送信できません。ターミナルを開き直してください。 Error: 接続 を失いました",
    ),
  );
  const afterWrite = vi
    .spyOn(terminalWrites, "write")
    .mockImplementationOnce(() => {});
  terminal.receive("session", "表示待ち", "closing");
  terminal.view.unmount();
  afterWrite.mock.lastCall?.[1]?.();
  expect(invoke.mock.calls.map(([key]) => key)).toEqual(["terminal", "input"]);
  expect(terminal.unsubscribe).toHaveBeenCalledOnce();
  expect(terminalWrites.dispose).toHaveBeenCalledOnce();
  afterWrite.mockRestore();
});

it("接続後に端末サイズの変更が失敗したら入力を止め、開き直して送信できる", async () => {
  const invoke = vi.fn<Window["grove"]["invoke"]>();
  invoke
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(Error("端末のサイズを変更できません"))
    .mockResolvedValue(undefined);
  const terminal = openShell(invoke);
  terminal.resize();
  await Promise.resolve();
  terminalWrites.size = { cols: 72, rows: 21 };
  terminal.resize();
  await waitFor(() =>
    expect(terminalWrites.writeln).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("端末のサイズを変更できません"),
    ),
  );
  expect(invoke).toHaveBeenLastCalledWith("terminal", "session", 72, 21, true);
  terminal.type("古い端末への入力");
  terminal.setWidth(0);
  terminal.setWidth(800);
  terminal.type("新しい接続への入力");
  await waitFor(() =>
    expect(
      invoke.mock.calls.filter(([operation]) => operation === "input"),
    ).toEqual([["input", "session", "新しい接続への入力"]]),
  );
});
