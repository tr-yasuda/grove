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
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  HttpMock,
  HttpMockStatus,
} from "../../../src/modules/http/mockDefinition.ts";
import { deferred } from "../../../test/deferred.ts";
import { HttpMockPanel } from "./HttpMockPanel.tsx";

const title = "ローカル API モック";
const session = "orders";
const mock: HttpMock = {
  id: "first-mock",
  origin: "http://127.0.0.1:50420",
  route: {
    method: "POST",
    path: "/orders",
    status: 200,
    body: '{"orders":[]}',
  },
};
const stopped = { kind: "stopped" } satisfies HttpMockStatus;
const running = { kind: "running", mock } satisfies HttpMockStatus;
const invoke = vi.fn<Window["grove"]["invoke"]>();

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(stopped);
  vi.stubGlobal("grove", { invoke });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(initiallyOpen = true) {
  const close = vi.fn();
  const view = render(
    <HttpMockPanel
      session={session}
      label={title}
      open={initiallyOpen}
      close={close}
    />,
  );
  return {
    close,
    setOpen(open: boolean) {
      view.rerender(
        <HttpMockPanel
          session={session}
          label={title}
          open={open}
          close={close}
        />,
      );
    },
  };
}

function panel() {
  return within(screen.getByRole("region", { name: title }));
}

function command(name: string) {
  return panel().getByRole<HTMLButtonElement>("button", { name });
}

test("状態の取得に失敗したら再確認でき、アーカイブ済みなら復元を案内する", async () => {
  const reply = deferred<HttpMockStatus>();
  invoke
    .mockReturnValueOnce(
      reply.promise.then(() => {
        throw Error("IPC unavailable");
      }),
    )
    .mockResolvedValueOnce({ kind: "archived" });
  const { setOpen, close } = show(false);
  expect(invoke).not.toHaveBeenCalled();
  setOpen(true);
  const section = screen.getByRole("region", { name: title });
  expect(section).toBe(document.activeElement);
  expect(panel().getByRole("status").textContent).toBe("モックの状態を確認中…");
  expect(panel().queryByRole("button", { name: "起動する" })).toBeNull();
  await act(() => reply.resolve(stopped));
  expect(panel().getByRole("alert").textContent).toBe(
    "モックの状態を確認できませんでした。",
  );

  const user = userEvent.setup();
  await user.click(command("状態を確認"));
  expect(
    await panel().findByText(/アーカイブしたセッションを復元/),
  ).toBeDefined();
  expect(panel().queryByRole("alert")).toBeNull();
  expect(panel().queryByRole("button", { name: "起動する" })).toBeNull();
  expect(panel().queryByRole("textbox", { name: "モック URL" })).toBeNull();
  expect(invoke.mock.calls).toEqual([
    ["httpMockStatus", session],
    ["httpMockStatus", session],
  ]);
  fireEvent.keyDown(section, { key: "a" });
  fireEvent.keyDown(section, { key: "Escape", isComposing: true });
  expect(close).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  expect(close).toHaveBeenCalledTimes(1);
  await user.click(command("閉じる"));
  expect(close).toHaveBeenCalledTimes(2);
});

test.each(["成功", "失敗"])(
  "閉じた画面の照会が%sしても、開き直した後の実行状態を保つ",
  async (outcome) => {
    const old = deferred<HttpMockStatus>();
    invoke
      .mockReturnValueOnce(
        old.promise.then((status) => {
          if (outcome === "失敗") throw Error("IPC unavailable");
          return status;
        }),
      )
      .mockResolvedValueOnce(running);
    const { setOpen } = show();
    expect(panel().getByRole("status").textContent).toMatch(/確認中/);
    setOpen(false);
    expect(screen.queryByRole("region", { name: title })).toBeNull();
    setOpen(true);
    expect(await panel().findByText("実行中 · HTTP 200")).toBeDefined();

    await act(() => old.resolve({ kind: "archived" }));
    expect(panel().getByText("実行中 · HTTP 200")).toBeDefined();
    expect(
      panel().getByRole<HTMLInputElement>("textbox", { name: "モック URL" })
        .value,
    ).toBe(`${mock.origin}/orders`);
    expect(panel().queryByRole("alert")).toBeNull();
    expect(panel().queryByText(/アーカイブしたセッションを復元/)).toBeNull();
    expect(invoke.mock.calls).toEqual([
      ["httpMockStatus", session],
      ["httpMockStatus", session],
    ]);
  },
);

test("JSON 本文のないステータスと壊れた JSON ではモックを起動せず、入力を残す", async () => {
  show();
  const user = userEvent.setup();
  const status = await panel().findByRole<HTMLInputElement>("spinbutton", {
    name: "ステータス",
  });
  const body = panel().getByRole<HTMLTextAreaElement>("textbox", {
    name: "JSON 本文",
  });
  for (const number of ["204", "205", "304"]) {
    await user.clear(status);
    await user.type(status, number);
    await user.click(command("起動する"));
    expect(panel().getByRole("alert").textContent).toBe(
      "JSON 本文を返せるステータスを指定してください。",
    );
    expect(status.value).toBe(number);
  }
  await user.clear(status);
  await user.type(status, "503");
  await user.clear(body);
  await user.paste("{ broken");
  await user.click(command("起動する"));
  expect(panel().getByRole("alert").textContent).toBe(
    "応答本文に有効な JSON を入力してください。",
  );
  expect(status.value).toBe("503");
  expect(body.value).toBe("{ broken");
  expect(panel().getByRole("status").textContent).toBe("停止中");
  expect(invoke.mock.calls).toEqual([["httpMockStatus", session]]);
});

test("起動の結果を待っている間は二重起動できず、閉じても起動は続く", async () => {
  const start = deferred<HttpMock>();
  invoke.mockImplementation(async (operation) => {
    if (operation === "httpMockStart") return start.promise;
    return stopped;
  });
  const { setOpen } = show();
  const other = render(<button type="button">エディターへ戻る</button>);
  const user = userEvent.setup();
  await user.click(await panel().findByRole("button", { name: "起動する" }));
  expect(panel().getByRole("status").textContent).toBe("処理中…");
  expect(
    panel().getByRole("spinbutton", { name: "ステータス" }).closest("fieldset")
      ?.disabled,
  ).toBe(true);
  await user.click(command("起動する"));
  expect(invoke.mock.calls.map(([operation]) => operation)).toEqual([
    "httpMockStatus",
    "httpMockStart",
  ]);

  setOpen(false);
  const editorButton = within(other.container).getByRole("button", {
    name: "エディターへ戻る",
  });
  await user.click(editorButton);
  const started = {
    ...mock,
    route: {
      method: "GET",
      path: "/",
      status: 200,
      body: '{\n  "ok": true\n}',
    },
  } satisfies HttpMock;
  await act(() => start.resolve(started));
  expect(editorButton).toBe(document.activeElement);
  expect(invoke.mock.calls.map(([operation]) => operation)).toEqual([
    "httpMockStatus",
    "httpMockStart",
  ]);

  invoke.mockResolvedValueOnce({ kind: "running", mock: started });
  setOpen(true);
  expect(await panel().findByText("実行中 · HTTP 200")).toBeDefined();
  expect(
    panel().getByRole<HTMLInputElement>("textbox", { name: "モック URL" })
      .value,
  ).toBe(`${started.origin}/`);
  expect(command("応答を更新").disabled).toBe(true);
});

test("応答の更新を確認できない場合は再照会し、現在の応答と書きかけの編集を確認できる", async () => {
  invoke.mockImplementation(async (operation) => {
    if (operation === "httpMockUpdate") throw Error("IPC unavailable");
    return running;
  });
  show();
  const user = userEvent.setup();
  expect(await panel().findByText("実行中 · HTTP 200")).toBeDefined();
  expect(command("応答を更新").disabled).toBe(true);
  const body = panel().getByRole("textbox", { name: "JSON 本文" });
  await user.clear(body);
  await user.paste('{"orders":["ペン"]}');
  expect(command("応答を更新").disabled).toBe(false);
  await user.click(command("応答を更新"));
  expect((await panel().findByRole("alert")).textContent).toMatch(
    /設定を反映できませんでした/,
  );
  expect(await panel().findByText("実行中 · HTTP 200")).toBeDefined();
  expect(
    panel().getByRole<HTMLTextAreaElement>("textbox", { name: "JSON 本文" })
      .value,
  ).toBe('{"orders":["ペン"]}');
  expect(invoke.mock.calls).toEqual([
    ["httpMockStatus", session],
    [
      "httpMockUpdate",
      session,
      mock.id,
      { status: 200, body: '{"orders":["ペン"]}' },
    ],
    ["httpMockStatus", session],
  ]);
  await user.click(command("状態を確認"));
  expect(await panel().findByText("実行中 · HTTP 200")).toBeDefined();
  expect(panel().queryByRole("alert")).toBeNull();
  expect(
    panel().getByRole<HTMLTextAreaElement>("textbox", { name: "JSON 本文" })
      .value,
  ).toBe('{"orders":["ペン"]}');
});

test("停止を確認できなかった場合に実行中と表示し、もう一度停止できる", async () => {
  invoke
    .mockResolvedValueOnce(running)
    .mockRejectedValueOnce(Error("IPC unavailable"))
    .mockResolvedValueOnce(running)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(stopped);
  show();
  const user = userEvent.setup();
  await user.click(await panel().findByRole("button", { name: "停止する" }));
  expect((await panel().findByRole("alert")).textContent).toBe(
    "モックの停止を確認できませんでした。",
  );
  expect(await panel().findByText("実行中 · HTTP 200")).toBeDefined();
  await user.click(command("停止する"));
  expect(await panel().findByText("停止中")).toBeDefined();
  expect(panel().queryByRole("alert")).toBeNull();
  expect(panel().queryByRole("button", { name: "停止する" })).toBeNull();
  expect(invoke.mock.calls).toEqual([
    ["httpMockStatus", session],
    ["httpMockStop", session, mock.id],
    ["httpMockStatus", session],
    ["httpMockStop", session, mock.id],
    ["httpMockStatus", session],
  ]);
});

test.each(["成功", "失敗"])(
  "モックの再起動後に前の URL のコピーが%sしても新しい URL を選択しない",
  async (outcome) => {
    const pendingCopy = deferred<void>();
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(Error("Clipboard denied"))
      .mockReturnValueOnce(
        pendingCopy.promise.then(() => {
          if (outcome === "失敗") throw Error("Clipboard denied");
        }),
      );
    const next: HttpMock = {
      id: "next-mock",
      origin: "http://127.0.0.1:50421",
      route: {
        method: "PUT",
        path: "/catalog",
        status: 503,
        body: '{"error":"offline"}',
      },
    };
    invoke
      .mockResolvedValueOnce(running)
      .mockResolvedValueOnce({ kind: "running", mock: next });
    show();
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText);

    await user.click(
      await panel().findByRole("button", { name: "URL をコピー" }),
    );
    const field = panel().getByRole<HTMLInputElement>("textbox", {
      name: "モック URL",
    });
    const url = `${mock.origin}/orders`;
    expect(field.value).toBe(url);
    expect(field).toBe(document.activeElement);
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, url.length]);
    expect(panel().getByText(/Ctrl\/Cmd\+C でコピーできます/)).toBeTruthy();

    await user.click(command("URL をコピー"));
    await user.click(command("状態を確認"));
    expect(await panel().findByText("実行中 · HTTP 503")).toBeDefined();
    const updatedField = panel().getByRole<HTMLInputElement>("textbox", {
      name: "モック URL",
    });
    expect(updatedField.value).toBe(`${next.origin}/catalog`);
    expect(panel().getByText("PUT")).toBeDefined();
    expect(
      panel().getByRole<HTMLInputElement>("spinbutton", { name: "ステータス" })
        .value,
    ).toBe("503");
    expect(
      panel().getByRole<HTMLTextAreaElement>("textbox", { name: "JSON 本文" })
        .value,
    ).toBe('{"error":"offline"}');
    await act(() => pendingCopy.resolve());
    expect(updatedField).not.toBe(document.activeElement);
    expect(panel().queryByRole("alert")).toBeNull();
    expect(panel().queryByText(/Ctrl\/Cmd\+C でコピーできます/)).toBeNull();
    expect(panel().queryByText("URL をコピーしました")).toBeNull();
    expect(writeText.mock.calls).toEqual([[url], [url]]);
  },
);

async function copyUntilResolved() {
  const pendingCopy = deferred<void>();
  invoke.mockResolvedValue(running);
  const { setOpen } = show();
  const user = userEvent.setup();
  const write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockReturnValue(pendingCopy.promise);
  await user.click(
    await panel().findByRole("button", { name: "URL をコピー" }),
  );
  expect(write).toHaveBeenCalledWith(mock.origin + mock.route.path);
  return { user, setOpen, pendingCopy };
}

test("応答本文だけを更新した後に古い URL のコピー完了を表示しない", async () => {
  const { user, pendingCopy } = await copyUntilResolved();
  const updated = { ...mock, route: { ...mock.route, body: "{}" } };
  fireEvent.change(panel().getByRole("textbox", { name: "JSON 本文" }), {
    target: { value: "{}" },
  });
  invoke
    .mockResolvedValueOnce(undefined)
    .mockResolvedValue({ kind: "running", mock: updated });
  await user.click(command("応答を更新"));
  expect(command("応答を更新").disabled).toBe(true);
  expect(invoke).toHaveBeenCalledWith("httpMockUpdate", session, mock.id, {
    status: 200,
    body: "{}",
  });
  await act(() => pendingCopy.resolve());
  expect(panel().getByText("実行中 · HTTP 200")).toBeDefined();
  expect(panel().queryByText("URL をコピーしました")).toBeNull();
});

test("パネルを開き直した後に前の操作のコピー完了を表示しない", async () => {
  const { setOpen, pendingCopy } = await copyUntilResolved();
  setOpen(false);
  setOpen(true);
  await act(() => pendingCopy.resolve());
  expect(panel().getByText("実行中 · HTTP 200")).toBeDefined();
  expect(panel().queryByText("URL をコピーしました")).toBeNull();
});
