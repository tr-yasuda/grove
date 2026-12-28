// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { NextRoute } from "../../../src/modules/nextRoutes/routes.ts";
import { deferred } from "../../../test/deferred.ts";
import { NextRoutes } from "./NextRoutes.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const source = (session: string, path: string): NextRoute => ({
  pattern: "/orders",
  kind: "page",
  location: { session, path, line: 1 },
});

it("異なるパッケージの同じルートを見分け、照合失敗後に再読み込みして開ける", async () => {
  const user = userEvent.setup();
  const shop = source("session", "shop/app/orders/page.tsx");
  const help = source("session", "help/app/orders/page.tsx");
  const read = vi
    .fn()
    .mockRejectedValueOnce(Error("読み込めない"))
    .mockResolvedValueOnce({ routes: [shop, help], incomplete: true })
    .mockResolvedValueOnce({ routes: [help], incomplete: false });
  vi.stubGlobal("grove", { invoke: read });
  const pending = deferred<void>();
  const opened: NextRoute["location"][] = [];
  render(
    <NextRoutes
      session="session"
      scope="注文"
      close={vi.fn()}
      open={async (location, _signal, report) => {
        opened.push(location);
        if (location === shop.location) {
          await pending.promise;
          report("移動先が変わりました");
          return false;
        }
        return true;
      }}
    />,
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "候補を読み込めません",
  );
  const refresh = screen.getByRole("button", { name: "再読み込み" });
  await user.click(refresh);
  expect(await screen.findByText(/表示は一部/)).toBeTruthy();
  const shopButton = screen.getByRole("button", { name: /shop\/app\/orders/ });
  const helpButton = screen.getByRole("button", { name: /help\/app\/orders/ });
  await user.click(shopButton);
  await user.click(helpButton);
  expect(opened).toEqual([shop.location]);
  await act(async () => pending.resolve());
  expect((await screen.findByRole("alert")).textContent).toBe(
    "移動先が変わりました",
  );
  await user.click(refresh);
  const filter = screen.getByRole("textbox", {
    name: "ルートやパスを絞り込む",
  });
  await user.type(filter, "shop");
  expect(screen.getByText("一致するファイルルートがありません。")).toBeTruthy();
  await user.clear(filter);
  await user.type(filter, "/orders");
  await user.click(
    await screen.findByRole("button", { name: /help\/app\/orders/ }),
  );
  expect(opened).toEqual([shop.location, help.location]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("閉じた一覧を中断し、前のセッションから遅れて届く候補は表示しない", async () => {
  const pending = deferred<{ routes: NextRoute[]; incomplete: boolean }>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ routes: [], incomplete: false });
  vi.stubGlobal("grove", { invoke });
  const open = vi.fn();
  const view = render(
    <NextRoutes
      key="old"
      session="old"
      scope="注文"
      close={vi.fn()}
      open={open}
    />,
  );
  expect(screen.getByText("候補を読み込み中…")).toBeTruthy();
  view.rerender(
    <NextRoutes
      key="new"
      session="new"
      scope="ヘルプ"
      close={vi.fn()}
      open={open}
    />,
  );
  expect(invoke).toHaveBeenCalledWith(
    "cancelNextRoutes",
    "old",
    invoke.mock.calls[0][2],
  );
  await act(async () =>
    pending.resolve({
      routes: [source("old", "old/app/orders/page.tsx")],
      incomplete: false,
    }),
  );
  expect(screen.getByText("一致するファイルルートがありません。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /old\/app/ })).toBeNull();
  expect(open).not.toHaveBeenCalled();
});

it("移動の途中で一覧が閉じたら進行中のエディター移動も中断する", async () => {
  const user = userEvent.setup();
  const pending = deferred<boolean>();
  const open = vi.fn<React.ComponentProps<typeof NextRoutes>["open"]>(
    () => pending.promise,
  );
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockResolvedValue({
      routes: [source("session", "shop/app/orders/page.tsx")],
      incomplete: false,
    }),
  });
  const view = render(
    <NextRoutes session="session" scope="注文" close={vi.fn()} open={open} />,
  );
  await user.click(
    await screen.findByRole("button", { name: /shop\/app\/orders/ }),
  );
  const signal = open.mock.calls[0][1];
  expect(signal.aborted).toBe(false);
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve(false));
});
