// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import auditReport from "../../../test/fixtures/pnpm-audit.json?raw";
import cleanReport from "../../../test/fixtures/pnpm-audit-clean.json?raw";
import apiFailure from "../../../test/fixtures/pnpm-audit-error.json?raw";
import { RunTasks } from "./RunTasks.tsx";

const props = {
  id: "session-a",
  repo: "repo",
  busy: false,
  done: () => {},
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function openAndLoad(path: string) {
  fireEvent.click(screen.getByRole("button", { name: "pnpm 監査レポート" }));
  fireEvent.change(
    screen.getByRole("textbox", { name: "監査レポートのパス" }),
    {
      target: { value: path },
    },
  );
  fireEvent.click(
    screen.getByRole("button", { name: "監査レポートを読み込む" }),
  );
}

it("ビルド・テストで作業ツリー内の保存済み pnpm 監査を開ける", async () => {
  const invoke = vi.fn(async (method: string) =>
    method === "read" ? auditReport : [],
  );
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} />);
  await screen.findByText(
    "この作業ツリーのルートには対応する設定がありません。",
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith("jobs", "session-a");
  openAndLoad("./audit.json");
  expect(
    await screen.findByText("grove-audit-leaf", { exact: true }),
  ).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    ["jobs", "session-a"],
    ["read", "session-a", "audit.json"],
  ]);
});

it("指摘を開くと影響を受ける版、深刻度、修正版、依存経路を確認できる", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (method: string) =>
      method === "read" ? auditReport : [],
    ),
  });
  render(<RunTasks {...props} />);
  openAndLoad("audit.json");
  fireEvent.click(await screen.findByText("grove-audit-leaf", { exact: true }));
  expect(screen.getByText("高")).toBeTruthy();
  expect(screen.getByText("1.1.0")).toBeTruthy();
  expect(screen.getByText("<1.2.0")).toBeTruthy();
  expect(screen.getByText(">=1.2.0")).toBeTruthy();
  expect(screen.getByText(/grove-audit-parent.*grove-audit-leaf/)).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});

it("記録が0件でも監査の成功や作業ツリーの版は確認できないと表示する", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (method: string) =>
      method === "read" ? cleanReport : [],
    ),
  });
  render(<RunTasks {...props} />);
  openAndLoad("audit.json");
  expect(
    await screen.findByText("レポートに記録された指摘は0件です。"),
  ).toBeTruthy();
  expect(
    screen.getByText(/監査時の作業ツリー、版、監査の成否は確認できません/),
  ).toBeTruthy();
});

it("集計に指摘があるのに明細が空の場合は0件と表示しない", async () => {
  const summaryOnly = JSON.parse(auditReport);
  summaryOnly.advisories = {};
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (method: string) =>
      method === "read" ? JSON.stringify(summaryOnly) : [],
    ),
  });
  render(<RunTasks {...props} />);
  openAndLoad("audit.json");
  expect(
    await screen.findByText("集計に指摘がありますが、明細はありません。"),
  ).toBeTruthy();
  expect(screen.queryByText("レポートに記録された指摘は0件です。")).toBeNull();
});

it("レジストリのエラー出力から URL を表示せず、pnpm の実行結果を確認できる", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (method: string) =>
      method === "read" ? apiFailure : [],
    ),
  });
  render(<RunTasks {...props} />);
  openAndLoad("audit.json");
  const error = await screen.findByRole("alert");
  expect(error.textContent).toMatch(/pnpm を実行した端末でエラーを確認/);
  expect(error.textContent).not.toContain("http");
  expect(screen.queryByText("レポートに記録された指摘は0件です。")).toBeNull();
});

it("別の作業ツリーを開くと以前の監査結果を表示しない", async () => {
  let finishOldRead!: (value: string) => void;
  const oldRead = new Promise<string>((resolve) => {
    finishOldRead = resolve;
  });
  const invoke = vi.fn(async (method: string, id: string) =>
    method === "read" ? (id === "session-a" ? oldRead : auditReport) : [],
  );
  vi.stubGlobal("grove", { invoke });
  const view = render(<RunTasks {...props} />);
  openAndLoad("old.json");
  expect(screen.getByText("監査レポートを読み込み中…")).toBeTruthy();
  view.rerender(<RunTasks {...props} id="session-b" />);
  openAndLoad("current.json");
  expect(
    await screen.findByText("grove-audit-leaf", { exact: true }),
  ).toBeTruthy();
  await act(async () => finishOldRead(cleanReport));
  expect(screen.queryByText("レポートに記録された指摘は0件です。")).toBeNull();
  expect(screen.getByText("grove-audit-leaf", { exact: true })).toBeTruthy();
  expect(invoke.mock.calls.filter(([method]) => method === "read")).toEqual([
    ["read", "session-a", "old.json"],
    ["read", "session-b", "current.json"],
  ]);
});

it("次の指摘ページで末尾を開き、依存経路の次ページを表示する", async () => {
  const report = JSON.parse(auditReport);
  const advisory = report.advisories["1001"];
  report.advisories = Object.fromEntries(
    Array.from({ length: 21 }, (_, index) => [
      String(index),
      {
        ...advisory,
        module_name: `package-${index}`,
        findings: [
          {
            version: "1.1.0",
            paths: Array.from(
              { length: 21 },
              (_, route) => `.>parent-${route}>package-${index}`,
            ),
          },
        ],
      },
    ]),
  );
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (method: string) =>
      method === "read" ? JSON.stringify(report) : [],
    ),
  });
  render(<RunTasks {...props} />);
  openAndLoad("audit.json");
  const nextPage = await screen.findByRole("button", {
    name: "次の指摘ページ",
  });
  expect(screen.queryByText("package-20", { exact: true })).toBeNull();
  expect(screen.queryByText(/parent-0/)).toBeNull();
  nextPage.focus();
  fireEvent.click(nextPage);
  const lastAdvisory = screen.getByRole("button", { name: /package-20/ });
  expect(document.activeElement).toBe(lastAdvisory);
  fireEvent.click(lastAdvisory);
  expect(screen.getByText(/parent-0.*package-20/)).toBeTruthy();
  expect(screen.queryByText(/parent-20/)).toBeNull();
  const nextPath = screen.getByRole("button", { name: "次の経路ページ" });
  nextPath.focus();
  fireEvent.click(nextPath);
  expect(document.activeElement).toBe(screen.getByText("1.1.0").parentElement);
  expect(screen.queryByText(/parent-0/)).toBeNull();
  expect(screen.getByText(/parent-20.*package-20/)).toBeTruthy();
});
