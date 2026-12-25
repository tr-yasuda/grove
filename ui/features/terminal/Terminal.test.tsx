// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Shell from "./Terminal.tsx";

const terminalWrites = vi.hoisted(() => ({
  write: vi.fn((_text: string, parsed?: () => void) => parsed?.()),
  writeln: vi.fn(),
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    static strings = {};
    cols = 80;
    rows = 24;
    write = terminalWrites.write;
    writeln = terminalWrites.writeln;
    open() {}
    loadAddon() {}
    focus() {}
    onData() {}
    dispose() {}
  },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each([true, false])(
  "端末の解析完了通知が失われて停止しても開き直せる（表示中＝%s）",
  async (visible) => {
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
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) =>
      callback(),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    let receive!: Parameters<Window["grove"]["on"]>[0];
    const invoke = vi.fn(async (key: string, ..._args: unknown[]) => {
      if (key === "terminalDrained") throw Error("IPC unavailable");
    });
    vi.stubGlobal("grove", {
      invoke,
      on(callback: typeof receive) {
        receive = callback;
        return () => {};
      },
    });
    const { container } = render(<Shell id="session" />);
    const pane = container.querySelector("section");
    if (!pane) throw Error("Terminal pane missing");
    let width = 800;
    Object.defineProperties(pane, {
      clientWidth: { get: () => width },
      clientHeight: { value: 200 },
    });
    resize();
    await Promise.resolve();
    const firstConsumer = invoke.mock.calls[0]?.[5];
    expect(firstConsumer).toBeTruthy();
    if (!visible) {
      width = 0;
      resize();
    }
    receive("session", "pending output", "token");
    await Promise.resolve();
    expect(terminalWrites.writeln).toHaveBeenCalledTimes(visible ? 1 : 0);
    if (visible) {
      width = 0;
      resize();
    }
    width = 800;
    resize();
    const nextAttach = invoke.mock.calls.at(-1);
    expect(nextAttach?.[0]).toBe("terminal");
    expect(nextAttach?.[5]).not.toEqual(firstConsumer);
  },
);
