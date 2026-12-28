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
import type {
  VitePreviewApproval,
  VitePreviewStatus,
} from "../../../src/modules/vitePreview/contract.ts";
import { deferred } from "../../../test/deferred.ts";
import { VitePreviewControls as Controls } from "./VitePreviewControls.tsx";

function VitePreviewControls({
  openException = vi.fn(),
  ...props
}: Omit<React.ComponentProps<typeof Controls>, "openException"> &
  Partial<Pick<React.ComponentProps<typeof Controls>, "openException">>) {
  return <Controls {...props} openException={openException} />;
}

const approval: VitePreviewApproval = {
  kind: "ready",
  token: "approved-target",
  cwd: "/tree/session",
  node: "/bin/node",
  vite: "/tree/session/node_modules/vite/dist/node/index.js",
};

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

it("表示中のプレビューと最新の例外番号をソースを開く操作へ渡す", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn(async () => ({
      id: "visible-run",
      phase: "ready",
      exceptions: 3,
      exceptionSource: "available",
      httpErrors: 1,
    })),
  });
  const openException = vi.fn();
  render(
    <VitePreviewControls session="selected" openException={openException} />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "例外のソースを開く" }),
  );
  expect(openException).toHaveBeenCalledExactlyOnceWith({
    session: "selected",
    previewRun: "visible-run",
    exception: 3,
  });
});

it("接続の受領期限で停止したら、起動を確認し直せる", async () => {
  const invoke = vi.fn(async (method: string) =>
    method === "prepareVitePreview"
      ? approval
      : {
          id: "expired-preview",
          phase: "finished",
          failure: "socketTimeout",
          exceptions: 0,
          httpErrors: 0,
        },
  );
  vi.stubGlobal("grove", { invoke });
  render(<VitePreviewControls session="session" />);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Vite への接続を引き渡せませんでした。停止後に起動を確認し直してください。",
  );
  fireEvent.click(screen.getByRole("button", { name: "起動を確認" }));
  expect(
    await screen.findByRole("dialog", { name: "Vite の起動を確認" }),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("prepareVitePreview", "session");
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

it("作業先と実行ファイルの承認後に起動し、診断と停止結果を表示する", async () => {
  let status: VitePreviewStatus | undefined;
  const invoke = vi.fn(async (operation: string, ..._args: unknown[]) => {
    switch (operation) {
      case "vitePreviewStatus":
        return status;
      case "prepareVitePreview":
        return approval;
      case "startVitePreview":
        status = {
          id: "preview",
          phase: "starting",
          exceptions: 0,
          httpErrors: 0,
        };
        return status;
      case "reloadVitePreview":
        return true;
      case "stopVitePreview":
        status = {
          id: "preview",
          phase: "finished",
          exceptions: 2,
          httpErrors: 1,
          lastHttpStatus: 404,
        };
        return undefined;
      default:
        throw Error(operation);
    }
  });
  vi.stubGlobal("grove", { invoke });
  render(<VitePreviewControls session="session" />);
  fireEvent.click(screen.getByRole("button", { name: "起動を確認" }));
  const confirmation = await screen.findByRole("dialog", {
    name: "Vite の起動を確認",
  });
  for (const path of [approval.cwd, approval.node, approval.vite]) {
    expect(within(confirmation).getByText(path)).toBeTruthy();
  }
  expect(invoke.mock.calls.map(([operation]) => operation)).toEqual([
    "vitePreviewStatus",
    "prepareVitePreview",
  ]);

  fireEvent.click(
    within(confirmation).getByRole("button", { name: "起動する" }),
  );
  expect(await screen.findByText("起動中…")).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "startVitePreview",
    "session",
    approval.token,
  );
  status = {
    id: "preview",
    phase: "ready",
    page: "shown",
    exceptions: 2,
    httpErrors: 1,
    lastHttpStatus: 404,
  };
  expect(
    await screen.findByText("JavaScript 例外 2 件 · HTTP エラー 1 件 (404)"),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
  expect(invoke).toHaveBeenCalledWith(
    "reloadVitePreview",
    "session",
    "preview",
  );
  fireEvent.click(screen.getByRole("button", { name: /^停止$/ }));
  expect(invoke).toHaveBeenCalledWith("stopVitePreview", "session", "preview");
  expect(await screen.findByText(/停止しました/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "起動を確認" })).toBeTruthy();
});

it("起動の確認中に別のセッションへ移ると、遅れて届いた承認を取り消す", async () => {
  const pending = deferred<VitePreviewApproval>();
  const invoke = vi.fn(async (operation: string, ..._args: unknown[]) =>
    operation === "prepareVitePreview" ? pending.promise : undefined,
  );
  vi.stubGlobal("grove", { invoke });
  const view = render(<VitePreviewControls key="first" session="first" />);
  fireEvent.click(screen.getByRole("button", { name: "起動を確認" }));
  expect(invoke).toHaveBeenCalledWith("prepareVitePreview", "first");

  view.rerender(<VitePreviewControls key="second" session="second" />);
  await act(async () => pending.resolve(approval));
  expect(invoke).toHaveBeenCalledWith(
    "cancelVitePreviewApproval",
    "first",
    approval.token,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "起動を確認" })).toBeTruthy();
});

it("終了を確認できないプレビューを同じセッションから再確認できる", async () => {
  let status: VitePreviewStatus = {
    id: "preview",
    phase: "stopping",
    failure: "cleanup",
    exceptions: 0,
    httpErrors: 0,
  };
  const invoke = vi.fn(async (operation: string, ..._args: unknown[]) => {
    if (operation === "stopVitePreview")
      status = {
        id: "preview",
        phase: "finished",
        exceptions: 0,
        httpErrors: 0,
      };
    if (operation === "vitePreviewStatus") return status;
  });
  vi.stubGlobal("grove", { invoke });
  render(<VitePreviewControls session="session" />);
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /終了を確認できませんでした/,
  );
  fireEvent.click(screen.getByRole("button", { name: "終了を再確認" }));
  expect(invoke).toHaveBeenCalledWith("stopVitePreview", "session", "preview");
  expect(await screen.findByText(/停止しました/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each([
  ["unsupported", "Vite プレビューは Linux で利用できます。"],
  [
    "unavailable",
    "セッションの node_modules に Vite をインストールし、Node.js を PATH に追加してください。",
  ],
  ["viteVersion", "このプレビューでは Vite 8.1 以上の 8 系が必要です。"],
  ["busy", "このセッションには実行中のプレビューがあります。"],
])(
  "起動を確認したときの失敗 %s に応じて理由を表示する",
  async (kind, message) => {
    const invoke = vi.fn(async (operation: string) =>
      operation === "prepareVitePreview" ? { kind } : undefined,
    );
    vi.stubGlobal("grove", { invoke });
    render(<VitePreviewControls session="session" />);
    fireEvent.click(screen.getByRole("button", { name: "起動を確認" }));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(invoke.mock.calls).toEqual([
      ["vitePreviewStatus", "session"],
      ["prepareVitePreview", "session"],
    ]);
  },
);

it("承認対象が変わった場合に確認し直せて、確認画面から起動を取り消せる", async () => {
  const replacement = {
    ...approval,
    token: "replacement",
    cwd: "/tree/replacement",
  };
  const prepare = vi
    .fn()
    .mockResolvedValueOnce(approval)
    .mockResolvedValueOnce(replacement);
  const invoke = vi.fn(async (operation: string, ..._args: unknown[]) => {
    if (operation === "prepareVitePreview") return prepare();
    if (operation === "startVitePreview") return { kind: "changed" };
  });
  vi.stubGlobal("grove", { invoke });
  render(<VitePreviewControls session="session" />);
  const review = screen.getByRole("button", { name: "起動を確認" });
  fireEvent.click(review);
  const firstDialog = await screen.findByRole("dialog", {
    name: "Vite の起動を確認",
  });
  fireEvent.click(
    within(firstDialog).getByRole("button", { name: "起動する" }),
  );
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /起動対象が変わりました/,
  );
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(review);
  const secondDialog = await screen.findByRole("dialog", {
    name: "Vite の起動を確認",
  });
  expect(within(secondDialog).getByText(replacement.cwd)).toBeTruthy();
  fireEvent.click(
    within(secondDialog).getByRole("button", { name: "キャンセル" }),
  );
  expect(invoke).toHaveBeenCalledWith(
    "cancelVitePreviewApproval",
    "session",
    replacement.token,
  );
  expect(
    invoke.mock.calls.filter(([operation]) => operation === "startVitePreview"),
  ).toEqual([["startVitePreview", "session", approval.token]]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("確認画面を開いたままセッションを移ると承認を取り消す", async () => {
  const invoke = vi.fn(async (operation: string, ..._args: unknown[]) =>
    operation === "prepareVitePreview" ? approval : undefined,
  );
  vi.stubGlobal("grove", { invoke });
  const view = render(<VitePreviewControls key="first" session="first" />);
  fireEvent.click(screen.getByRole("button", { name: "起動を確認" }));
  await screen.findByRole("dialog", { name: "Vite の起動を確認" });

  view.rerender(<VitePreviewControls key="second" session="second" />);
  expect(invoke).toHaveBeenCalledWith(
    "cancelVitePreviewApproval",
    "first",
    approval.token,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("ページの読込に失敗しても再読み込みでき、途中終了を案内する", async () => {
  let status: VitePreviewStatus = {
    id: "preview",
    phase: "ready",
    page: "failed",
    exceptions: 0,
    httpErrors: 0,
  };
  const invoke = vi.fn(async (operation: string, ..._args: unknown[]) => {
    if (operation === "vitePreviewStatus") return status;
    if (operation === "reloadVitePreview") {
      status = { ...status, page: "loading" };
      return true;
    }
  });
  vi.stubGlobal("grove", { invoke });
  render(<VitePreviewControls session="session" />);
  expect(await screen.findByText(/ページを読み込めませんでした/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
  expect(await screen.findByText(/読込中/)).toBeTruthy();
  status = { ...status, phase: "finished", failure: "exited" };
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /実行が途中で終了しました/,
  );
  expect(screen.getByRole("button", { name: "起動を確認" })).toBeTruthy();
});

it.each(["prepareVitePreview", "startVitePreview"])(
  "%s の通信が失敗しても、起動を確認し直せる",
  async (failedOperation) => {
    const invoke = vi.fn(async (operation: string) => {
      if (operation === failedOperation) throw Error("fixture disconnected");
      if (operation === "prepareVitePreview") return approval;
    });
    vi.stubGlobal("grove", { invoke });
    render(<VitePreviewControls session="session" />);
    fireEvent.click(screen.getByRole("button", { name: "起動を確認" }));
    if (failedOperation === "startVitePreview") {
      const dialog = await screen.findByRole("dialog", {
        name: "Vite の起動を確認",
      });
      fireEvent.click(within(dialog).getByRole("button", { name: "起動する" }));
    }
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Vite を起動できませんでした/,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "起動を確認" })
        .getAttribute("aria-disabled"),
    ).toBe("false");
  },
);

it.each([
  ["reloadVitePreview", "再読み込み"],
  ["stopVitePreview", "停止"],
  ["vitePreviewStatus", undefined],
])(
  "実行中に %s の通信が失敗しても操作を再試行できる",
  async (failedOperation, name) => {
    const status: VitePreviewStatus = {
      id: "preview",
      phase: "ready",
      page: "shown",
      exceptions: 0,
      httpErrors: 0,
    };
    let initialStatusRead = false;
    const invoke = vi.fn(async (operation: string, ..._args: unknown[]) => {
      if (operation === "vitePreviewStatus" && !initialStatusRead) {
        initialStatusRead = true;
        return status;
      }
      if (operation === failedOperation) throw Error("fixture disconnected");
      if (operation === "vitePreviewStatus") return status;
    });
    vi.stubGlobal("grove", { invoke });
    render(<VitePreviewControls session="session" />);
    await screen.findByRole("button", { name: "再読み込み" });
    if (name) fireEvent.click(screen.getByRole("button", { name }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      name ? /Vite を起動できませんでした/ : /実行状態を再確認しています/,
    );
    expect(screen.getByRole("button", { name: "再読み込み" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "停止" })).toBeTruthy();
  },
);

it("操作欄を閉じて開き直した後に届く起動候補を破棄する", async () => {
  const pending = deferred<VitePreviewApproval>();
  const invoke = vi.fn(async (operation: string, ..._args: unknown[]) =>
    operation === "prepareVitePreview" ? pending.promise : undefined,
  );
  vi.stubGlobal("grove", { invoke });
  const view = render(<VitePreviewControls session="one" />);
  fireEvent.click(screen.getByRole("button", { name: "起動を確認" }));
  view.rerender(<VitePreviewControls session="one" expanded={false} />);
  view.rerender(<VitePreviewControls session="one" />);
  await act(async () => pending.resolve(approval));
  expect(invoke).toHaveBeenCalledWith(
    "cancelVitePreviewApproval",
    "one",
    approval.token,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("初回の状態取得に失敗しても再取得し、操作欄を閉じたまま終了を検知する", async () => {
  const running = vi.fn();
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(Error("disconnected"))
    .mockResolvedValueOnce({
      id: "preview",
      phase: "ready",
      exceptions: 0,
      httpErrors: 0,
    })
    .mockResolvedValue({
      id: "preview",
      phase: "finished",
      exceptions: 0,
      httpErrors: 0,
    });
  vi.stubGlobal("grove", { invoke });
  vi.useFakeTimers();
  try {
    render(
      <VitePreviewControls
        session="one"
        expanded={false}
        onRunningSession={running}
      />,
    );
    await act(async () => vi.advanceTimersToNextTimerAsync());
    expect(running).toHaveBeenCalledWith("one");
    await act(async () => vi.advanceTimersToNextTimerAsync());
    expect(running).toHaveBeenLastCalledWith(undefined);
    expect(screen.queryByRole("region")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
