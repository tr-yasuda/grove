// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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
                artifactLocation: { uri: "src/index.ts" },
                region: { startLine: 2 },
              },
            },
          ],
        },
      ],
    },
  ],
});

vi.mock("./SarifSourceEditor.tsx", () => ({
  SarifSourceEditor: ({ text }: { text: string }) => <pre>{text}</pre>,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("版が不明でも指摘を読み、指定したコミットのソースを開く", async () => {
  const invoke = vi.fn(async (method: string) => {
    if (method === "read") return report;
    if (method === "sarifSource")
      return { text: "// first\nconst declared = true;" };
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
    screen.getByRole("button", { name: "src/index.ts:2 を開く" }),
  );
  expect(await screen.findByText(/const declared = true/)).toBeTruthy();
  expect(screen.getByText("利用者が指定した版")).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "sarifSource",
    "session",
    "src/index.ts",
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
    screen.queryByRole("button", { name: "src/index.ts:2 を開く" }),
  ).toBeNull();
  expect(invoke.mock.calls.some(([method]) => method === "sarifSource")).toBe(
    false,
  );
});
