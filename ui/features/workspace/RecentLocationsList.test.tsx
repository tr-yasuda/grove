// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type { RecentLocation } from "./recentFiles.ts";
import { RecentLocationsList } from "./RecentLocationsList.tsx";

afterEach(cleanup);
const viewed: RecentLocation = {
  path: "同じ.ts",
  line: 2,
  column: 5,
  version: "v1",
  kind: "viewed",
};
const edited: RecentLocation = {
  ...viewed,
  line: 8,
  version: "v2",
  kind: "edited",
};

it("同じファイルの別の位置を照合中に開かず、照合に失敗したら編集箇所に絞って選び直せる", async () => {
  const user = userEvent.setup();
  const checked = deferred<void>();
  const opened: RecentLocation[] = [];
  render(
    <RecentLocationsList
      locations={[viewed, edited]}
      open={async (location, report) => {
        opened.push(location);
        if (location.kind === "edited") return true;
        await checked.promise;
        report("版が変わりました");
        return false;
      }}
      showFiles={vi.fn()}
      close={vi.fn()}
    />,
  );
  const second = screen.getByRole("button", {
    name: "同じ.ts · 8 行・5 列 · 編集",
  });
  await user.click(
    screen.getByRole("button", { name: "同じ.ts · 2 行・5 列 · 閲覧" }),
  );
  expect(screen.getByText("位置を照合中…")).toBeTruthy();
  await user.click(second);
  expect(opened).toEqual([viewed]);
  checked.resolve();
  expect((await screen.findByRole("alert")).textContent).toBe(
    "版が変わりました",
  );
  await user.click(screen.getByRole("checkbox", { name: "編集箇所だけ" }));
  expect(screen.queryByRole("button", { name: /閲覧/ })).toBeNull();
  await user.click(second);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(opened).toEqual([viewed, edited]);
});

it("履歴のないセッションと、閲覧しただけで編集していないセッションを区別できる", async () => {
  const user = userEvent.setup();
  const actions = { open: vi.fn(), showFiles: vi.fn(), close: vi.fn() };
  const view = render(<RecentLocationsList locations={[]} {...actions} />);
  expect(
    screen.getByText("このセッションに最近の位置はありません。"),
  ).toBeTruthy();
  view.rerender(<RecentLocationsList locations={[viewed]} {...actions} />);
  await user.click(screen.getByRole("checkbox", { name: "編集箇所だけ" }));
  expect(
    screen.getByText("このセッションに保存した編集箇所はありません。"),
  ).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "最近開いたファイル" }));
  expect(actions.showFiles).toHaveBeenCalled();
  expect(actions.open).not.toHaveBeenCalled();
});
