// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { RunTasks } from "./RunTasks.tsx";

const revision = "1".repeat(40);
const report = JSON.stringify({
  version: "2.1.0",
  runs: [
    {
      tool: { driver: { name: "lint" } },
      results: [
        {
          ruleId: "no-ternary",
          level: "error",
          message: { text: "分岐を見直してください" },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: "src/App.java" },
                region: { startLine: 2 },
              },
            },
          ],
        },
      ],
    },
  ],
});

beforeAll(async () => {
  await import("./SarifSourceEditor.tsx");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("版が不明でも指摘を読み、指定したコミットのソースを開く", async () => {
  stubMonacoEnvironment();
  const invoke = vi.fn(async (method: string) => {
    if (method === "read") return report;
    if (method === "sarifSource")
      return { text: "class App {\n  boolean declared = true;\n}" };
    return [];
  });
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks id="session" repo="repo" busy={false} done={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "SARIF レポート" }));
  fireEvent.change(screen.getByRole("textbox", { name: "SARIF のパス" }), {
    target: { value: "./analysis.sarif" },
  });
  fireEvent.click(screen.getByRole("button", { name: "SARIF を読み込む" }));
  expect(await screen.findByText("分岐を見直してください")).toBeTruthy();
  expect(screen.getByText("解析時の版は未確認です。")).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("read", "session", "analysis.sarif");
  expect(invoke.mock.calls.some(([method]) => method === "sarifSource")).toBe(
    false,
  );

  fireEvent.change(
    screen.getByRole("textbox", { name: "既知の解析コミット ID" }),
    {
      target: { value: revision },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "指定版を使う" }));
  fireEvent.click(
    screen.getByRole("button", { name: "src/App.java:2 を開く" }),
  );
  await screen.findByLabelText("解析時のソース（読み取り専用）");
  const [source] = editor.getEditors();
  expect(source.getValue()).toBe("class App {\n  boolean declared = true;\n}");
  expect(source.getSelection()?.startLineNumber).toBe(2);
  expect(source.getOption(editor.EditorOption.readOnly)).toBe(true);
  expect(screen.getByText("利用者が指定した版")).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "sarifSource",
    "session",
    "src/App.java",
    { kind: "supplied", revision },
  );
});

it("前回のみの指摘を切り替えて読み、現在のソースを開かない", async () => {
  const mixed = JSON.parse(report);
  mixed.runs[0].results.push({
    ...mixed.runs[0].results[0],
    baselineState: "absent",
    message: { text: "前回のエラー" },
  });
  const invoke = vi.fn(async (method: string) =>
    method === "read" ? JSON.stringify(mixed) : [],
  );
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks id="session" repo="repo" busy={false} done={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "SARIF レポート" }));
  fireEvent.change(screen.getByRole("textbox", { name: "SARIF のパス" }), {
    target: { value: "analysis.sarif" },
  });
  fireEvent.click(screen.getByRole("button", { name: "SARIF を読み込む" }));
  expect(await screen.findByText("分岐を見直してください")).toBeTruthy();
  expect(screen.queryByText("前回のエラー")).toBeNull();
  fireEvent.change(
    screen.getByRole("textbox", { name: "既知の解析コミット ID" }),
    {
      target: { value: revision },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "指定版を使う" }));
  fireEvent.click(screen.getByRole("button", { name: /前回のみの指摘/ }));
  expect(screen.getByText("前回のエラー")).toBeTruthy();
  expect(screen.queryByText("分岐を見直してください")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "src/App.java:2 を開く" }),
  ).toBeNull();
  expect(invoke.mock.calls.some(([method]) => method === "sarifSource")).toBe(
    false,
  );
  fireEvent.click(screen.getByRole("button", { name: "今回の指摘" }));
  expect(screen.getByText("分岐を見直してください")).toBeTruthy();
  expect(screen.queryByText("前回のエラー")).toBeNull();
});

it("ルール・深刻度・パスで絞り込んでも件数とページが一致し、抑制と位置の情報を読める", async () => {
  const results = Array.from({ length: 21 }, (_, index) => ({
    ruleId: index < 19 ? "numeric-order" : "verify-stock",
    level: index < 20 ? "error" : "warning",
    message: { text: `在庫の指摘 ${index + 1}` },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: `src/Inventory${index + 1}.java` },
          region: { startLine: 12, startColumn: 3 },
        },
      },
    ],
  }));
  const text = JSON.stringify({
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: "lint" } },
        invocations: [{ executionSuccessful: false }],
        results: [
          ...results,
          {
            level: "none",
            suppressions: [{ kind: "external", status: "accepted" }],
            locations: [
              {
                physicalLocation: {
                  artifactLocation: {
                    uri: "https://example.invalid/shared/Error.java",
                  },
                },
              },
              {
                logicalLocations: [{ fullyQualifiedName: "example.Inventory" }],
              },
            ],
          },
        ],
      },
    ],
  });
  const invoke = vi.fn(async (method: string) =>
    method === "read" ? text : [],
  );
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks id="session" repo="repo" busy={false} done={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "SARIF レポート" }));
  fireEvent.change(screen.getByRole("textbox", { name: "SARIF のパス" }), {
    target: { value: "partial.sarif" },
  });
  fireEvent.click(screen.getByRole("button", { name: "SARIF を読み込む" }));
  expect(await screen.findByText("指摘 22 / 22 件")).toBeTruthy();
  expect(
    screen.getByText(/解析結果の欠落、実行失敗、または外部プロパティの記録/),
  ).toBeTruthy();
  const pages = screen.getByRole("navigation", { name: "SARIF のページ" });
  const previous = within(pages).getByRole("button", { name: "前のページ" });
  const next = within(pages).getByRole("button", { name: "次のページ" });
  expect(previous).toHaveProperty("disabled", true);
  expect(screen.getByText("src/Inventory1.java:12:3")).toBeTruthy();
  expect(screen.queryByText("在庫の指摘 21")).toBeNull();
  fireEvent.click(next);
  expect(next).toHaveProperty("disabled", true);
  expect(screen.getByText("在庫の指摘 21")).toBeTruthy();
  expect(screen.getByText("抑制済み")).toBeTruthy();
  expect(screen.getByText("指摘本文の記録がありません。")).toBeTruthy();
  expect(
    screen.getByText(/example\.invalid\/shared\/Error\.java/),
  ).toBeTruthy();
  expect(
    screen.getByText("ソースを開けるパス・位置・版を確認できません。"),
  ).toBeTruthy();
  fireEvent.click(previous);
  expect(screen.getByText("在庫の指摘 1")).toBeTruthy();
  expect(screen.queryByText("在庫の指摘 21")).toBeNull();
  fireEvent.click(next);

  fireEvent.change(screen.getByRole("textbox", { name: "ルール" }), {
    target: { value: " VERIFY-STOCK " },
  });
  expect(screen.getByText("指摘 2 / 22 件")).toBeTruthy();
  expect(
    screen.queryByRole("navigation", { name: "SARIF のページ" }),
  ).toBeNull();
  expect(screen.getByText("在庫の指摘 20")).toBeTruthy();
  expect(screen.getByText("在庫の指摘 21")).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox", { name: "深刻度" }), {
    target: { value: "warning" },
  });
  expect(screen.getByText("指摘 1 / 22 件")).toBeTruthy();
  expect(screen.queryByText("在庫の指摘 20")).toBeNull();
  expect(screen.getByText("在庫の指摘 21")).toBeTruthy();
  const pathFilter = screen.getByRole("textbox", { name: "ファイルのパス" });
  fireEvent.change(pathFilter, { target: { value: "src/INVENTORY20.java" } });
  expect(screen.getByText("指摘 0 / 22 件")).toBeTruthy();
  expect(screen.queryByText("在庫の指摘 21")).toBeNull();
  fireEvent.change(pathFilter, { target: { value: " src/INVENTORY21.java " } });
  expect(screen.getByText("在庫の指摘 21")).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    ["jobs", "session"],
    ["read", "session", "partial.sarif"],
  ]);
});

it("選んだ解析チェックポイントだけを使い、別の版を選んだら開いたソースを閉じる", async () => {
  const newer = "2".repeat(40);
  const points = [
    { rev: newer, label: "After", time: 2 },
    { rev: revision, label: "Before", time: 1 },
    { rev: revision, label: "Repeated checkpoint", time: 0 },
  ];
  const invoke = vi.fn(async (method: string, ...args: unknown[]) => {
    if (method === "read") return report;
    if (
      method === "sarifSource" &&
      (args[2] as { revision: string }).revision === revision
    )
      return { unavailable: "missing" };
    if (method === "sarifSource") return { unavailable: "revision" };
    return [];
  });
  vi.stubGlobal("grove", { invoke });
  render(
    <RunTasks
      id="session"
      repo="repo"
      busy={false}
      done={() => {}}
      points={points}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "SARIF レポート" }));
  fireEvent.change(screen.getByRole("textbox", { name: "SARIF のパス" }), {
    target: { value: "analysis.sarif" },
  });
  fireEvent.click(screen.getByRole("button", { name: "SARIF を読み込む" }));
  const checkpoints = await screen.findByRole("combobox", {
    name: "または解析時のチェックポイント",
  });
  expect(within(checkpoints).getAllByRole("option")).toHaveLength(3);
  const revisionInput = screen.getByRole("textbox", {
    name: "既知の解析コミット ID",
  });
  fireEvent.change(revisionInput, { target: { value: "abbreviated" } });
  expect(
    screen
      .getByRole("button", { name: "指定版を使う" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  fireEvent.submit(revisionInput.closest("form")!);
  expect(
    screen.queryByRole("button", { name: "src/App.java:2 を開く" }),
  ).toBeNull();
  fireEvent.change(checkpoints, { target: { value: revision } });
  expect(revisionInput).toHaveProperty("value", revision);
  fireEvent.click(screen.getByRole("button", { name: "指定版を使う" }));
  const openSource = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "src/App.java:2 を開く" }),
    );
  openSource();
  const sourceAlert = () =>
    within(screen.getByRole("region", { name: "解析ソース" })).findByRole(
      "alert",
    );
  expect((await sourceAlert()).textContent).toBe(
    "この版にファイルがありません。",
  );
  openSource();
  expect(screen.queryByRole("region", { name: "解析ソース" })).toBeNull();
  openSource();
  expect(
    await screen.findByText("この版にファイルがありません。"),
  ).toBeTruthy();
  fireEvent.change(checkpoints, { target: { value: newer } });
  expect(screen.queryByRole("region", { name: "解析ソース" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "src/App.java:2 を開く" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "指定版を使う" }));
  openSource();
  expect((await sourceAlert()).textContent).toContain("確認できるコミット ID");
  expect(
    invoke.mock.calls.filter(([method]) => method === "sarifSource"),
  ).toEqual([
    ["sarifSource", "session", "src/App.java", { kind: "supplied", revision }],
    ["sarifSource", "session", "src/App.java", { kind: "supplied", revision }],
    [
      "sarifSource",
      "session",
      "src/App.java",
      { kind: "supplied", revision: newer },
    ],
  ]);
});
