// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { ActivityLog } from "../activity/ActivityLog.tsx";
import type { Entry } from "../../../src/store.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const revision = "a".repeat(40);
const event: Entry = {
  seq: 9,
  sid: "work",
  text: "",
  time: 1,
  kind: "jobResult",
  jobResult: {
    command: "make test",
    state: "failed",
    revision,
    summary: "Tests  1 failed",
    locations: [
      { path: "a.ts", line: 1 },
      { path: "b.ts", line: 2 },
    ],
  },
};
it("作業ツリーが変わっても実行前の指定行を開き、前の行の遅い応答を無視する", async () => {
  const late = deferred<{ exists: boolean; text: string }>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(late.promise)
    .mockResolvedValue({ exists: true, text: "first\nsecond\nthird" });
  vi.stubGlobal("grove", { invoke });
  render(
    <ActivityLog events={[event]} filter="Tools" observed={"b".repeat(40)} />,
  );
  expect(screen.getByText(/最終確認時とは異なる版/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "a.ts:1" }));
  fireEvent.click(screen.getByRole("button", { name: "b.ts:2" }));
  expect(invoke).toHaveBeenLastCalledWith(
    "snapshotFile",
    "work",
    revision,
    "b.ts",
  );
  expect((await screen.findByText("2 second")).tagName).toBe("MARK");
  await act(async () => late.resolve({ exists: true, text: "stale" }));
  expect(screen.queryByText(/stale/)).toBeNull();
});
it("指定行のない版から別の行へ移らず、失敗時も再試行できる", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(Error())
    .mockResolvedValue({ exists: true, text: "first" });
  vi.stubGlobal("grove", { invoke });
  render(
    <ActivityLog events={[event]} filter="Activity" observed={revision} />,
  );
  const button = screen.getByRole("button", { name: "b.ts:2" });
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toContain("再試行");
  fireEvent.click(button);
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "この行はありません",
  );
});

it.each(["\n", "\r\n", "\r"])(
  "末尾改行 %j の直後を示す EOF 診断で最後の空行を強調する",
  async (newline) => {
    const invoke = vi
      .fn()
      .mockResolvedValue({ exists: true, text: "first" + newline });
    vi.stubGlobal("grove", { invoke });
    render(
      <ActivityLog events={[event]} filter="Activity" observed={revision} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "b.ts:2" }));
    expect(
      (await screen.findByText("2", { selector: "mark" })).textContent,
    ).toBe("2 \n");
    expect(screen.getByText("1 first")).toBeTruthy();
  },
);

it("実行前に存在しないファイルの1行目を空行として表示しない", async () => {
  const invoke = vi.fn().mockResolvedValue({ text: "", exists: false });
  vi.stubGlobal("grove", { invoke });
  render(
    <ActivityLog events={[event]} filter="Activity" observed={revision} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "a.ts:1" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "実行前の版にこのファイルはありません",
  );
  expect(screen.queryByText("1", { selector: "mark" })).toBeNull();
});

it("実行前に存在した空ファイルなら1行目を表示する", async () => {
  const invoke = vi.fn().mockResolvedValue({ text: "", exists: true });
  vi.stubGlobal("grove", { invoke });
  render(
    <ActivityLog events={[event]} filter="Activity" observed={revision} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "a.ts:1" }));
  expect((await screen.findByText("1", { selector: "mark" })).textContent).toBe(
    "1 \n",
  );
});

it("シンボリックリンクのリンク先パスをソース行として表示しない", async () => {
  vi.stubGlobal("grove", {
    invoke: vi
      .fn()
      .mockResolvedValue({ exists: true, symlink: true, text: "" }),
  });
  render(<ActivityLog events={[event]} filter="Tools" observed={revision} />);
  fireEvent.click(screen.getByRole("button", { name: "a.ts:1" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "シンボリックリンク",
  );
  expect(document.querySelector("mark")).toBeNull();
});
