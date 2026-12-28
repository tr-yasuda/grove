// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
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
import type {
  JavaRunOptions,
  JavaRunPreview,
} from "../../../src/modules/java/runContract.ts";
import { deferred } from "../../../test/deferred.ts";
import { JavaRunLaunch } from "./JavaRunLaunch.tsx";

const title = "Java を実行またはデバッグ";
const path = "src/Report.java";
const source = "class Report {}\n";
const session = "report-session";
const versionOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const options = {
  mode: "run",
  args: [],
  breakpoints: [],
  exceptionStop: "off",
  version: versionOf(source),
} satisfies JavaRunOptions;
const launch = (
  approval: string,
  settings: JavaRunOptions = options,
): JavaRunPreview => ({
  ...settings,
  approval,
  path,
  cwd: "/worktrees/report",
  executable: "/jdk/bin/java",
  jdk: "21",
});
const dialog = () => within(screen.getByRole("dialog", { name: title }));
const button = (name: string) =>
  dialog().getByRole<HTMLButtonElement>("button", { name });
const actions = (invoke: ReturnType<typeof vi.fn>) =>
  invoke.mock.calls.filter(([method]) => method === "startJavaRun");

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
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

it("確認後に設定を変えると許可を取り消し、新しい保存版で再確認してから起動する", async () => {
  const newSource = "class Report { static int count = 7; }\n";
  const args = ["月次 報告", ""];
  const debug = {
    ...options,
    mode: "debug",
    args,
    exceptionStop: "caught",
    version: versionOf(newSource),
  } satisfies JavaRunOptions;
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(launch("first", { ...options, args }))
    .mockRejectedValueOnce(Error("review cancellation response lost"))
    .mockResolvedValueOnce(
      launch("outdated", { ...debug, version: options.version }),
    )
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(launch("current", debug))
    .mockResolvedValueOnce(true);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const refresh = vi.fn();
  const renderLaunch = (savedSource: string) => (
    <JavaRunLaunch
      session={session}
      path={path}
      source={savedSource}
      disabled={false}
      selectedLine={() => 12}
      refresh={refresh}
    />
  );
  const view = render(renderLaunch(source));
  const open = () => user.click(screen.getByRole("button", { name: title }));
  await open();
  fireEvent.change(
    dialog().getByRole("textbox", { name: "引数（JSON 配列）" }),
    { target: { value: JSON.stringify(args) } },
  );
  await user.click(button("実行内容を確認"));
  expect(await dialog().findByText("/worktrees/report")).toBeTruthy();
  expect(dialog().getByText(path)).toBeTruthy();
  expect(dialog().getByText("/jdk/bin/java")).toBeTruthy();
  expect(dialog().getByText(JSON.stringify(args))).toBeTruthy();
  expect(dialog().getByText(/ローカルユーザーの権限で動きます/)).toBeTruthy();
  expect(actions(invoke)).toEqual([]);
  await user.click(button("設定に戻る"));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelJavaRunReview",
    session,
    "first",
  );

  async function setDebugOptions() {
    await user.selectOptions(
      dialog().getByRole("combobox", { name: "モード" }),
      "debug",
    );
    expect(
      dialog().getByRole<HTMLInputElement>("textbox", {
        name: "停止点の行番号",
      }).value,
    ).toBe("12");
    await user.clear(dialog().getByRole("textbox", { name: "停止点の行番号" }));
    await user.selectOptions(
      dialog().getByRole("combobox", { name: "例外で停止" }),
      "caught",
    );
    expect(
      dialog().getByText("空欄にすると例外だけで停止します。"),
    ).toBeTruthy();
  }
  await setDebugOptions();
  await user.click(button("実行内容を確認"));
  expect(await dialog().findByText("なし")).toBeTruthy();
  expect(dialog().getByText("捕捉ありのみ")).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith("prepareJavaRun", session, path, {
    ...debug,
    version: options.version,
  });
  await user.click(button("実行を開始"));
  expect((await dialog().findByRole("alert")).textContent).toContain(
    "ファイルを開き直して確認",
  );
  expect(dialog().queryByRole("button", { name: "実行を開始" })).toBeNull();
  expect(refresh).toHaveBeenCalledTimes(1);

  view.rerender(renderLaunch(newSource));
  expect(screen.queryByRole("dialog")).toBeNull();
  await open();
  fireEvent.change(
    dialog().getByRole("textbox", { name: "引数（JSON 配列）" }),
    { target: { value: JSON.stringify(args) } },
  );
  await setDebugOptions();
  await user.click(button("実行内容を確認"));
  await user.click(await dialog().findByRole("button", { name: "実行を開始" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(invoke).toHaveBeenNthCalledWith(
    5,
    "prepareJavaRun",
    session,
    path,
    debug,
  );
  expect(actions(invoke)).toEqual([
    ["startJavaRun", session, "outdated"],
    ["startJavaRun", session, "current"],
  ]);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("入力の不備を直すまでは起動を依頼せず、確認取得中に閉じた場合は遅れて届く許可を破棄する", async () => {
  const delayed = deferred<JavaRunPreview>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <JavaRunLaunch
      session={session}
      path={path}
      source={source}
      disabled={false}
      selectedLine={() => 5}
      refresh={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: title }));
  const args = dialog().getByRole("textbox", { name: "引数（JSON 配列）" });
  const review = button("実行内容を確認");
  for (const invalid of [
    "[",
    "{}",
    '["\\u0000"]',
    "[1]",
    JSON.stringify(Array(101).fill("")),
    JSON.stringify(["界".repeat(11_000)]),
  ]) {
    fireEvent.change(args, { target: { value: invalid } });
    await user.click(review);
    expect(dialog().getByRole("alert").textContent).toContain(
      "引数を文字列の JSON 配列で入力",
    );
  }
  fireEvent.change(args, { target: { value: "[]" } });
  await user.selectOptions(
    dialog().getByRole("combobox", { name: "モード" }),
    "debug",
  );
  const lines = dialog().getByRole("textbox", { name: "停止点の行番号" });
  for (const invalid of [
    "3, x",
    "0",
    "8388609",
    "9007199254740992",
    Array(51).fill("1").join(","),
  ]) {
    fireEvent.change(lines, { target: { value: invalid } });
    await user.click(review);
    expect(dialog().getByRole("alert").textContent).toContain(
      "停止点は正の行番号をカンマで区切って入力",
    );
  }
  expect(invoke).not.toHaveBeenCalled();

  fireEvent.change(lines, { target: { value: "3, 5" } });
  await user.click(review);
  const settings = {
    ...options,
    mode: "debug",
    breakpoints: [3, 5],
  } satisfies JavaRunOptions;
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      "prepareJavaRun",
      session,
      path,
      settings,
    ),
  );
  expect(review.disabled).toBe(true);
  await user.click(button("キャンセル"));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => delayed.resolve(launch("discarded", settings)));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelJavaRunReview",
    session,
    "discarded",
  );
  expect(actions(invoke)).toEqual([]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("起動の応答を失ったら実行欄を更新して利用者に確認を求める", async () => {
  const prepareFailures = [
    ["jdk", "JDK 17 以降"],
    ["encoding", "UTF-8 ロケール"],
    ["busy", "このセッションの実行が終わってから再試行"],
    ["debugger", "デバッガーを利用できませんでした"],
    ["timeout", "時間内に終わらず、停止しました"],
  ] as const;
  const invoke = vi.fn();
  for (const [kind] of prepareFailures) invoke.mockResolvedValueOnce({ kind });
  invoke
    .mockRejectedValueOnce(Error("prepare IPC closed"))
    .mockResolvedValueOnce(launch("maybe-started"))
    .mockRejectedValueOnce(Error("IPC closed"))
    .mockRejectedValueOnce(Error("review cancellation response lost"));
  vi.stubGlobal("grove", { invoke });
  const refresh = vi.fn();
  const user = userEvent.setup();
  const pane = render(
    <JavaRunLaunch
      session={session}
      path={path}
      source={source}
      disabled
      selectedLine={() => 5}
      refresh={refresh}
    />,
  );
  const open = screen.getByRole<HTMLButtonElement>("button", { name: title });
  expect(open.disabled).toBe(true);
  await user.click(open);
  expect(screen.queryByRole("dialog")).toBeNull();
  pane.rerender(
    <JavaRunLaunch
      session={session}
      path={path}
      source={source}
      disabled={false}
      selectedLine={() => 5}
      refresh={refresh}
    />,
  );
  await user.click(open);
  for (const message of [
    ...prepareFailures.map(([, guidance]) => guidance),
    "Java の実行結果を受け取れませんでした",
  ]) {
    await user.click(button("実行内容を確認"));
    await waitFor(() =>
      expect(dialog().getByRole("alert").textContent).toContain(message),
    );
    expect(dialog().queryByRole("button", { name: "実行を開始" })).toBeNull();
  }
  expect(actions(invoke)).toEqual([]);
  await user.click(button("実行内容を確認"));
  await user.click(await dialog().findByRole("button", { name: "実行を開始" }));
  expect((await dialog().findByRole("alert")).textContent).toContain(
    "再試行する前に Java の実行欄を確認してください",
  );
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(actions(invoke)).toEqual([["startJavaRun", session, "maybe-started"]]);
  await user.click(button("キャンセル"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelJavaRunReview",
    session,
    "maybe-started",
  );
});

it("例外停止と行番号を指定しないデバッグでは main の最初の実行行を提示する", async () => {
  const debug = { ...options, mode: "debug" } satisfies JavaRunOptions;
  const started = deferred<boolean>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(launch("main", debug))
    .mockReturnValueOnce(started.promise)
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal("grove", { invoke });
  const refresh = vi.fn();
  const user = userEvent.setup();
  render(
    <JavaRunLaunch
      session={session}
      path={path}
      source={source}
      disabled={false}
      selectedLine={() => 5}
      refresh={refresh}
    />,
  );
  const trigger = screen.getByRole("button", { name: title });
  await user.click(trigger);
  const mode = dialog().getByRole("combobox", { name: "モード" });
  expect(document.activeElement).toBe(mode);
  await user.selectOptions(mode, "debug");
  await user.clear(dialog().getByRole("textbox", { name: "停止点の行番号" }));
  expect(
    dialog().getByText("空欄にすると main の最初の実行行で停止します。"),
  ).toBeDefined();
  await user.click(button("実行内容を確認"));
  expect(await dialog().findByText("main の最初の実行行")).toBeDefined();
  expect(document.activeElement).toBe(button("設定に戻る"));
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "prepareJavaRun",
    session,
    path,
    debug,
  );
  await user.click(button("実行を開始"));
  expect(button("実行を開始").disabled).toBe(true);
  await user.click(button("キャンセル"));
  expect(screen.queryByRole("dialog", { name: title })).toBeNull();
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelJavaRunReview",
    session,
    "main",
  );
  await user.click(trigger);
  await act(() => started.resolve(true));
  expect(refresh).toHaveBeenCalledOnce();
  expect(
    dialog().getByRole<HTMLSelectElement>("combobox", { name: "モード" }).value,
  ).toBe("run");
  expect(actions(invoke)).toEqual([["startJavaRun", session, "main"]]);
});
