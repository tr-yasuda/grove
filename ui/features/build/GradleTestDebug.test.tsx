// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { JavaRunPreview } from "../../../src/modules/java/runContract.ts";
import { deferred } from "../../../test/deferred.ts";
import { failedGradleMethod, GradleTestDebug } from "./GradleTestDebug.tsx";
import type { JUnitTest } from "./junit.ts";

const path = "app/build/test-results/test/TEST-example.AmountTest.xml";
const source = "app/src/test/java/example/AmountTest.java";
const className = "example.AmountTest";
const method = "rejectsNegativeAmount";
const selection = { className, method, line: 9 };
const debug = "この Gradle テストをデバッグ";
const confirm = "Gradle テストのデバッグ確認";
const prepare = "prepareGradleTestDebug";
const launch: JavaRunPreview = {
  approval: "approval",
  path: source,
  cwd: "/repo",
  executable: "/jdk/bin/java",
  jdk: "21",
  version: "0".repeat(64),
  mode: "debug",
  args: [],
  breakpoints: [9],
  gradle: {
    directory: "/repo/app",
    executable: "/repo/gradlew",
    task: "test",
    className,
    method,
    execution: "gradle-run",
    report: path,
  },
};
const failure: JUnitTest = {
  name: method + "()",
  className,
  status: "failed",
  details: [
    {
      kind: "failure",
      type: "AssertionError",
      message: "",
      trace: "at example.AmountTest.rejectsNegativeAmount(AmountTest.java:9)",
    },
  ],
};
const trigger = () => screen.getByRole("button", { name: debug });
const start = () =>
  fireEvent.click(screen.getByRole("button", { name: "デバッグを開始" }));

beforeEach(() => vi.stubGlobal("crypto", webcrypto));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("単一メソッドのソース行が明らかな失敗だけを選べる", () => {
  expect(failedGradleMethod(failure, path)).toEqual(selection);
  expect(failedGradleMethod({ ...failure, status: "error" }, path)).toEqual(
    selection,
  );
  expect(
    failedGradleMethod({ ...failure, status: "passed" }, path),
  ).toBeUndefined();
  expect(failedGradleMethod(failure, "another.xml")).toBeUndefined();
  expect(
    failedGradleMethod({ ...failure, name: method + "[1]" }, path),
  ).toBeUndefined();
  const wrong = {
    ...failure.details[0],
    trace: "at example.AmountTest.anotherMethod(AmountTest.java:9)",
  };
  expect(
    failedGradleMethod({ ...failure, details: [wrong] }, path),
  ).toBeUndefined();
  expect(
    failedGradleMethod(
      { ...failure, details: [wrong, ...failure.details] },
      path,
    ),
  ).toEqual(selection);
});

const renderTestDebug = (started = vi.fn(), busy = false) =>
  render(
    <GradleTestDebug
      session="session"
      report={{ path, content: "<testsuite/>", busy, started }}
      selection={selection}
    />,
  );

test("取り消し応答が途切れても確認を閉じて操作ボタンへフォーカスを戻す", async () => {
  const invoke = vi.fn(async (key: string) => {
    if (key === prepare) return launch;
    throw Error("取消の応答なし");
  });
  vi.stubGlobal("grove", { invoke });
  renderTestDebug();
  fireEvent.click(trigger());
  const review = await screen.findByLabelText(confirm);
  expect(document.activeElement).toBe(review);
  expect(screen.getByText(source + ":9")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "取り消す" }));
  expect(document.activeElement).toBe(trigger());
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelJavaRunReview",
    "session",
    launch.approval,
  );
  expect(invoke.mock.calls.some(([key]) => key === "startJavaRun")).toBe(false);
});

test("確認中に画面を閉じると承認を取り消し、応答が途切れても再起動しない", async () => {
  const started = vi.fn();
  const invoke = vi.fn(async (key: string) => {
    if (key === prepare) return launch;
    throw Error("取消の応答なし");
  });
  vi.stubGlobal("grove", { invoke });
  const view = renderTestDebug(started);
  fireEvent.click(trigger());
  await screen.findByLabelText(confirm);
  await act(async () => view.unmount());
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelJavaRunReview",
    "session",
    launch.approval,
  );
  expect(started).not.toHaveBeenCalled();
});

test("確認画面を閉じた後で届いた承認は取り消す", async () => {
  const pending = deferred<JavaRunPreview>();
  const invoke = vi.fn(async (key: string) =>
    key === prepare ? pending.promise : undefined,
  );
  vi.stubGlobal("grove", { invoke });
  const view = renderTestDebug();
  fireEvent.click(trigger());
  await waitFor(() => expect(invoke).toHaveBeenCalled());
  view.unmount();
  await act(async () => pending.resolve(launch));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelJavaRunReview",
    "session",
    launch.approval,
  );
});

test("実行受付の応答を失ったとき実行IDを照合し、開始要求を繰り返さない", async () => {
  const started = vi.fn();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(launch)
    .mockRejectedValueOnce(Error("IPC 応答なし"))
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(Error("状態取得の IPC 応答なし"))
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ id: launch.gradle?.execution, phase: "paused" });
  vi.stubGlobal("grove", { invoke });
  renderTestDebug(started);
  fireEvent.click(trigger());
  await screen.findByLabelText(confirm);
  start();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "起動の応答が届きませんでした",
  );
  fireEvent.click(screen.getByRole("button", { name: "実行状態を確認" }));
  await waitFor(() => expect(started).toHaveBeenCalledWith(true));
  expect(invoke.mock.calls.filter(([key]) => key === "startJavaRun")).toEqual([
    ["startJavaRun", "session", launch.approval],
  ]);
});

test("開始不可を返した場合は確認を閉じ、次の承認を求める", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(launch)
    .mockResolvedValueOnce(false);
  vi.stubGlobal("grove", { invoke });
  renderTestDebug();
  fireEvent.click(trigger());
  await screen.findByLabelText(confirm);
  start();
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /起動できません/,
  );
  expect(screen.queryByLabelText(confirm)).toBeNull();
});

test.each([
  ["busy", "実行が終わってから"],
  ["jdk", "JDK 17"],
  ["gradle", "Linux"],
  ["changed", "レポートを読み直し"],
])("確認を拒否した理由を表示する %s", async (kind, message) => {
  vi.stubGlobal("grove", { invoke: vi.fn().mockResolvedValue({ kind }) });
  renderTestDebug();
  fireEvent.click(trigger());
  expect((await screen.findByRole("alert")).textContent).toContain(message);
});

test("起動受付より先に確認画面を閉じても受理された実行を更新する", async () => {
  const started = vi.fn();
  const pending = deferred<boolean>();
  const invoke = vi.fn(async (key: string) => {
    if (key === prepare) return launch;
    if (key === "startJavaRun") return pending.promise;
  });
  vi.stubGlobal("grove", { invoke });
  const view = renderTestDebug(started);
  fireEvent.click(trigger());
  await screen.findByLabelText(confirm);
  start();
  view.unmount();
  await act(async () => pending.resolve(true));
  expect(started).toHaveBeenCalledWith(false);
});

test("失われた起動結果は別の Java 実行に関連付けない", async () => {
  const started = vi.fn();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(launch)
    .mockRejectedValueOnce(Error("IPC 応答なし"))
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ id: "different-run", phase: "paused" });
  vi.stubGlobal("grove", { invoke });
  renderTestDebug(started);
  fireEvent.click(trigger());
  await screen.findByLabelText(confirm);
  start();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "起動は確認できませんでした",
  );
  expect(started).not.toHaveBeenCalled();
});

test("文書の版を計算している間に閉じると新しい起動確認を作らない", async () => {
  const digest = deferred<ArrayBuffer>();
  vi.stubGlobal("crypto", { subtle: { digest: () => digest.promise } });
  const invoke = vi.fn();
  vi.stubGlobal("grove", { invoke });
  const view = renderTestDebug();
  fireEvent.click(trigger());
  view.unmount();
  await act(async () => digest.resolve(new ArrayBuffer(32)));
  expect(invoke).not.toHaveBeenCalled();
});

test("確認を取得できない場合は操作を戻して失敗を知らせる", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn().mockRejectedValue(Error("IPC 応答なし")),
  });
  renderTestDebug();
  fireEvent.click(trigger());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "実行対象を確認できませんでした",
  );
  expect((trigger() as HTMLButtonElement).disabled).toBe(false);
});

test("既に実行中のセッションでは Gradle の起動確認を作らない", () => {
  const invoke = vi.fn();
  vi.stubGlobal("grove", { invoke });
  renderTestDebug(vi.fn(), true);
  expect((trigger() as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(trigger());
  expect(invoke).not.toHaveBeenCalled();
});
