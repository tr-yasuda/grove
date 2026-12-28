// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { type ComponentProps, useState } from "react";
import { SessionList as ControlledList } from "./SessionList.tsx";

function SessionList(
  props: Omit<ComponentProps<typeof ControlledList>, "inbox" | "setInbox">,
) {
  const [inbox, setInbox] = useState(false);
  return <ControlledList {...props} inbox={inbox} setInbox={setInbox} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("アーカイブ済みのセッションを絞り込み、承認待ちのセッションはアーカイブできない", async () => {
  const user = userEvent.setup();
  const selected = {
    id: "one",
    cwd: "/repo/one",
    name: "First",
    repo: "/repo",
    state: "waiting" as const,
    archived: 0,
    base: "abc",
  };
  const sessions = [
    selected,
    { ...selected, id: "two", name: "Second", cwd: "/repo/two" },
    { ...selected, id: "old", name: "Older", archived: 1 },
  ];
  const hide = vi.fn(),
    navigate = vi.fn();
  render(
    <SessionList
      id="one"
      sessions={sessions}
      archive={false}
      showArchive={hide}
      navigate={navigate}
      create={vi.fn()}
      rename={vi.fn()}
    />,
  );
  expect(screen.queryByText("Older")).toBeNull();
  expect(
    screen.getByRole("button", { name: /First/ }).getAttribute("aria-current"),
  ).toBe("true");
  expect(
    screen.getByRole("button", { name: "アーカイブ" }).hasAttribute("disabled"),
  ).toBe(true);
  await user.click(screen.getByRole("button", { name: /Second/ }));
  expect(navigate).toHaveBeenCalledWith("two");
  await user.click(screen.getByTitle("アーカイブを表示"));
  expect(hide).toHaveBeenCalledWith(true);
});

function archiveFixture() {
  const invoke = vi.fn<Window["grove"]["invoke"]>();
  vi.stubGlobal("grove", { invoke });
  const sessions = ["first", "second"].map((id) => ({
    id,
    name: id,
    cwd: `/repo/${id}`,
    repo: "/repo",
    state: "failed" as const,
    archived: 0,
    base: "abc",
  }));
  const showArchive = vi.fn<(archive: boolean) => void>();
  const list = (id = "first", archive = false) => (
    <SessionList
      id={id}
      sessions={sessions}
      archive={archive}
      showArchive={showArchive}
      navigate={vi.fn()}
      create={vi.fn()}
      rename={vi.fn()}
    />
  );
  const { rerender } = render(list());
  const archiveButton = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "アーカイブ" });
  return {
    invoke,
    showArchive,
    list,
    rerender,
    archiveButton,
    user: userEvent.setup(),
  };
}

it("アーカイブを拒否されてもセッションを表示したまま再試行できる", async () => {
  const { invoke, showArchive, archiveButton, user } = archiveFixture();
  const retry = deferred<void>();
  invoke
    .mockRejectedValueOnce(
      new Error("先に実行結果の保存を再試行してください。"),
    )
    .mockReturnValueOnce(retry.promise);
  await user.click(archiveButton());
  expect(showArchive).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("実行結果の保存");
  expect(
    screen.getByRole("button", { name: /first/ }).getAttribute("aria-current"),
  ).toBe("true");
  await user.click(archiveButton());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(archiveButton().disabled).toBe(true);
  await user.click(archiveButton());
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith("archive", "first", true);
  expect(showArchive).not.toHaveBeenCalled();
  await act(async () => retry.resolve());
  expect(showArchive).toHaveBeenCalledExactlyOnceWith(true);
});

it("別のセッションを選んで戻った後に届いた古いアーカイブの応答を無視する", async () => {
  const { invoke, showArchive, archiveButton, user, rerender, list } =
    archiveFixture();
  const first = deferred<void>();
  invoke.mockReturnValueOnce(first.promise);
  await user.click(archiveButton());
  rerender(list("second"));
  expect(archiveButton().disabled).toBe(false);
  rerender(list("first"));
  expect(archiveButton().disabled).toBe(true);
  await act(async () => first.resolve());
  expect(showArchive).not.toHaveBeenCalled();
  expect(archiveButton().disabled).toBe(false);
});

it("以前のアーカイブ操作が成功しても新しく選んだセッションをアーカイブ表示に切り替えない", async () => {
  const { invoke, showArchive, archiveButton, user, rerender, list } =
    archiveFixture();
  const first = deferred<void>();
  invoke.mockReturnValueOnce(first.promise);
  await user.click(archiveButton());
  rerender(list("second"));
  await act(async () => first.resolve());
  expect(showArchive).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: /second/ }).getAttribute("aria-current"),
  ).toBe("true");
});

it("要対応で選択中の実行中セッションを隠すと管理ボタンも消え、解除すると戻る", async () => {
  const user = userEvent.setup();
  const session = {
    id: "1",
    name: "API",
    base: "base",
    repo: "/repo",
    cwd: "/cwd",
    state: "failed" as const,
    archived: 0,
  };
  render(
    <SessionList
      sessions={[
        session,
        { ...session, id: "2", name: "Web", state: "running" },
      ]}
      id="2"
      archive={false}
      showArchive={vi.fn()}
      navigate={vi.fn()}
      create={vi.fn()}
      rename={vi.fn()}
    />,
  );
  const toggle = screen.getByRole("button", { name: "要対応 1" });
  expect(screen.getByRole("button", { name: "名前を変更" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "アーカイブ" })).toBeTruthy();
  await user.click(toggle);
  expect(screen.queryByText("Web")).toBeNull();
  expect(screen.getByText("API")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "名前を変更" })).toBeNull();
  expect(screen.queryByRole("button", { name: "アーカイブ" })).toBeNull();
  await user.click(toggle);
  expect(screen.getByText("Web")).toBeTruthy();
  expect(screen.getByRole("button", { name: "名前を変更" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "アーカイブ" })).toBeTruthy();
});

it("選択を変えずにアーカイブ一覧へ切り替えると非表示のセッションの管理ボタンが消える", async () => {
  const { user, showArchive, list, rerender, archiveButton } = archiveFixture();
  expect(screen.getByRole("button", { name: "名前を変更" })).toBeTruthy();
  expect(archiveButton().disabled).toBe(false);
  await user.click(screen.getByTitle("アーカイブを表示"));
  expect(showArchive).toHaveBeenCalledExactlyOnceWith(true);
  rerender(list("first", true));
  expect(screen.queryByText("first")).toBeNull();
  expect(screen.queryByRole("button", { name: "名前を変更" })).toBeNull();
  expect(screen.queryByRole("button", { name: "アーカイブ" })).toBeNull();
  expect(screen.queryByRole("button", { name: "復元" })).toBeNull();
});

it("要対応に切り替えた後のアーカイブ応答では一覧を切り替えない", async () => {
  const { invoke, showArchive, archiveButton, user } = archiveFixture();
  const first = deferred<void>();
  invoke.mockReturnValueOnce(first.promise);
  await user.click(archiveButton());
  expect(invoke).toHaveBeenCalledExactlyOnceWith("archive", "first", true);
  expect(archiveButton().disabled).toBe(true);
  const inbox = screen.getByRole("button", { name: "要対応 2" });
  await user.click(inbox);
  expect(inbox.getAttribute("aria-pressed")).toBe("true");
  await act(async () => first.resolve());
  expect(showArchive).not.toHaveBeenCalled();
  expect(inbox.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { current: true }).textContent).toContain(
    "first",
  );
  expect(archiveButton().disabled).toBe(false);
});
