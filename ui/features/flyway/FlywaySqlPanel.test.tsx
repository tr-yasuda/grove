// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { FlywaySqlPanel } from "./FlywaySqlPanel.tsx";

const destination = "db/V2__orders.sql";
const confirmation = "9e292161-19ad-438a-8a23-4e85a7e29c40";
const ready = { status: "ready", path: destination, confirmation };

function renderFlyway(handler: Window["grove"]["invoke"]) {
  const user = userEvent.setup();
  const invoke = vi.fn(handler);
  vi.stubGlobal("grove", { invoke });
  const close = vi.fn();
  const created = vi.fn();
  const onWriting = vi.fn();
  const open = vi.fn();
  const view = render(
    <FlywaySqlPanel
      session="session"
      initialFolder="db"
      close={close}
      created={created}
      onWriting={onWriting}
      open={open}
    />,
  );
  return { user, invoke, close, created, onWriting, open, view };
}

async function enterMigration(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByRole("textbox", { name: "バージョン" }), "2");
  await user.type(screen.getByRole("textbox", { name: "説明" }), "orders");
  await user.click(screen.getByRole("button", { name: "保存先を確認" }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("未保存の編集から離れなかった場合は作成済みファイルをもう一度開ける", async () => {
  const { user, invoke, close, created, open } = renderFlyway(
    async (method) => {
      if (method === "previewFlywaySql") return ready;
      if (method === "createFlywaySql")
        return { status: "created", path: destination };
    },
  );
  await enterMigration(user);
  const create = await screen.findByRole("button", { name: "作成して開く" });
  expect(document.activeElement).toBe(create);
  expect(fireEvent.keyDown(create, { key: "Enter", repeat: true })).toBe(false);
  fireEvent.keyDown(create, { key: "Tab" });
  expect(created).not.toHaveBeenCalled();
  await user.keyboard("{Enter}");
  expect(created).toHaveBeenCalledExactlyOnceWith(destination, true);
  await user.click(screen.getByRole("button", { name: /^開く$/u }));
  expect(open).toHaveBeenCalledExactlyOnceWith(destination);
  expect(
    invoke.mock.calls.filter(([method]) => method === "createFlywaySql"),
  ).toEqual([["createFlywaySql", "session", confirmation]]);
  await user.click(screen.getByRole("button", { name: "閉じる" }));
  expect(close).toHaveBeenCalledOnce();
});

test("確認中に画面を閉じた場合は遅れて返った確認を取り消す", async () => {
  const pending = deferred<typeof ready>();
  const { user, view, invoke, created } = renderFlyway(async (method) => {
    if (method === "previewFlywaySql") return pending.promise;
  });
  await enterMigration(user);
  expect(await screen.findByText("処理中…")).toBeDefined();
  view.unmount();
  await act(async () => {
    pending.resolve(ready);
  });
  expect(invoke.mock.calls.at(-1)).toEqual([
    "cancelFlywaySqlPreview",
    "session",
    confirmation,
  ]);
  expect(created).not.toHaveBeenCalled();
});

test("コールバックのイベント取得を再試行でき、選択したイベントを確認して作成する", async () => {
  let eventRequests = 0;
  const { user, invoke } = renderFlyway(async (method) => {
    if (method === "listFlywayCallbackEvents") {
      if (++eventRequests === 1) throw new Error("unavailable");
      return ["beforeMigrate", "afterMigrate"];
    }
    if (method === "previewFlywaySql") return ready;
    if (method === "createFlywaySql") return { status: "expired" };
  });
  await user.selectOptions(
    screen.getByRole("combobox", { name: "種類" }),
    "callback",
  );
  await user.click(await screen.findByRole("button", { name: "再試行" }));
  await user.selectOptions(
    screen.getByRole("combobox", { name: "イベント名" }),
    "beforeMigrate",
  );
  await user.click(screen.getByRole("button", { name: "保存先を確認" }));
  expect(invoke).toHaveBeenCalledWith("previewFlywaySql", "session", {
    kind: "callback",
    folder: "db",
    event: "beforeMigrate",
    description: "",
    naming: { prefix: "", separator: "__", suffixes: [".sql"] },
  });
  await user.click(await screen.findByRole("button", { name: "作成して開く" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "保存先を確認し直してください",
  );
  expect(screen.queryByRole("button", { name: "作成して開く" })).toBeNull();
});

test.each([
  { result: { status: "invalid" }, message: "命名規則を確認" },
  {
    result: { status: "duplicate", path: "db/V02__other.sql" },
    message: "db/V02__other.sql",
  },
  { result: { status: "uncertain", path: destination }, message: destination },
  { result: { status: "linked", path: "db/shared" }, message: "db/shared" },
  { result: { status: "folderChanged" }, message: "保存先が変わりました" },
  { result: { status: "tooBroad" }, message: "ファイルが多すぎます" },
  { result: { status: "unavailable" }, message: "実行が終了してから" },
])(
  "作成できない場合に警告を表示する ($result.status)",
  async ({ result, message }) => {
    const { user, created } = renderFlyway(async (method) => {
      if (method === "previewFlywaySql") return ready;
      if (method === "createFlywaySql") return result;
    });
    await enterMigration(user);
    await user.click(
      await screen.findByRole("button", { name: "作成して開く" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(message);
    expect(created).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "保存先を確認" })).toBeDefined();
  },
);

test("作成中に競合した SQL が追加されたら両方を表示し、作成済みファイルへの移動を待つ", async () => {
  const other = "db/V02__competing.sql";
  const { user, created, open } = renderFlyway(async (method) => {
    if (method === "previewFlywaySql") return ready;
    if (method === "createFlywaySql")
      return {
        status: "createdWithConflict",
        path: destination,
        conflict: other,
      };
  });
  await enterMigration(user);
  await user.click(await screen.findByRole("button", { name: "作成して開く" }));
  expect((await screen.findByRole("alert")).textContent).toContain(other);
  expect(screen.getByText(destination)).toBeDefined();
  expect(created).toHaveBeenCalledExactlyOnceWith(destination, false);
  expect(open).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: /^開く$/u }));
  expect(open).toHaveBeenCalledExactlyOnceWith(destination);
});

test("作成の応答が途切れた場合は再確認まで作成を受け付けない", async () => {
  const { user, invoke, created } = renderFlyway(async (method) => {
    if (method === "previewFlywaySql") return ready;
    if (method === "createFlywaySql") throw new Error("IPC unavailable");
  });
  const kind = screen.getByRole("combobox", { name: "種類" });
  await user.selectOptions(kind, "repeatable");
  await user.type(screen.getByRole("textbox", { name: "説明" }), "orders");
  await user.click(screen.getByRole("button", { name: "保存先を確認" }));
  expect(invoke).toHaveBeenCalledWith("previewFlywaySql", "session", {
    kind: "repeatable",
    folder: "db",
    description: "orders",
    naming: { prefix: "R", separator: "__", suffixes: [".sql"] },
  });
  await user.click(await screen.findByRole("button", { name: "作成して開く" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "作成結果を確認できません",
  );
  expect(screen.getByRole("alert").textContent).toContain(destination);
  expect(screen.queryByRole("button", { name: "作成して開く" })).toBeNull();
  expect(created).not.toHaveBeenCalled();
});

test("保存先の確認に失敗しても種類と説明を変更せず再確認できる", async () => {
  let previews = 0;
  const { user, invoke } = renderFlyway(async (method) => {
    if (method !== "previewFlywaySql") return;
    if (++previews === 1) throw new Error("unavailable");
    if (previews === 2) return { status: "duplicate", path: "db/V02__old.sql" };
    return ready;
  });
  await enterMigration(user);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "作業ツリー内の既存フォルダー",
  );
  const check = screen.getByRole("button", { name: "保存先を確認" });
  await user.click(check);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "db/V02__old.sql",
  );
  await user.click(check);
  expect(await screen.findByText(destination)).toBeDefined();
  expect(
    invoke.mock.calls.filter(([method]) => method === "previewFlywaySql"),
  ).toHaveLength(3);
});

test("作成中は閉じる操作を受け付けず、結果が戻ったら開ける", async () => {
  const result = deferred<{ status: "created"; path: string }>();
  const { user, close, onWriting, created } = renderFlyway(async (method) => {
    if (method === "previewFlywaySql") return ready;
    if (method === "createFlywaySql") return result.promise;
  });
  await enterMigration(user);
  await user.click(await screen.findByRole("button", { name: "作成して開く" }));
  const closeButton = screen.getByRole("button", {
    name: "閉じる",
  });
  expect(closeButton).toHaveProperty("disabled", true);
  await user.click(closeButton);
  expect(close).not.toHaveBeenCalled();
  expect(onWriting).toHaveBeenLastCalledWith(true);
  await act(async () => {
    result.resolve({ status: "created", path: destination });
  });
  expect(onWriting).toHaveBeenLastCalledWith(false);
  expect(created).toHaveBeenCalledExactlyOnceWith(destination, true);
  expect(closeButton).toHaveProperty("disabled", false);
});
