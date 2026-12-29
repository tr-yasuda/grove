// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type {
  TomcatWarApproval,
  TomcatWarStatus,
} from "../../../src/modules/tomcatWar/contract.ts";
import { TomcatWarControl } from "./TomcatWarControl.tsx";

const title = "Tomcat で WAR を確認";
const session = "war-session";
const approval: TomcatWarApproval = {
  kind: "ready",
  token: "approval-token",
  cwd: "/worktrees/war",
  war: "target/web.war",
  bytes: 490,
  digest: "1".repeat(64),
  tomcatHome: "/tomcat",
  tomcatVersion: "10.1.63",
  java: "/jdk/bin/java",
  javaVersion: "21",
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

const dialog = () => within(screen.getByRole("dialog", { name: title }));

async function enterWar(
  user: ReturnType<typeof userEvent.setup>,
  home = approval.tomcatHome,
) {
  await user.click(screen.getByRole("button", { name: title }));
  await user.type(
    dialog().getByRole("textbox", { name: "作業ツリー内の WAR" }),
    approval.war,
  );
  await user.type(
    dialog().getByRole("textbox", { name: "Tomcat の配置先" }),
    home,
  );
  const review = dialog().getByRole<HTMLButtonElement>("button", {
    name: "起動内容を確認",
  });
  await waitFor(() => expect(review.disabled).toBe(false));
  await user.click(review);
}

it("確認中に画面を閉じても遅れて届いた許可を取り消して起動しない", async () => {
  const response = deferred<TomcatWarApproval>();
  const invoke = vi.fn((method: string) => {
    if (method === "prepareTomcatWar") return response.promise;
    return Promise.resolve();
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<TomcatWarControl session={session} />);
  await enterWar(user);
  await user.click(
    dialog()
      .getAllByRole("button", { name: /^閉じる$/ })
      .find((button) => button.textContent === "閉じる")!,
  );
  response.resolve(approval);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "cancelTomcatWar",
      session,
      approval.token,
    ),
  );
  expect(invoke.mock.calls.some(([name]) => name === "startTomcatWar")).toBe(
    false,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("デプロイとHTTP 503を区別して表示し、停止後に接続先を消す", async () => {
  let status: TomcatWarStatus | undefined;
  const invoke = vi.fn(async (method: string) => {
    switch (method) {
      case "prepareTomcatWar":
        return approval;
      case "startTomcatWar":
        status = {
          id: "run",
          phase: "deployed",
          war: approval.war,
          url: "http://127.0.0.1:56789/",
          log: "test log",
          clipped: false,
        };
        return { kind: "started", id: status.id };
      case "probeTomcatWar":
        status = { ...status!, http: { kind: "response", status: 503 } };
        return status.http;
      case "stopTomcatWar":
        status = {
          id: "run",
          phase: "stopped",
          war: approval.war,
          log: "test log",
          clipped: false,
        };
        return;
      case "tomcatWarStatus":
        return status;
      default:
        throw Error(method);
    }
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<TomcatWarControl session={session} />);
  await enterWar(user);
  expect(invoke).toHaveBeenCalledWith(
    "prepareTomcatWar",
    session,
    approval.war,
    approval.tomcatHome,
  );
  expect(dialog().getByText(approval.digest)).toBeDefined();
  expect(invoke.mock.calls.some(([name]) => name === "startTomcatWar")).toBe(
    false,
  );
  await user.click(dialog().getByRole("button", { name: "起動する" }));
  await dialog().findByText("デプロイ済み");
  expect(dialog().queryByText("HTTP 503")).toBeNull();
  await user.click(dialog().getByRole("button", { name: "HTTP 応答を確認" }));
  await dialog().findByText("HTTP 503");
  await user.click(dialog().getByRole("button", { name: "停止する" }));
  await dialog().findByText("停止しました");
  expect(dialog().queryByRole("textbox", { name: "接続先 URL" })).toBeNull();
  expect(dialog().queryByText("HTTP 503")).toBeNull();
  expect(invoke).toHaveBeenCalledWith("stopTomcatWar", session, "run");
});

it("Tomcat の相対パスを入力すると配置先を修正する案内が出る", async () => {
  const invoke = vi.fn(async () => undefined);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<TomcatWarControl session={session} />);
  await enterWar(user, "relative-tomcat");
  expect(dialog().getByRole("alert").textContent).toContain("絶対パス");
  expect(invoke).not.toHaveBeenCalledWith(
    "prepareTomcatWar",
    session,
    approval.war,
    "relative-tomcat",
  );
});

it("失敗後の新しい起動確認には前回のデプロイエラーを表示しない", async () => {
  const invoke = vi.fn(async (method: string) =>
    method === "prepareTomcatWar"
      ? approval
      : ({
          phase: "stopped",
          id: "last",
          war: approval.war,
          error: "deployment",
          log: "failed",
          clipped: false,
        } satisfies TomcatWarStatus),
  );
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<TomcatWarControl session={session} />);
  await enterWar(user);
  await dialog().findByText(approval.digest);
  expect(dialog().queryByRole("alert")).toBeNull();
});

it("片付けを確認できない実行は起動入力を出さず、終了の再確認へ進める", async () => {
  let status: TomcatWarStatus = {
    phase: "stopping",
    id: "run",
    war: approval.war,
    error: "cleanup",
    log: "",
    clipped: false,
  };
  const invoke = vi.fn(async (method: string) => {
    if (method === "stopTomcatWar")
      status = {
        phase: "stopped",
        id: "run",
        war: approval.war,
        log: "",
        clipped: false,
      };
    return status;
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<TomcatWarControl session={session} />);
  await user.click(screen.getByRole("button", { name: title }));
  const retry = await dialog().findByRole("button", { name: "終了を再確認" });
  expect(
    dialog().queryByRole("textbox", { name: "作業ツリー内の WAR" }),
  ).toBeNull();
  expect(dialog().getByRole("alert").textContent).toContain(
    "確認できませんでした",
  );
  await user.click(retry);
  await dialog().findByText("停止しました");
  expect(invoke).toHaveBeenCalledWith("stopTomcatWar", session, "run");
});

it.each([
  ["war", "256 MiB 以下"],
  ["jdk", "JDK 17"],
  ["busy", "先に停止してください"],
  ["changed", "起動内容を確認し直して"],
  ["staging", "空き容量と一時ディレクトリー"],
  ["startup", "Tomcat を起動できませんでした"],
  ["timeout", "時間内に起動できなかった"],
  ["exited", "Tomcat のプロセスが終了しました"],
])("失敗理由 %s を利用者が対処できる説明で表示する", async (kind, message) => {
  const invoke = vi.fn(async (operation: string) =>
    operation === "prepareTomcatWar" ? { kind } : undefined,
  );
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<TomcatWarControl session={session} />);
  await enterWar(user);
  expect((await dialog().findByRole("alert")).textContent).toContain(message);
  expect(dialog().queryByRole("button", { name: "起動する" })).toBeNull();
});

it("入力へ戻ると前の承認を取り消し、変更したパスで確認し直せる", async () => {
  const invoke = vi.fn(async (method: string, _id: string, nextWar: string) =>
    method === "prepareTomcatWar"
      ? { ...approval, war: nextWar, token: nextWar }
      : undefined,
  );
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<TomcatWarControl session={session} />);
  await enterWar(user);
  await user.click(await dialog().findByRole("button", { name: "入力へ戻る" }));
  expect(invoke).toHaveBeenCalledWith("cancelTomcatWar", session, approval.war);
  const war = dialog().getByRole("textbox", { name: "作業ツリー内の WAR" });
  await user.clear(war);
  await user.type(war, "new.war");
  await user.click(dialog().getByRole("button", { name: "起動内容を確認" }));
  expect(await dialog().findByText(/new\.war ·/)).toBeDefined();
  expect(invoke).toHaveBeenCalledWith(
    "prepareTomcatWar",
    session,
    "new.war",
    approval.tomcatHome,
  );
});

it("起動の承認が失効したら入力へ戻り、古い実行中表示を作らない", async () => {
  const invoke = vi.fn(async (method: string) => {
    if (method === "prepareTomcatWar") return approval;
    if (method === "startTomcatWar") return { kind: "changed" };
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<TomcatWarControl session={session} />);
  await enterWar(user);
  await user.click(await dialog().findByRole("button", { name: "起動する" }));
  expect((await dialog().findByRole("alert")).textContent).toContain(
    "確認し直してください",
  );
  expect(dialog().queryByText("Tomcat を起動中")).toBeNull();
  expect(
    dialog().getByRole("textbox", { name: "作業ツリー内の WAR" }),
  ).toBeDefined();
});

it("状態の読み取りに失敗した後、接続が戻ると既存の実行と欠けたログを表示する", async () => {
  let calls = 0;
  const invoke = vi.fn(async (method: string) => {
    if (method !== "tomcatWarStatus") throw Error(method);
    if (calls++ === 0) throw Error("接続が切れました。");
    return {
      phase: "deployed",
      id: "run",
      war: approval.war,
      url: "http://127.0.0.1:56789/",
      log: "test end of log",
      clipped: true,
      http: { kind: "unavailable" },
    } satisfies TomcatWarStatus;
  });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(<TomcatWarControl session={session} />);
  await user.click(screen.getByRole("button", { name: title }));
  expect((await dialog().findByRole("alert")).textContent).toContain(
    "状態を取得できませんでした",
  );
  await dialog().findByText("デプロイ済み");
  expect(dialog().queryByRole("alert")).toBeNull();
  expect(
    dialog().getByText("この Tomcat からの HTTP 応答を確認できませんでした。"),
  ).toBeDefined();
  await user.click(dialog().getByText("Tomcat のログ"));
  expect(dialog().getByText("ログの末尾を表示しています。")).toBeDefined();
});

it.each([false, true])(
  "前のセッションの状態取得が画面を移った後に終わっても混ざらない（失敗 %s）",
  async (reject) => {
    const oldReply = deferred<
      TomcatWarStatus | undefined | Promise<TomcatWarStatus>
    >();
    const invoke = vi.fn((method: string, id: string) => {
      if (method !== "tomcatWarStatus") return Promise.resolve();
      return id === "previous" ? oldReply.promise : Promise.resolve();
    });
    vi.stubGlobal("grove", { invoke });
    const user = userEvent.setup();
    const view = render(<TomcatWarControl key="previous" session="previous" />);
    await user.click(screen.getByRole("button", { name: title }));
    expect(invoke).toHaveBeenCalledWith("tomcatWarStatus", "previous");
    view.rerender(<TomcatWarControl key="current" session="current" />);
    await user.click(screen.getByRole("button", { name: title }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("tomcatWarStatus", "current"),
    );
    await act(async () => {
      if (reject) {
        oldReply.resolve(Promise.reject(Error("以前の画面の通信エラー")));
        return;
      }
      oldReply.resolve({
        phase: "deployed",
        id: "previous-run",
        war: "old.war",
        url: "http://127.0.0.1:52123/",
        log: "previous log",
        clipped: false,
      });
    });
    expect(dialog().queryByText(/old\.war/)).toBeNull();
    expect(dialog().queryByRole("alert")).toBeNull();
    expect(
      dialog().getByRole("textbox", { name: "作業ツリー内の WAR" }),
    ).toBeDefined();
  },
);
