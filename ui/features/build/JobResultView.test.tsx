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
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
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

it("失敗テストを名前で絞り込み、選んだテストの実行前の宣言行を開く", async () => {
  const invoke = vi.fn().mockResolvedValue({
    exists: true,
    text: "describe('Invoice', () => {\n  test('returns pending', run);\n});",
  });
  vi.stubGlobal("grove", { invoke });
  const testResult = {
    ...event.jobResult!,
    testRunId: "11111111-1111-4111-8111-111111111111",
    testFailures: {
      total: 3,
      entries: [
        {
          name: "Invoice sends invoice",
          location: { path: "billing/sent.test.ts", line: 3 },
        },
        {
          name: "Invoice returns pending",
          location: { path: "billing/pending.test.ts", line: 2 },
        },
        { name: "Invoice records retry" },
      ],
    },
  };
  render(
    <ActivityLog
      events={[{ ...event, jobResult: testResult }]}
      filter="Activity"
    />,
  );
  const filter = screen.getByRole("searchbox", { name: "テスト名で絞り込む" });
  fireEvent.change(filter, { target: { value: "RETURNS" } });
  expect(screen.queryByText("Invoice sends invoice")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: /Invoice returns pending/ }),
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "testSource",
    "work",
    testResult.testRunId,
    revision,
    "billing/pending.test.ts",
  );
  expect((await screen.findByText(/2 test\('returns pending'/)).tagName).toBe(
    "MARK",
  );
  expect(screen.getByText("実行前のコード")).toBeTruthy();
  fireEvent.change(filter, { target: { value: "retry" } });
  expect(screen.getByText("Invoice records retry")).toBeTruthy();
  expect(screen.getByText("宣言位置を取得できませんでした")).toBeTruthy();
  fireEvent.change(filter, { target: { value: "does-not-exist" } });
  expect(screen.getByText("一致する失敗テストがありません")).toBeTruthy();
});

it("宣言位置を押したときに前後のファイルが変わっていれば、理由を表示する", async () => {
  const invoke = vi.fn().mockResolvedValue({ unavailable: "changed" });
  vi.stubGlobal("grove", { invoke });
  const testResult = {
    ...event.jobResult!,
    testRunId: "11111111-1111-4111-8111-111111111111",
    testFailures: {
      total: 1,
      entries: [
        {
          name: "Invoice changed",
          location: { path: "invoice.test.ts", line: 2 },
        },
      ],
    },
  };
  render(
    <ActivityLog
      events={[{ ...event, jobResult: testResult }]}
      filter="Activity"
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /Invoice changed.*レポートの宣言位置/ }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "実行前後の Git スナップショットでファイルが異なる",
  );
  expect(document.querySelector("mark")).toBeNull();
});

it("省略された名前の先頭と末尾で同じ失敗を絞り込み、宣言を開ける", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValue({ exists: true, text: "one\ntest('long name', run);" });
  vi.stubGlobal("grove", { invoke });
  const jobResult = {
    ...event.jobResult!,
    testRunId: "11111111-1111-4111-8111-111111111111",
    testFailures: {
      total: 1,
      entries: [
        {
          name: "Invoice start",
          nameEnding: "tail preserved",
          location: { path: "invoice.test.ts", line: 2 },
        },
      ],
    },
  };
  render(<ActivityLog events={[{ ...event, jobResult }]} filter="Activity" />);
  const filter = screen.getByRole("searchbox", { name: "テスト名で絞り込む" });
  const getFailure = () =>
    screen.getByRole("button", { name: /Invoice start…tail preserved/ });
  expect(screen.getByText(/省略.*表示されている先頭と末尾/)).toBeTruthy();
  for (const value of ["START", "TAIL"]) {
    fireEvent.change(filter, { target: { value } });
    expect(getFailure()).toBeTruthy();
  }
  fireEvent.click(getFailure());
  expect((await screen.findByText("2 test('long name', run);")).tagName).toBe(
    "MARK",
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "testSource",
    "work",
    jobResult.testRunId,
    revision,
    "invoice.test.ts",
  );
  fireEvent.change(filter, { target: { value: "starttail" } });
  expect(screen.getByText("一致する失敗テストがありません")).toBeTruthy();
});

it("自分の履歴から現在のタスクと作業先を確認してから再実行する", async () => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  const taskKey = "c".repeat(64);
  const tree = "b".repeat(40);
  const result = { ...event.jobResult!, taskKey };
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      cwd: "/work/session",
      tree,
      job: { key: taskKey, command: "make test", group: "Make" },
    })
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal("grove", { invoke });
  const onTaskRerun = vi.fn();
  render(
    <ActivityLog
      events={[{ ...event, jobResult: result }]}
      filter="Tools"
      taskRerun={{ session: "work", blocked: false, onStarted: onTaskRerun }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "再実行を確認" }));
  const dialog = await screen.findByRole("dialog", {
    name: "現在の作業ツリーで再実行",
  });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("previewTaskRerun", "work", 9);
  expect(await screen.findByText("/work/session")).toBeTruthy();
  expect(dialog.textContent).toContain("make test");
  fireEvent.click(screen.getByRole("button", { name: "再実行する" }));
  await act(async () => {});
  expect(invoke).toHaveBeenLastCalledWith(
    "rerunTask",
    "work",
    9,
    taskKey,
    tree,
  );
  expect(onTaskRerun).toHaveBeenCalledOnce();
});

it("Gradle のツリーを先頭から読み、起動出力を履歴から展開できる", () => {
  const startup = "Welcome to Gradle\n\n> Task :app:dependencies\n\n";
  const graph =
    "Project ':app'\n+--- demo:common:1 -> 2\n\\--- demo:missing:1 FAILED\n";
  const reportEvent: Entry = {
    ...event,
    jobResult: {
      command: "../gradlew dependencies",
      state: "completed",
      locations: [],
      revision,
      gradleDependencies: {
        query: { modulePath: "app" },
        stdout: startup + graph,
        stdoutTruncated: false,
        stderr: "",
        stderrTruncated: false,
        resolutionFailed: true,
      },
    },
  };
  render(<ActivityLog events={[reportEvent]} filter="Tools" />);
  expect(screen.getByRole("region", { name: "標準出力" }).textContent).toBe(
    graph,
  );
  const startupDisclosure = screen.getByText("Gradle の起動出力");
  expect(startupDisclosure.closest("details")?.open).toBe(false);
  fireEvent.click(startupDisclosure);
  expect(startupDisclosure.closest("details")?.open).toBe(true);
  expect(screen.getByText(/Welcome to Gradle/u).textContent).toBe(startup);
});

it("Gradle が出した採用理由と解決失敗へ移動し、レポート本文を保つ", () => {
  const reasons = "   Selection reasons:";
  const failed = "demo:missing:1 FAILED";
  const stdout = [
    "demo:common:2",
    "  Variant runtime:",
    reasons,
    "      - By conflict resolution: between versions 1 and 2",
    "demo:common:1 -> 2",
    "\\--- demo:parent:1",
    failed,
  ].join("\n");
  const result = {
    ...event.jobResult!,
    gradleDependencies: {
      query: { configuration: "runtimeClasspath", dependency: "demo" },
      stdout,
      stdoutTruncated: false,
      stderr: "",
      stderrTruncated: false,
      resolutionFailed: true,
    },
  };
  const { rerender } = render(
    <ActivityLog events={[{ ...event, jobResult: result }]} filter="Tools" />,
  );
  fireEvent.click(screen.getByRole("button", { name: "採用理由へ移動" }));
  expect(document.activeElement?.textContent).toBe(reasons);
  fireEvent.click(screen.getByRole("button", { name: "解決失敗へ移動" }));
  expect(document.activeElement?.textContent).toBe(failed);
  expect(screen.getByRole("region", { name: "標準出力" }).textContent).toBe(
    stdout,
  );

  const truncated = {
    ...result,
    gradleDependencies: {
      ...result.gradleDependencies,
      stdout: "demo:common:2\nBUILD FAILED\n",
      stdoutTruncated: true,
    },
  };
  rerender(
    <ActivityLog
      events={[{ ...event, seq: event.seq + 1, jobResult: truncated }]}
      filter="Tools"
    />,
  );
  expect(screen.queryByRole("button", { name: "採用理由へ移動" })).toBeNull();
  expect(screen.queryByRole("button", { name: "解決失敗へ移動" })).toBeNull();
  expect(
    screen.getByText("Gradle は依存関係の解決に失敗した項目を報告しました。"),
  ).toBeTruthy();
});
