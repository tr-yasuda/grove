// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type {
  QuarkusDevApproval,
  QuarkusDevStatus,
} from "../../../src/modules/quarkusDev/contract.ts";
import { QuarkusDevControl } from "./QuarkusDevControl.tsx";

const session = "quarkus-session";
const approval: QuarkusDevApproval = {
  kind: "ready",
  token: "launch-token",
  cwd: "/worktrees/app",
  executable: "/worktrees/app/mvnw",
  args: ["-Ddebug=false", "quarkus:dev"],
  java: "/jdk/bin/java",
  javaVersion: "21",
  inputs: ["pom.xml", "mvnw", ".mvn/maven.config"],
};

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

const dialog = () =>
  within(screen.getByRole("dialog", { name: "Quarkus 開発モード" }));

async function review(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Quarkus 開発モード" }));
  const button = dialog().getByRole<HTMLButtonElement>("button", {
    name: "起動内容を確認",
  });
  await waitFor(() => expect(button.disabled).toBe(false));
  await user.click(button);
}

it("コマンドを明示承認してから実行し、ログと停止状態を確かめる", async () => {
  let status: QuarkusDevStatus | undefined;
  const invoke = vi.fn(async (method: string) => {
    switch (method) {
      case "quarkusDevStatus":
        return status;
      case "prepareQuarkusDev":
        return approval;
      case "startQuarkusDev":
        status = {
          id: "run",
          phase: "running",
          log: "Listening on http://127.0.0.1:8080",
          clipped: false,
        };
        return { kind: "started", id: status.id };
      case "stopQuarkusDev":
        status = { ...status!, phase: "stopped" };
        return;
      default:
        throw Error(method);
    }
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);
  await review(user);
  expect(dialog().getByText(approval.cwd, { exact: true })).toBeDefined();
  expect(dialog().getByText(/quarkus:dev/)).toBeDefined();
  expect(
    invoke.mock.calls.some(([method]) => method === "startQuarkusDev"),
  ).toBe(false);
  await user.click(dialog().getByRole("button", { name: "起動する" }));
  await dialog().findByText("Maven コマンドを実行中");
  const log = dialog().getByRole<HTMLTextAreaElement>("textbox", {
    name: "Maven のログ",
  });
  expect(log.value).toBe("Listening on http://127.0.0.1:8080");
  expect(dialog().queryByRole("link")).toBeNull();
  await user.click(dialog().getByRole("button", { name: "停止する" }));
  await dialog().findByText("停止しました");
  expect(invoke).toHaveBeenCalledWith(
    "startQuarkusDev",
    session,
    approval.token,
  );
  expect(invoke).toHaveBeenCalledWith("stopQuarkusDev", session, "run");
});

it("ダイアログを閉じてから届いた確認トークンを取り消す", async () => {
  const response = deferred<QuarkusDevApproval>();
  const invoke = vi.fn((method: string) =>
    method === "prepareQuarkusDev" ? response.promise : Promise.resolve(),
  );
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);
  await review(user);
  await user.click(
    dialog()
      .getAllByRole("button", { name: /^閉じる$/ })
      .at(-1)!,
  );
  response.resolve(approval);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "cancelQuarkusDev",
      session,
      approval.token,
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each([
  ["platform", "Quarkus 開発モードは Linux で利用できます。"],
  ["pom", /Quarkus Maven プラグインを宣言した単一モジュール/],
  ["parentPom", /<relativePath\/>/],
  ["maven", /実行できる mvnw/],
  ["inputs", /\.mvn の設定を読み取れませんでした/],
  ["jdk", /JDK 17 以降/],
  ["changed", /起動内容を確認し直してください/],
  ["busy", /開発プロセスを先に停止してください/],
  ["launch", /Maven を起動できませんでした/],
])("起動確認が %s で失敗したときに理由を表示する", async (kind, message) => {
  const invoke = vi.fn(async (method: string) =>
    method === "prepareQuarkusDev" ? { kind } : undefined,
  );
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);
  await review(user);
  expect((await dialog().findByRole("alert")).textContent).toMatch(message);
  expect(dialog().queryByRole("button", { name: "起動する" })).toBeNull();
});

it("終了未確認の表示から再確認すると停止結果を表示する", async () => {
  let status: QuarkusDevStatus = {
    id: "run",
    phase: "stopping",
    error: "cleanup",
    log: "Last lines",
    clipped: true,
  };
  const invoke = vi.fn(async (method: string) => {
    if (method === "quarkusDevStatus") return status;
    if (method === "stopQuarkusDev") {
      status = {
        ...status,
        phase: "stopped",
        error: undefined,
        exit: { code: 7, signal: null },
      };
      return;
    }
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);
  await user.click(screen.getByRole("button", { name: "Quarkus 開発モード" }));
  await dialog().findByText("ログの末尾を表示しています。");
  await dialog().findByText("開発プロセスの終了を確認できませんでした。");
  await user.click(dialog().getByRole("button", { name: "終了を再確認" }));
  await dialog().findByText("停止しました");
  await dialog().findByText(/Maven の終了結果 7/);
  expect(invoke).toHaveBeenCalledWith("stopQuarkusDev", session, "run");
});

it("状態の取得に失敗しても再取得でき、起動の確認を取り消す", async () => {
  let failFirstStatus = true;
  const invoke = vi.fn(async (method: string) => {
    if (method === "quarkusDevStatus" && failFirstStatus) {
      failFirstStatus = false;
      throw Error("fixture disconnection");
    }
    return method === "prepareQuarkusDev" ? approval : undefined;
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);
  await user.click(screen.getByRole("button", { name: "Quarkus 開発モード" }));
  expect((await dialog().findByRole("alert")).textContent).toMatch(
    /状態を取得できませんでした/,
  );
  const reviewButton = dialog().getByRole<HTMLButtonElement>("button", {
    name: "起動内容を確認",
  });
  await waitFor(() => expect(reviewButton.disabled).toBe(false));
  await user.click(reviewButton);
  await user.click(
    await dialog().findByRole("button", { name: "確認を取り消す" }),
  );
  expect(invoke).toHaveBeenCalledWith(
    "cancelQuarkusDev",
    session,
    approval.token,
  );
  expect(
    invoke.mock.calls.some(([method]) => method === "startQuarkusDev"),
  ).toBe(false);
});

it("切り替え前のセッションのログが遅れて届いても、切り替え先のログだけを表示する", async () => {
  const firstStatus = deferred<QuarkusDevStatus>();
  const invoke = vi.fn((method: string, id: string) => {
    if (method !== "quarkusDevStatus") throw Error(method);
    if (id === session) return firstStatus.promise;
    return Promise.resolve({
      id: "run-next",
      phase: "running",
      log: "second worktree only",
      clipped: false,
    });
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const { rerender } = render(
    <QuarkusDevControl key={session} session={session} />,
  );
  await user.click(screen.getByRole("button", { name: "Quarkus 開発モード" }));
  expect(invoke).toHaveBeenCalledWith("quarkusDevStatus", session);
  rerender(<QuarkusDevControl key="next" session="next" />);
  await user.click(screen.getByRole("button", { name: "Quarkus 開発モード" }));
  await dialog().findByText("Maven コマンドを実行中");
  await act(async () => {
    firstStatus.resolve({
      id: "obsolete",
      phase: "running",
      log: "first worktree only",
      clipped: false,
    });
    await firstStatus.promise;
  });
  expect(
    dialog().getByRole<HTMLTextAreaElement>("textbox", { name: "Maven のログ" })
      .value,
  ).toBe("second worktree only");
});

it("起動応答だけを失っても状態を再取得し、同じ実行を停止できる", async () => {
  let running: QuarkusDevStatus | undefined;
  const invoke = vi.fn(async (method: string) => {
    if (method === "quarkusDevStatus") return running;
    if (method === "prepareQuarkusDev") return approval;
    if (method === "startQuarkusDev") {
      running = {
        id: "accepted-run",
        phase: "running",
        log: "Maven accepted",
        clipped: false,
      };
      throw Error("response lost after launch");
    }
    if (method === "stopQuarkusDev") {
      running = { ...running!, phase: "stopped" };
      return;
    }
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);
  await review(user);
  await user.click(dialog().getByRole("button", { name: "起動する" }));
  await dialog().findByText("Maven コマンドを実行中");
  await user.click(dialog().getByRole("button", { name: "停止する" }));
  await dialog().findByText("停止しました");
  expect(
    invoke.mock.calls.filter(([method]) => method === "startQuarkusDev"),
  ).toHaveLength(1);
  expect(invoke).toHaveBeenCalledWith(
    "stopQuarkusDev",
    session,
    "accepted-run",
  );
});

it("現在の実行が増えていないと確認した場合は、再度の起動確認を待つ", async () => {
  const prior: QuarkusDevStatus = {
    id: "old-run",
    phase: "stopped",
    log: "old log",
    clipped: false,
  };
  const invoke = vi.fn(async (method: string) => {
    if (method === "quarkusDevStatus") return prior;
    if (method === "prepareQuarkusDev") return approval;
    if (method === "startQuarkusDev") throw Error("request lost");
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);
  await review(user);
  await user.click(dialog().getByRole("button", { name: "起動する" }));
  expect((await dialog().findByRole("alert")).textContent).toContain(
    "Maven を起動できませんでした",
  );
  expect(
    dialog().getByRole<HTMLButtonElement>("button", { name: "起動内容を確認" })
      .disabled,
  ).toBe(false);
  expect(
    invoke.mock.calls.filter(([method]) => method === "startQuarkusDev"),
  ).toHaveLength(1);
});

it("監視役が異常終了したときは停止結果と一緒に理由を表示する", async () => {
  const invoke = vi.fn(async (method: string) => {
    if (method !== "quarkusDevStatus") throw Error(method);
    return {
      id: "run",
      phase: "stopped",
      log: "Last output",
      clipped: false,
      error: "exited",
    };
  });
  vi.stubGlobal("grove", { invoke });
  render(<QuarkusDevControl session={session} />);
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Quarkus 開発モード" }));
  await dialog().findByText("停止しました");
  expect((await dialog().findByRole("alert")).textContent).toContain(
    "開発プロセスの監視が途中で終了しました",
  );
});

it("取消が届かなかった場合は起動せず、同じ確認の取消を再試行できる", async () => {
  let cancellations = 0;
  const invoke = vi.fn(async (method: string) => {
    if (method === "prepareQuarkusDev") return approval;
    if (method === "cancelQuarkusDev" && ++cancellations === 1)
      throw Error("cancellation not received");
    return undefined;
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);
  await review(user);
  await user.click(dialog().getByRole("button", { name: "確認を取り消す" }));
  expect((await dialog().findByRole("alert")).textContent).toMatch(
    /取消を確認できませんでした/,
  );
  expect(
    dialog().getByRole<HTMLButtonElement>("button", { name: "起動する" })
      .disabled,
  ).toBe(true);
  await user.click(dialog().getByRole("button", { name: "取消を再試行" }));
  await dialog().findByRole("button", { name: "起動内容を確認" });
  expect(
    invoke.mock.calls.filter(([method]) => method === "cancelQuarkusDev"),
  ).toEqual([
    ["cancelQuarkusDev", session, approval.token],
    ["cancelQuarkusDev", session, approval.token],
  ]);
});

it("起動確認の通信に失敗しても再試行し、コマンドを確認できる", async () => {
  let reviews = 0;
  const invoke = vi.fn(async (method: string) => {
    if (method !== "prepareQuarkusDev") return undefined;
    reviews++;
    if (reviews === 1) throw Error("fixture: review response lost");
    return approval;
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);

  await review(user);
  expect((await dialog().findByRole("alert")).textContent).toContain(
    "Maven を起動できませんでした",
  );
  expect(dialog().queryByRole("button", { name: "起動する" })).toBeNull();
  await user.click(dialog().getByRole("button", { name: "起動内容を確認" }));
  await dialog().findByText(approval.cwd, { exact: true });
  expect(dialog().queryByRole("alert")).toBeNull();
  expect(reviews).toBe(2);
});

it("失効した確認での起動を拒否されたら、新しい確認を表示する", async () => {
  const replacement = {
    ...approval,
    token: "fresh-approval",
    args: ["--offline", "quarkus:dev"],
  };
  let reviews = 0;
  const invoke = vi.fn(async (method: string) => {
    if (method === "prepareQuarkusDev")
      return ++reviews === 1 ? approval : replacement;
    if (method === "startQuarkusDev") return { kind: "changed" };
    return undefined;
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);

  await review(user);
  await user.click(dialog().getByRole("button", { name: "起動する" }));
  expect((await dialog().findByRole("alert")).textContent).toContain(
    "起動内容を確認し直してください",
  );
  expect(invoke).toHaveBeenCalledWith(
    "startQuarkusDev",
    session,
    approval.token,
  );
  await user.click(dialog().getByRole("button", { name: "起動内容を確認" }));
  await dialog().findByText(/--offline/);
  expect(dialog().queryByRole("alert")).toBeNull();
  expect(
    invoke.mock.calls.filter(([method]) => method === "startQuarkusDev"),
  ).toHaveLength(1);
});

it("停止要求が届かなかった場合は状態を取り直し、同じ実行への停止を再試行できる", async () => {
  let status: QuarkusDevStatus = {
    id: "running-maven",
    phase: "running",
    log: "output",
    clipped: false,
  };
  let stops = 0;
  const invoke = vi.fn(async (method: string) => {
    if (method === "quarkusDevStatus") return status;
    if (method === "stopQuarkusDev") {
      if (++stops === 1) throw Error("fixture: stop request lost");
      status = { ...status, phase: "stopped" };
      return;
    }
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);
  await user.click(screen.getByRole("button", { name: "Quarkus 開発モード" }));
  const stop = await dialog().findByRole("button", { name: "停止する" });
  await user.click(stop);
  expect((await dialog().findByRole("alert")).textContent).toMatch(
    /状態を取得できませんでした/,
  );
  await waitFor(() => expect(dialog().queryByRole("alert")).toBeNull());
  expect(stops).toBe(1);
  await user.click(stop);
  await dialog().findByText("停止しました");
  expect(
    invoke.mock.calls.filter(([method]) => method === "stopQuarkusDev"),
  ).toEqual([
    ["stopQuarkusDev", session, status.id],
    ["stopQuarkusDev", session, status.id],
  ]);
});

it.each([
  { reply: "届く", lost: false },
  { reply: "失われる", lost: true },
])(
  "セッションを切り替えると元の確認を取り消す。取消応答が $reply 場合も前の画面を表示しない",
  async ({ lost }) => {
    const invoke = vi.fn(async (method: string) => {
      if (method === "prepareQuarkusDev") return approval;
      if (method === "cancelQuarkusDev" && lost)
        throw Error("fixture: cancellation response lost");
      return undefined;
    });
    vi.stubGlobal("grove", { invoke });
    const user = userEvent.setup();
    const { rerender } = render(
      <QuarkusDevControl key={session} session={session} />,
    );
    await review(user);
    await dialog().findByText(approval.cwd, { exact: true });

    await act(async () =>
      rerender(
        <QuarkusDevControl key="other-session" session="other-session" />,
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(invoke).toHaveBeenCalledWith(
      "cancelQuarkusDev",
      session,
      approval.token,
    );
    expect(
      invoke.mock.calls.some(([method]) => method === "startQuarkusDev"),
    ).toBe(false);
  },
);

it("確認を開いたまま閉じる操作を繰り返しても、一度の取消完了を待って閉じる", async () => {
  const cancellation = deferred<void>();
  const invoke = vi.fn(async (method: string) => {
    if (method === "prepareQuarkusDev") return approval;
    if (method === "cancelQuarkusDev") return cancellation.promise;
    return undefined;
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);
  await review(user);
  await dialog().findByText(approval.cwd, { exact: true });
  const close = dialog()
    .getAllByRole("button", { name: /^閉じる$/ })
    .at(-1)!;

  await user.click(close);
  await user.click(close);
  expect(
    dialog().getByRole<HTMLButtonElement>("button", { name: "起動する" })
      .disabled,
  ).toBe(true);
  expect(
    invoke.mock.calls.filter(([method]) => method === "cancelQuarkusDev"),
  ).toEqual([["cancelQuarkusDev", session, approval.token]]);
  await act(async () => cancellation.resolve());
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("過去の Maven ログを読む位置を保ち、末尾に戻ると新しい行へ追従する", async () => {
  let status: QuarkusDevStatus = {
    id: "log-run",
    phase: "running",
    log: "first output",
    clipped: false,
  };
  vi.stubGlobal("grove", { invoke: vi.fn(async () => status) });
  const user = userEvent.setup();
  render(<QuarkusDevControl session={session} />);
  await user.click(screen.getByRole("button", { name: "Quarkus 開発モード" }));
  const log = await dialog().findByRole<HTMLTextAreaElement>("textbox", {
    name: "Maven のログ",
  });
  let height = 800;
  let scrollTop = 0;
  const visibleHeight = 120;
  Object.defineProperties(log, {
    clientHeight: { value: visibleHeight },
    scrollHeight: { get: () => height },
    scrollTop: {
      get: () => scrollTop,
      set: (offset: number) => {
        scrollTop = Math.min(offset, height - visibleHeight);
      },
    },
  });
  log.scrollTop = 180;
  fireEvent.scroll(log);
  height += 100;
  status = { ...status, log: "first output\nmore output" };
  await waitFor(() => expect(log.value).toContain("more output"));
  expect(log.scrollTop).toBe(180);

  log.scrollTop = height - visibleHeight;
  fireEvent.scroll(log);
  height += 100;
  status = { ...status, log: "first output\nmore output\nlast output" };
  await waitFor(() => expect(log.value).toContain("last output"));
  expect(log.scrollTop + visibleHeight).toBe(height);
});
