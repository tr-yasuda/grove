// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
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

function stubRerunDialog() {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
}

it("自分の履歴から現在のタスクと作業先を確認してから再実行する", async () => {
  stubRerunDialog();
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

const moduleTask = {
  cwd: "/work/session",
  tree: "b".repeat(40),
  job: {
    key: "c".repeat(64),
    command: "npm run test",
    script: "node --test invoice.test.js",
    group: "npm",
    modulePath: "packages/invoices",
    moduleVersion: "d".repeat(64),
  },
};

function rerunnableHistory(onStarted: () => void, blocked = false) {
  return (
    <ActivityLog
      events={[
        {
          ...event,
          jobResult: { ...event.jobResult!, taskKey: moduleTask.job.key },
        },
      ]}
      filter="Tools"
      taskRerun={{ session: event.sid, blocked, onStarted }}
    />
  );
}

function openRerunDialog() {
  fireEvent.click(screen.getByRole("button", { name: "再実行を確認" }));
  return screen.getByRole("dialog", { name: "現在の作業ツリーで再実行" });
}

it("履歴から子モジュールのコマンドとスクリプトを確認し、開始可能な状態で一度だけ再実行する", async () => {
  stubRerunDialog();
  const pending = deferred<typeof moduleTask>();
  const started = deferred<void>();
  const invoke = vi.fn(async (operation: string) => {
    if (operation === "previewTaskRerun") return pending.promise;
    if (operation === "rerunTask") return started.promise;
    throw new Error("Unexpected operation");
  });
  vi.stubGlobal("grove", { invoke });
  const onStarted = vi.fn();
  const view = render(rerunnableHistory(onStarted));
  const dialog = openRerunDialog();
  const run = within(dialog).getByRole("button", { name: "再実行する" });
  expect(within(dialog).getByText("タスクを確認中…")).toBeTruthy();
  expect(run).toHaveProperty("disabled", true);
  await act(async () => pending.resolve(moduleTask));
  expect(within(dialog).getByText("packages/invoices")).toBeTruthy();
  expect(
    within(dialog).getByText(/npm run test.*node --test invoice\.test\.js/u)
      .textContent,
  ).toBe("npm run test\nnode --test invoice.test.js");
  view.rerender(rerunnableHistory(onStarted, true));
  expect(run).toHaveProperty("disabled", true);
  fireEvent.click(run);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("previewTaskRerun", "work", 9);
  view.rerender(rerunnableHistory(onStarted));
  fireEvent.click(run);
  expect(run).toHaveProperty("disabled", true);
  fireEvent.click(run);
  expect(invoke.mock.calls).toEqual([
    ["previewTaskRerun", "work", 9],
    [
      "rerunTask",
      "work",
      9,
      moduleTask.job.key,
      moduleTask.tree,
      moduleTask.job.moduleVersion,
    ],
  ]);
  await act(async () => started.resolve());
  expect(onStarted).toHaveBeenCalledOnce();
  expect(
    screen.queryByRole("dialog", { name: "現在の作業ツリーで再実行" }),
  ).toBeNull();
});

it.each([
  [
    "タスク定義が変わった場合",
    undefined,
    "タスクの定義が変更されています。ビルド・テストから選び直してください。",
  ],
  [
    "確認が通信エラーになった場合",
    new Error("IPC unavailable"),
    "タスクを確認できませんでした。セッションの状態と作業ツリーを確認してください。",
  ],
] as const)(
  "%sは理由を表示し、履歴のコマンドを再実行しない",
  async (_case, failure, message) => {
    stubRerunDialog();
    const invoke = failure
      ? vi.fn().mockRejectedValue(failure)
      : vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("grove", { invoke });
    const onStarted = vi.fn();
    render(rerunnableHistory(onStarted));
    const dialog = openRerunDialog();
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      message,
    );
    const run = within(dialog).getByRole("button", { name: "再実行する" });
    expect(run).toHaveProperty("disabled", true);
    fireEvent.click(run);
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      "previewTaskRerun",
      "work",
      9,
    );
    expect(onStarted).not.toHaveBeenCalled();
  },
);

it("閉じた Gradle の確認は返答前でも取り消し、開始応答が失われたときは履歴の確認を案内する", async () => {
  stubRerunDialog();
  const gradleTask = {
    ...moduleTask,
    job: {
      ...moduleTask.job,
      group: "Gradle",
      command: "../gradlew --offline dependencies",
      script: undefined,
    },
    confirmation: "old-confirmation",
  };
  const late = deferred<typeof gradleTask>();
  const invoke = vi.fn(async (operation: string, ..._args: unknown[]) => {
    if (operation === "previewTaskRerun")
      return invoke.mock.calls.length === 1
        ? late.promise
        : { ...gradleTask, confirmation: "new-confirmation" };
    if (operation === "cancelGradleConfirmation")
      throw new Error("confirmation already expired");
    if (operation === "rerunTask") throw new Error("start response lost");
    throw new Error("Unexpected operation");
  });
  vi.stubGlobal("grove", { invoke });
  const onStarted = vi.fn();
  render(rerunnableHistory(onStarted));
  const first = openRerunDialog();
  fireEvent.click(within(first).getByRole("button", { name: "キャンセル" }));
  const current = openRerunDialog();
  expect(
    await within(current).findByText("../gradlew --offline dependencies"),
  ).toBeTruthy();
  await act(async () => late.resolve(gradleTask));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelGradleConfirmation",
    "work",
    "old-confirmation",
  );
  const run = within(current).getByRole("button", { name: "再実行する" });
  fireEvent.click(run);
  expect((await within(current).findByRole("alert")).textContent).toContain(
    "履歴で実行状況を確認してから",
  );
  expect(
    within(current).queryByText("../gradlew --offline dependencies"),
  ).toBeNull();
  expect(run).toHaveProperty("disabled", true);
  expect(onStarted).not.toHaveBeenCalled();
  expect(
    invoke.mock.calls.filter(([operation]) => operation === "rerunTask"),
  ).toEqual([
    [
      "rerunTask",
      "work",
      9,
      moduleTask.job.key,
      moduleTask.tree,
      moduleTask.job.moduleVersion,
      "new-confirmation",
    ],
  ]);
  fireEvent.click(within(current).getByRole("button", { name: "キャンセル" }));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelGradleConfirmation",
    "work",
    "new-confirmation",
  );
});

it.each([
  ["正常", undefined],
  ["通信エラー", new Error("response unavailable")],
] as const)(
  "閉じた再実行の受付応答が %s で返っても新しい確認を閉じない",
  async (_outcome, error) => {
    stubRerunDialog();
    const reply = deferred<Error | undefined>();
    const newPreview = deferred<typeof moduleTask>();
    let reviews = 0;
    const invoke = vi.fn(async (operation: string) => {
      if (operation === "previewTaskRerun")
        return ++reviews === 1 ? moduleTask : newPreview.promise;
      if (operation === "rerunTask") {
        const failure = await reply.promise;
        if (failure) throw failure;
        return;
      }
      throw new Error("Unexpected operation");
    });
    vi.stubGlobal("grove", { invoke });
    const onStarted = vi.fn();
    render(rerunnableHistory(onStarted));
    const first = openRerunDialog();
    expect(await within(first).findByText("packages/invoices")).toBeTruthy();
    fireEvent.click(within(first).getByRole("button", { name: "再実行する" }));
    fireEvent.click(within(first).getByRole("button", { name: "キャンセル" }));
    const current = openRerunDialog();
    await act(async () => reply.resolve(error));
    expect(onStarted).not.toHaveBeenCalled();
    expect(within(current).getByText("タスクを確認中…")).toBeTruthy();
    await act(async () => newPreview.resolve(moduleTask));
    expect(within(current).getByText("packages/invoices")).toBeTruthy();
  },
);

it.each([
  ["定義変更", undefined],
  ["通信エラー", new Error("preview response unavailable")],
] as const)(
  "閉じた確認に %s の応答が届いても、開き直した子モジュールの確認を保つ",
  async (_outcome, error) => {
    stubRerunDialog();
    const reply = deferred<Error | undefined>();
    let reviews = 0;
    const invoke = vi.fn(async (operation: string) => {
      if (operation !== "previewTaskRerun")
        throw new Error("Unexpected operation");
      if (++reviews > 1) return moduleTask;
      const failure = await reply.promise;
      if (failure) throw failure;
      return;
    });
    vi.stubGlobal("grove", { invoke });
    const onStarted = vi.fn();
    render(rerunnableHistory(onStarted));
    const first = openRerunDialog();
    expect(within(first).getByText("タスクを確認中…")).toBeTruthy();
    fireEvent.click(within(first).getByRole("button", { name: "キャンセル" }));
    const current = openRerunDialog();
    expect(await within(current).findByText("packages/invoices")).toBeTruthy();
    await act(async () => reply.resolve(error));
    expect(within(current).queryByRole("alert")).toBeNull();
    expect(
      within(current).getByRole("button", { name: "再実行する" }),
    ).toHaveProperty("disabled", false);
    expect(invoke.mock.calls).toEqual([
      ["previewTaskRerun", "work", 9],
      ["previewTaskRerun", "work", 9],
    ]);
    expect(onStarted).not.toHaveBeenCalled();
  },
);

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

const karmaRunId = "6a3d4056-4910-45f8-b360-052c998886c8";
const karmaEvent: Entry = {
  ...event,
  text: "karma fixture",
  jobResult: {
    ...event.jobResult!,
    command: "npm run test:browser",
    locations: [],
    summary: undefined,
    karma: {
      status: "testsFailed",
      passed: 1,
      failed: 1,
      skipped: 0,
      errors: 0,
      suiteErrors: 0,
      countMismatch: false,
      runId: karmaRunId,
    },
  },
};

it("タスク結果から同じ実行のテスト名と失敗の詳細を開く", async () => {
  const invoke = vi.fn().mockResolvedValue([
    { name: "renders", className: "Invoice", status: "passed", details: [] },
    {
      name: "rejects",
      className: "Invoice",
      status: "failed",
      details: [
        {
          kind: "failure",
          type: "",
          message: "",
          trace: "Expected value to equal 42",
        },
      ],
    },
  ]);
  vi.stubGlobal("grove", { invoke });
  render(
    <ActivityLog
      events={[karmaEvent]}
      filter="Tools"
      karmaRunIds={[karmaRunId]}
    />,
  );
  expect(screen.getByText(/成功 1.*失敗 1/)).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Karma のテスト結果を開く" }),
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "karmaResult",
    "work",
    karmaRunId,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "失敗とエラーのみ" }),
  );
  expect(screen.queryByText("renders")).toBeNull();
  const failure = await screen.findByText("rejects");
  fireEvent.click(failure.closest("summary")!);
  expect(await screen.findByText("Expected value to equal 42")).toBeTruthy();
});

it("詳細の保持期間を過ぎても履歴の結果を確認できる", async () => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  render(
    <ActivityLog
      events={[karmaEvent]}
      filter="Activity"
      karmaRunIds={[karmaRunId]}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Karma のテスト結果を開く" }),
  );
  expect(await screen.findByText(/詳細の保持期間を過ぎています/)).toBeTruthy();
  expect(screen.getByText(/成功 1.*失敗 1/)).toBeTruthy();
});

it("ブラウザーエラーと件数の食い違いを一緒に表示する", () => {
  const browserFailure: Entry = {
    ...karmaEvent,
    jobResult: {
      ...karmaEvent.jobResult!,
      karma: {
        status: "suiteError",
        passed: 0,
        failed: 0,
        skipped: 0,
        errors: 0,
        suiteErrors: 1,
        countMismatch: true,
      },
    },
  };
  render(<ActivityLog events={[browserFailure]} filter="Activity" />);
  expect(screen.getByText(/ブラウザーでエラー/)).toBeTruthy();
  expect(screen.getByText(/XML の集計値が明細と一致しません/)).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "Karma のテスト結果を開く" }),
  ).toBeNull();
});

it("閉じた結果の遅い応答を表示せず、読み取りエラーの後に開き直せる", async () => {
  const late = deferred<unknown[]>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(late.promise)
    .mockRejectedValueOnce(Error("response lost"))
    .mockResolvedValueOnce([
      { name: "new result", className: "", status: "passed", details: [] },
    ]);
  vi.stubGlobal("grove", { invoke });
  render(
    <ActivityLog
      events={[karmaEvent]}
      filter="Activity"
      karmaRunIds={[karmaRunId]}
    />,
  );
  const open = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Karma のテスト結果を開く" }),
    );
  const close = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Karma のテスト結果を閉じる" }),
    );
  open();
  expect(screen.getByText("詳細を読み込み中…")).toBeTruthy();
  close();
  open();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "詳細を読み込めませんでした",
  );
  await act(async () =>
    late.resolve([
      { name: "stale", className: "", status: "passed", details: [] },
    ]),
  );
  expect(screen.queryByText("stale")).toBeNull();
  close();
  open();
  expect(await screen.findByText("new result")).toBeTruthy();
});

it("履歴の集計を保ったまま破棄された詳細を隠し、保留中の応答も表示しない", async () => {
  const late = deferred<unknown[]>();
  const retainedDetail = {
    name: "visible detail",
    className: "",
    status: "passed",
    details: [],
  };
  const invoke = vi
    .fn()
    .mockResolvedValueOnce([retainedDetail])
    .mockReturnValueOnce(late.promise);
  vi.stubGlobal("grove", { invoke });
  const otherRun = "c231a397-f474-4c61-8aea-56fcfcd76fbd";
  const otherEvent: Entry = {
    ...karmaEvent,
    seq: karmaEvent.seq + 1,
    text: "2nd karma fixture",
    jobResult: {
      ...karmaEvent.jobResult!,
      karma: {
        ...karmaEvent.jobResult!.karma!,
        runId: otherRun,
      } as NonNullable<Entry["jobResult"]>["karma"],
    },
  };
  const events = [karmaEvent, otherEvent];
  const { rerender } = render(
    <ActivityLog
      events={events}
      filter="Activity"
      karmaRunIds={[karmaRunId, otherRun]}
    />,
  );
  const open = screen.getAllByRole("button", {
    name: "Karma のテスト結果を開く",
  });
  fireEvent.click(open[0]);
  expect(await screen.findByText("visible detail")).toBeTruthy();
  fireEvent.click(open[1]);
  expect(screen.getByText("詳細を読み込み中…")).toBeTruthy();

  rerender(
    <ActivityLog events={events} filter="Activity" karmaRunIds={[otherRun]} />,
  );
  expect(screen.queryByText("visible detail")).toBeNull();
  expect(screen.getByText("詳細を読み込み中…")).toBeTruthy();
  expect(screen.getAllByText(/成功 1.*失敗 1/)).toHaveLength(2);

  rerender(<ActivityLog events={events} filter="Activity" />);
  await act(async () =>
    late.resolve([{ ...retainedDetail, name: "late detail" }]),
  );
  expect(screen.queryByText("late detail")).toBeNull();
  expect(screen.getAllByText(/詳細の保持期間を過ぎています/)).toHaveLength(2);
});
