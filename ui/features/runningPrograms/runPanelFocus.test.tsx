// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import type { RunningProgram } from "../../../src/modules/runningPrograms/summary.ts";
import { deferred } from "../../../test/deferred.ts";
import {
  useRunPanelFocus,
  type RunPanelReply,
  type RunPanelSelection,
} from "./runPanelFocus.ts";

const reportRun: RunningProgram = {
  executionId: "report-run-1",
  runner: "node",
  mode: "debug",
  phase: "paused",
  path: "report.js",
  sessionId: "report",
  sessionName: "レポート",
  worktree: "/worktrees/report",
};

const invoiceRun: RunningProgram = {
  ...reportRun,
  executionId: "invoice-run-1",
  path: "invoice.js",
  sessionId: "invoice",
  sessionName: "請求書",
  worktree: "/worktrees/invoice",
};

type RunState = Omit<RunPanelReply, "selection">;

function RunWorkspace({
  readState,
}: {
  readState: (program: RunningProgram) => Promise<RunState>;
}) {
  const [selection, setSelection] = useState<RunPanelSelection>();
  const [reply, setReply] = useState<RunPanelReply>();
  const [notice, setNotice] = useState<string>();
  const panel = useRunPanelFocus(selection, reply);

  function open(program: RunningProgram) {
    const selected: RunPanelSelection = {
      program,
      finish: (message) => {
        setSelection(undefined);
        setNotice(message);
      },
    };
    setNotice(undefined);
    setSelection(selected);
    void readState(program).then((state) =>
      setReply({ ...state, selection: selected }),
    );
  }

  return (
    <>
      <button type="button" onClick={() => open(reportRun)}>
        レポートの実行を開く
      </button>
      <label>
        依頼
        <textarea />
      </label>
      <button type="button" onClick={() => open(invoiceRun)}>
        請求書の実行を開く
      </button>
      <button type="button" onClick={() => setSelection(undefined)}>
        実行を開く操作を取り消す
      </button>
      {selection && <output>実行を確認しています。</output>}
      {notice && <p role="alert">{notice}</p>}
      <section ref={panel} tabIndex={-1} aria-label="Node.js の実行" />
    </>
  );
}

function setup() {
  const report = deferred<RunState>();
  const invoice = deferred<RunState>();
  render(
    <RunWorkspace
      readState={(program) =>
        program.sessionId === "report" ? report.promise : invoice.promise
      }
    />,
  );
  return {
    user: userEvent.setup(),
    reportChoice: screen.getByRole("button", {
      name: "レポートの実行を開く",
    }),
    invoiceChoice: screen.getByRole("button", {
      name: "請求書の実行を開く",
    }),
    panel: screen.getByRole("region", { name: "Node.js の実行" }),
    replyReport: (state: RunState) => act(async () => report.resolve(state)),
    replyInvoice: (state: RunState) => act(async () => invoice.resolve(state)),
  };
}

afterEach(cleanup);

it("選んだ一時停止中の実行が確認できると実行パネルにフォーカスする", async () => {
  const { user, reportChoice, panel, replyReport } = setup();

  await user.click(reportChoice);
  expect(document.activeElement).toBe(reportChoice);
  expect(screen.getByRole("status").textContent).toBe("実行を確認しています。");

  await replyReport({ runId: "report-run-1", phase: "paused" });

  expect(document.activeElement).toBe(panel);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("状態を待つ間に依頼欄に移ると応答後も続けて入力できる", async () => {
  const { user, reportChoice, replyReport } = setup();
  const request = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "依頼",
  });

  await user.click(reportChoice);
  await user.tab();
  await user.keyboard("未送信の依頼");

  await replyReport({ runId: "report-run-1", phase: "running" });
  await user.keyboard("を追記");

  expect(document.activeElement).toBe(request);
  expect(request.value).toBe("未送信の依頼を追記");
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("確認中にタブ移動して元の項目へ戻るとフォーカスを維持する", async () => {
  const { user, reportChoice, replyReport } = setup();

  await user.click(reportChoice);
  await user.tab();
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "依頼" }),
  );
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(reportChoice);

  await replyReport({ runId: "report-run-1", phase: "paused" });

  expect(document.activeElement).toBe(reportChoice);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("確認中のメッセージをクリックして選択行から離れるとフォーカスを移さない", async () => {
  const { user, reportChoice, replyReport } = setup();

  await user.click(reportChoice);
  await user.click(screen.getByRole("status"));
  expect(document.activeElement).toBe(document.body);

  await replyReport({ runId: "report-run-1", phase: "paused" });

  expect(document.activeElement).toBe(document.body);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("別の実行を選び直すと最初の応答を無視して新しい選択を開く", async () => {
  const {
    user,
    reportChoice,
    invoiceChoice,
    panel,
    replyReport,
    replyInvoice,
  } = setup();

  await user.click(reportChoice);
  await user.click(invoiceChoice);
  await replyReport({ runId: "report-run-1", phase: "paused" });

  expect(document.activeElement).toBe(invoiceChoice);
  expect(screen.getByRole("status").textContent).toBe("実行を確認しています。");
  expect(screen.queryByRole("alert")).toBeNull();

  await replyInvoice({ runId: "invoice-run-1", phase: "paused" });

  expect(document.activeElement).toBe(panel);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("実行を開く操作を取り消すと遅れて届いた失敗を表示しない", async () => {
  const { user, reportChoice, replyReport } = setup();
  const cancel = screen.getByRole("button", {
    name: "実行を開く操作を取り消す",
  });

  await user.click(reportChoice);
  await user.click(cancel);
  await replyReport({ failed: true });

  expect(document.activeElement).toBe(cancel);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each<[string, RunState]>([
  ["終了している", { runId: "report-run-1", phase: "finished" }],
  ["起動し直している", { runId: "report-run-2", phase: "running" }],
  ["状態が消えている", {}],
])("選んだ実行が%s場合は一覧の再読み込みを案内する", async (_, state) => {
  const { user, reportChoice, replyReport } = setup();

  await user.click(reportChoice);
  await replyReport(state);

  expect(document.activeElement).toBe(reportChoice);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe(
    "選んだ実行は終了したか、別の実行に切り替わりました。一覧を再読み込みしてください。",
  );
});

it("実行の状態を取得できないと同じ実行の選び直しを案内する", async () => {
  const { user, reportChoice, replyReport } = setup();

  await user.click(reportChoice);
  await replyReport({ failed: true });

  expect(document.activeElement).toBe(reportChoice);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe(
    "選んだ実行の状態を確認できませんでした。もう一度選んでください。",
  );
});

it.each(["入力", "IME 変換"])(
  "一覧から戻った依頼欄で%sを始めるとフォーカスが残る",
  async (action) => {
    const { user, reportChoice, replyReport } = setup();
    const request = screen.getByRole("textbox", { name: "依頼" });
    await user.click(request);
    fireEvent.click(reportChoice);
    expect(document.activeElement).toBe(request);
    if (action === "入力") await user.keyboard("続けて");
    else fireEvent.compositionStart(request);
    await replyReport({ runId: "report-run-1", phase: "paused" });
    expect(document.activeElement).toBe(request);
  },
);
