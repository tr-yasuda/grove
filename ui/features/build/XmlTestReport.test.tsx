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
import { RunTasks } from "./RunTasks.tsx";

const props = { id: "session-a", repo: "repo", busy: false, done: () => {} };
const pathLabel = "XML レポートのパス";
const openReport = () =>
  fireEvent.click(screen.getByRole("button", { name: "XML テストレポート" }));
const setReportPath = (value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: pathLabel }), {
    target: { value },
  });
const loadReport = () =>
  fireEvent.click(screen.getByRole("button", { name: "XML を読み込む" }));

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
  expect(
    (await screen.findByText("at InvoiceTest.java:24")).closest("a"),
  ).toBeNull();

  xml = '<testsuite><testcase name="fixed amount"/></testsuite>';
  fireEvent.click(screen.getByRole("button", { name: "XML を再読み込み" }));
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
  expect(screen.getByText("XML を読み込み中…")).toBeTruthy();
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
  expect(await screen.findByText("at todo.test.mjs:2:60")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "失敗とエラーのみ" }));
  expect(screen.getByText("failed")).toBeTruthy();
  expect(screen.queryByText("planned")).toBeNull();
  expect(screen.queryByText("disabled")).toBeNull();
});

it("ビルド・テストからTestNG XMLの失敗を開いて例外を確認できる", async () => {
  const xml = `<testng-results total="1" passed="0" failed="1" skipped="0" ignored="0">
    <suite name="Invoice suite"><test name="Validation"><class name="example.InvoiceTest">
      <test-method name="validatesAmount" status="FAIL">
        <exception class="java.lang.AssertionError">
          <message><![CDATA[amount must be non-negative]]></message>
          <full-stacktrace><![CDATA[at example.InvoiceTest.validatesAmount(InvoiceTest.java:24)]]></full-stacktrace>
        </exception>
      </test-method>
    </class></test></suite>
  </testng-results>`;
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) =>
    key === "read" ? xml : [],
  );
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} />);
  openReport();
  setReportPath("test-output/testng-results.xml");
  loadReport();
  fireEvent.click(await screen.findByText("validatesAmount"));
  expect(screen.getByText("失敗 1")).toBeTruthy();
  expect(screen.getByText("java.lang.AssertionError")).toBeTruthy();
  expect(screen.getByText("amount must be non-negative")).toBeTruthy();
  expect(
    (await screen.findByLabelText("スタックトレース")).textContent,
  ).toContain("InvoiceTest.java:24");
  expect(invoke.mock.calls.filter(([key]) => key === "read")).toEqual([
    ["read", "session-a", "test-output/testng-results.xml"],
  ]);
});

it("TestNGの設定失敗、再試行前、同名のデータ行を見分けられる", async () => {
  const xml = `<testng-results total="5" ignored="1" passed="1" failed="1" skipped="1" retried="1">
    <suite name="Invoice suite"><test name="Validation"><class name="InvoiceTest" package="example">
      <test-method name="prepareInvoices" is-config="true" status="FAIL">
        <exception class="ConnectionError"><message>database unavailable</message></exception>
      </test-method>
      <test-method name="validatesAmount" status="PASS">
        <params><param index="0"><value><![CDATA[accepted]]></value></param></params>
      </test-method>
      <test-method name="validatesAmount" status="FAIL">
        <params><param index="0"><value><![CDATA[<img src="x">]]></value></param></params>
      </test-method>
      <test-method name="refreshesTaxes" status="SKIP" retried="true">
        <exception class="TransientError"><message>timeout</message></exception>
      </test-method>
      <test-method name="updatesRates" status="SKIP"/>
    </class></test></suite>
  </testng-results>`;
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (key: string) => (key === "read" ? xml : [])),
  });
  render(<RunTasks {...props} />);
  openReport();
  setReportPath("test-output/testng-results.xml");
  loadReport();
  const counts = within(
    await screen.findByRole("list", { name: "テスト実行記録" }),
  );
  for (const label of ["成功 1", "失敗 1", "スキップ 1", "再試行前 1"]) {
    expect(counts.getByText(label)).toBeTruthy();
  }
  expect(screen.getByText("対象外（集計のみ） 1")).toBeTruthy();
  expect(counts.queryByText(/対象外/)).toBeNull();
  const configuration = within(
    screen.getByRole("list", { name: "設定メソッド" }),
  );
  expect(configuration.getByText("失敗 1")).toBeTruthy();
  expect(screen.queryByText(/XML の集計値と明細の件数が異なります/)).toBeNull();
  expect(screen.getAllByText("validatesAmount")).toHaveLength(2);
  const query = screen.getByRole("textbox", {
    name: "テスト名・クラス名・インスタンス名で絞り込む",
  });
  fireEvent.change(query, { target: { value: "example.Missing" } });
  expect(screen.queryByText("validatesAmount")).toBeNull();
  fireEvent.change(query, { target: { value: "example.InvoiceTest" } });
  expect(screen.getAllByText("validatesAmount")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "失敗とエラーのみ" }));
  expect(screen.getAllByText("validatesAmount")).toHaveLength(1);
  expect(screen.queryByText("refreshesTaxes")).toBeNull();
  expect(screen.queryByText("updatesRates")).toBeNull();
  const failedDataRow = screen.getByText("validatesAmount").closest("summary");
  expect(failedDataRow?.textContent).toContain("<img src");
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.click(screen.getByText("prepareInvoices"));
  expect(screen.getByText("database unavailable")).toBeTruthy();
});

it("TestNGの集計に失敗があり明細が空の場合に集計の不一致を表示する", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (key: string) =>
      key === "read"
        ? '<testng-results failed="1" passed="0" skipped="0" total="1"/>'
        : [],
    ),
  });
  render(<RunTasks {...props} />);
  openReport();
  setReportPath("test-output/testng-results.xml");
  loadReport();
  expect(
    await screen.findByText(/XML の集計値と明細の件数が異なります/),
  ).toBeTruthy();
  expect(screen.getByText("XML にテストケースがありません。")).toBeTruthy();
  expect(screen.queryByText("成功 0")).toBeNull();
});

it("同じTestNGレポートを別の作業ツリーで開いても遅れた読み込み結果を混ぜない", async () => {
  let resolveOld!: (text: string) => void;
  const oldRead = new Promise<string>((resolve) => {
    resolveOld = resolve;
  });
  const report = (name: string) =>
    `<testng-results><suite><test><class><test-method name="${name}" status="PASS"/></class></test></suite></testng-results>`;
  const invoke = vi.fn(async (key: string, id: string) => {
    if (key !== "read") return [];
    return id === "session-a" ? oldRead : report("new tree output");
  });
  vi.stubGlobal("grove", { invoke });
  const view = render(<RunTasks {...props} />);
  openReport();
  setReportPath("test-output/testng-results.xml");
  loadReport();
  view.rerender(<RunTasks {...props} id="session-b" />);
  openReport();
  setReportPath("test-output/testng-results.xml");
  loadReport();
  expect(await screen.findByText("new tree output")).toBeTruthy();
  await act(async () => resolveOld(report("old tree output")));
  expect(screen.queryByText("old tree output")).toBeNull();
  expect(screen.getByText("new tree output")).toBeTruthy();
});

it("TestNGの同名メソッドをインスタンス名の表示と検索で区別する", async () => {
  const xml = `<testng-results total="2" passed="2" skipped="0" failed="0">
    <suite name="Database"><test name="Connectivity"><class name="example.Backend">
      <test-method name="canConnect" test-instance-name="postgres" status="PASS"/>
      <test-method name="canConnect" test-instance-name="mysql" status="PASS"/>
    </class></test></suite>
  </testng-results>`;
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (key: string) => (key === "read" ? xml : [])),
  });
  render(<RunTasks {...props} />);
  openReport();
  setReportPath("test-output/testng-results.xml");
  loadReport();
  expect(await screen.findByText(/example\.Backend · postgres/)).toBeTruthy();
  expect(screen.getByText(/example\.Backend · mysql/)).toBeTruthy();
  expect(screen.getAllByText("canConnect")).toHaveLength(2);
  const query = screen.getByRole("textbox", {
    name: "テスト名・クラス名・インスタンス名で絞り込む",
  });
  fireEvent.change(query, { target: { value: "POSTGRES" } });
  expect(screen.getAllByText("canConnect")).toHaveLength(1);
  expect(screen.getByText(/example\.Backend · postgres/)).toBeTruthy();
  expect(screen.queryByText(/example\.Backend · mysql/)).toBeNull();
});
