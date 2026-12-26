// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RunTasks } from "./RunTasks.tsx";

const props = { id: "session-a", repo: "repo", busy: false, done: () => {} };
const pathLabel = "JUnit XML のパス";
const openReport = () =>
  fireEvent.click(screen.getByRole("button", { name: "JUnit XML レポート" }));
const setReportPath = (value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: pathLabel }), {
    target: { value },
  });
const loadReport = () =>
  fireEvent.click(screen.getByRole("button", { name: "JUnit XML を読み込む" }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("ビルド・テストから作業ツリーのJUnit XMLを読み込む", async () => {
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) =>
    key === "read"
      ? '<testsuite name="example.TotalsTest"><testcase name="calculates totals" /></testsuite>'
      : [],
  );
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} />);
  openReport();
  setReportPath("./build/test-results/test/TEST-example.TotalsTest.xml");
  loadReport();
  expect(await screen.findByText("calculates totals")).toBeTruthy();
  expect(screen.getByText("成功 1")).toBeTruthy();
  expect(invoke.mock.calls.filter(([key]) => key === "read")).toEqual([
    [
      "read",
      "session-a",
      "build/test-results/test/TEST-example.TotalsTest.xml",
    ],
  ]);
});

it("失敗とエラーに絞り、例外を文字列で表示して同じパスを再読込する", async () => {
  let xml = `<testsuites><testsuite name="example.InvoiceTest">
    <testcase name="completed"/>
    <testcase name="negative amount">
      <failure message="expected &lt;img src=&quot;./target&quot;&gt;" type="AssertionError"><![CDATA[at InvoiceTest.java:24]]></failure>
    </testcase>
    <testcase name="missing rate"><error type="IllegalStateException">rate not available</error></testcase>
    <testcase name="network test"><skipped message="offline"/></testcase>
  </testsuite></testsuites>`;
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) =>
    key === "read" ? xml : [],
  );
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} />);
  openReport();
  setReportPath("target/surefire-reports/TEST-example.InvoiceTest.xml");
  loadReport();
  expect(await screen.findByText("スキップ 1")).toBeTruthy();
  const failures = screen.getByRole("button", { name: "失敗とエラーのみ" });
  fireEvent.click(failures);
  expect(screen.queryByText("completed")).toBeNull();
  expect(screen.queryByText("network test")).toBeNull();
  expect(screen.getByText("missing rate")).toBeTruthy();
  fireEvent.click(screen.getByText("negative amount"));
  expect(screen.getByText('expected <img src="./target">')).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText("at InvoiceTest.java:24").closest("a")).toBeNull();

  xml = '<testsuite><testcase name="fixed amount"/></testsuite>';
  fireEvent.click(
    screen.getByRole("button", { name: "JUnit XML を再読み込み" }),
  );
  expect(await screen.findByText("fixed amount")).toBeTruthy();
  expect(screen.queryByText("negative amount")).toBeNull();
});

it("別の作業ツリーや閉じたパネルへ読み込み結果を戻さない", async () => {
  let resolveRead!: (text: string) => void;
  const pending = new Promise<string>((resolve) => {
    resolveRead = resolve;
  });
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) =>
    key === "read" ? pending : [],
  );
  vi.stubGlobal("grove", { invoke });
  const view = render(<RunTasks {...props} />);
  openReport();
  setReportPath("old.xml");
  loadReport();
  expect(screen.getByText("JUnit XML を読み込み中…")).toBeTruthy();
  openReport();
  openReport();
  expect(
    (screen.getByRole("textbox", { name: pathLabel }) as HTMLInputElement)
      .value,
  ).toBe("");
  view.rerender(<RunTasks {...props} id="session-b" />);
  openReport();
  await act(async () =>
    resolveRead('<testsuite><testcase name="old output"/></testsuite>'),
  );
  expect(screen.queryByText("old output")).toBeNull();
  expect(invoke.mock.calls.filter(([key]) => key === "read")).toEqual([
    ["read", "session-a", "old.xml"],
  ]);
});

it("ページの末尾まで読め、クラス名の絞り込みで最初のページに戻る", async () => {
  const xml =
    "<testsuite>" +
    Array.from(
      { length: 31 },
      (_, index) =>
        `<testcase name="test-${index}" classname="example.Class${index}"/>`,
    ).join("") +
    "</testsuite>";
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (key: string) => (key === "read" ? xml : [])),
  });
  render(<RunTasks {...props} />);
  openReport();
  setReportPath("suite.xml");
  loadReport();
  const next = await screen.findByRole("button", { name: "次のページ" });
  expect(screen.queryByText("test-30")).toBeNull();
  fireEvent.click(next);
  expect(screen.getByText("test-30")).toBeTruthy();
  fireEvent.change(
    screen.getByRole("textbox", { name: "テスト名やクラス名で絞り込む" }),
    {
      target: { value: "CLASS2" },
    },
  );
  expect(screen.getByText("test-2")).toBeTruthy();
  expect(screen.queryByText("test-30")).toBeNull();
});

it("再試行でスキップされたテストの過去の失敗を成功と表示しない", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (key: string) =>
      key === "read"
        ? '<testsuite tests="2" failures="1"><testcase name="conditional"><flakyFailure/><skipped/></testcase></testsuite>'
        : [],
    ),
  });
  render(<RunTasks {...props} />);
  openReport();
  setReportPath("suite.xml");
  loadReport();
  expect(await screen.findByText("スキップ 1")).toBeTruthy();
  expect(screen.getByText(/XML の集計値と明細の件数が異なります/)).toBeTruthy();
  fireEvent.click(screen.getByText("conditional"));
  expect(screen.getByText("以前の試行で失敗")).toBeTruthy();
});

it("TODOと未実行を区別し、失敗への絞り込みから除外する", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (key: string) =>
      key === "read"
        ? `<testsuite tests="3" failures="1" disabled="1" skipped="0">
          <testcase name="planned">
            <skipped type="todo" message="waiting for fix"/>
            <failure message="planned failure">at todo.test.mjs:2:60</failure>
          </testcase>
          <testcase name="disabled" status="notrun" result="suppressed"/>
          <testcase name="failed"><failure message="ordinary failure"/></testcase>
        </testsuite>`
        : [],
    ),
  });
  render(<RunTasks {...props} />);
  openReport();
  setReportPath("suite.xml");
  loadReport();
  expect(await screen.findByText("TODO 1")).toBeTruthy();
  expect(screen.getByText("未実行 1")).toBeTruthy();
  expect(screen.getByText("失敗 1")).toBeTruthy();
  fireEvent.click(screen.getByText("planned"));
  expect(screen.getByText("at todo.test.mjs:2:60")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "失敗とエラーのみ" }));
  expect(screen.getByText("failed")).toBeTruthy();
  expect(screen.queryByText("planned")).toBeNull();
  expect(screen.queryByText("disabled")).toBeNull();
});
