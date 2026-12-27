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

const report =
  "TN:\nSF:totals.mjs\nDA:1,1\nDA:5,0\nLH:1\nLF:2\nend_of_record\n";
const jacoco = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "report.dtd">
<report name="Example"><package name="demo"><sourcefile name="Totals.java">
  <line nr="4" mi="0" ci="2" mb="0" cb="0"/>
  <line nr="5" mi="0" ci="3" mb="1" cb="1"/>
  <line nr="8" mi="2" ci="0" mb="0" cb="0"/>
</sourcefile></package></report>`;
const props = { id: "first", repo: "repo", busy: false, done: () => {} };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("ビルド・テストから指定したレポートだけを読み、未実行行を表示する", async () => {
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) =>
    key === "read" ? report : [],
  );
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} />);
  await screen.findByText(
    "この作業ツリーのルートには対応する設定がありません。",
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith("jobs", "first");
  fireEvent.click(screen.getByText("カバレッジレポート"));
  fireEvent.change(screen.getByRole("textbox", { name: "レポートのパス" }), {
    target: { value: "./coverage/report.info" },
  });
  fireEvent.click(screen.getByRole("button", { name: "レポートを読み込む" }));
  expect(await screen.findByText("totals.mjs")).toBeTruthy();
  fireEvent.click(screen.getByText("totals.mjs"));
  expect(await screen.findByText("未実行の行 5")).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    ["jobs", "first"],
    ["read", "first", "coverage/report.info"],
  ]);
});

it("ビルド・テストから JaCoCo XML の未実行行、部分実行行と分岐を確認できる", async () => {
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) =>
    key === "read" ? jacoco : [],
  );
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "カバレッジレポート" }));
  fireEvent.change(screen.getByRole("textbox", { name: "レポートのパス" }), {
    target: { value: "./target/site/jacoco/jacoco.xml" },
  });
  fireEvent.click(screen.getByRole("button", { name: "レポートを読み込む" }));
  fireEvent.click(await screen.findByText("demo/Totals.java"));
  expect(await screen.findByText("未実行の行 8")).toBeTruthy();
  expect(screen.getByText("部分実行の行 5")).toBeTruthy();
  expect(screen.getByRole("row", { name: "5 1 / 2" })).toBeTruthy();
  expect(screen.getByText(/^計測時のソース版は未確認/)).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    ["jobs", "first"],
    ["read", "first", "target/site/jacoco/jacoco.xml"],
  ]);
});

it("開いたファイルだけの分岐を表示し、次のページから末尾の行を読める", async () => {
  const lines = Array.from(
    { length: 21 },
    (_, index) => `<line nr="${index + 1}" ci="3" mb="1" cb="1"/>`,
  ).join("");
  const jacoco = `<report name="Example"><package name="demo">
    <sourcefile name="Totals.java">${lines}</sourcefile>
    <sourcefile name="Fees.java"><line nr="35" ci="3" cb="2"/></sourcefile>
  </package></report>`;
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (key: string) => (key === "read" ? jacoco : [])),
  });
  render(<RunTasks {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "カバレッジレポート" }));
  fireEvent.click(screen.getByRole("button", { name: "レポートを読み込む" }));
  const totals = await screen.findByText("demo/Totals.java");
  expect(screen.queryByRole("table", { hidden: true })).toBeNull();
  fireEvent.click(totals);
  expect(await screen.findByRole("row", { name: "1 1 / 2" })).toBeTruthy();
  expect(screen.queryByRole("row", { name: "21 1 / 2" })).toBeNull();
  expect(
    screen.queryByRole("row", { hidden: true, name: "35 2 / 2" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "次の分岐ページ" }));
  expect(screen.getByRole("row", { name: "21 1 / 2" })).toBeTruthy();
  expect(screen.queryByRole("row", { name: "1 1 / 2" })).toBeNull();
});

it("集約レポートのグループを階層の位置で識別できる", async () => {
  const source =
    '<package name="demo"><sourcefile name="Report.java"><line nr="3" mi="1"/></sourcefile></package>';
  const jacoco = `<report name="Example">
    <group name="core">${source}</group>
    <group name="core">${source}</group>
    <group name="core [1]">${source}</group>
    <group name="A › B">${source}</group>
    <group name="A"><group name="B">${source}</group></group>
    <group name="">${source}</group>
  </report>`;
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (key: string) => (key === "read" ? jacoco : [])),
  });
  render(<RunTasks {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "カバレッジレポート" }));
  fireEvent.click(screen.getByRole("button", { name: "レポートを読み込む" }));
  const entries = await screen.findAllByText("demo/Report.java");
  expect(entries).toHaveLength(6);
  const expected = [
    ["1", ["core"]],
    ["2", ["core"]],
    ["3", ["core [1]"]],
    ["4", ["A › B"]],
    ["5.1", ["A", "B"]],
    ["6", ["名前のないグループ"]],
  ] as const;
  for (const [index, [number, names]] of expected.entries()) {
    const summary = within(entries[index]!.closest("summary")!);
    expect(
      summary.getByText(`グループ ${number}`, { exact: true }),
    ).toBeTruthy();
    for (const name of names) {
      expect(summary.getByText(name, { exact: true })).toBeTruthy();
    }
  }
});

it("破損したレポートを再試行でき、入力を変えると前の結果を消す", async () => {
  let nextRead = "SF:truncated.ts";
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) =>
    key === "read" ? nextRead : [],
  );
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "カバレッジレポート" }));
  const load = screen.getByRole("button", { name: "レポートを読み込む" });
  fireEvent.click(load);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "有効な LCOV または JaCoCo XML レポートを読み込んでください。",
  );

  nextRead = report;
  fireEvent.click(load);
  expect(await screen.findByText("totals.mjs")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "レポートのパス" }), {
    target: { value: "different.info" },
  });
  expect(screen.queryByText("totals.mjs")).toBeNull();
});

it.each([
  ["coverage/lcov.info", report, "totals.mjs"],
  ["target/site/jacoco/jacoco.xml", jacoco, "demo/Totals.java"],
])(
  "%s を読込中に別のセッションへ移ると前の結果を表示しない",
  async (path, text, file) => {
    let resolveRead!: (text: string) => void;
    const pending = new Promise<string>((resolve) => {
      resolveRead = resolve;
    });
    const invoke = vi.fn(async (key: string, ..._args: unknown[]) =>
      key === "read" ? pending : [],
    );
    vi.stubGlobal("grove", { invoke });
    const view = render(<RunTasks {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "カバレッジレポート" }));
    fireEvent.change(screen.getByRole("textbox", { name: "レポートのパス" }), {
      target: { value: path },
    });
    fireEvent.click(screen.getByRole("button", { name: "レポートを読み込む" }));
    view.rerender(<RunTasks {...props} id="second" />);
    fireEvent.click(screen.getByRole("button", { name: "カバレッジレポート" }));
    await act(async () => resolveRead(text));
    expect(screen.queryByText(file)).toBeNull();
    expect(invoke.mock.calls.filter(([key]) => key === "read")).toEqual([
      ["read", "first", path],
    ]);
  },
);

it("2ページ目とファイル名の絞り込みで末尾の記録にも到達できる", async () => {
  const manyFiles = Array.from(
    { length: 21 },
    (_, index) => `SF:module-${index}.ts\nDA:1,0\nend_of_record\n`,
  ).join("");
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (key: string, ..._args: unknown[]) =>
      key === "read" ? manyFiles : [],
    ),
  });
  render(<RunTasks {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "カバレッジレポート" }));
  fireEvent.click(screen.getByRole("button", { name: "レポートを読み込む" }));
  const next = await screen.findByRole("button", { name: "次のページ" });
  expect(screen.queryByText("module-20.ts")).toBeNull();
  fireEvent.click(next);
  expect(screen.getByText("module-20.ts")).toBeTruthy();
  fireEvent.change(
    screen.getByRole("textbox", { name: "ファイル名で絞り込む" }),
    {
      target: { value: "MODULE-4" },
    },
  );
  expect(screen.getByText("module-4.ts")).toBeTruthy();
  expect(screen.queryByText("module-20.ts")).toBeNull();
});

it("作業先を切り替えると選択を解除し、手順から元の作業先を選び直せる", async () => {
  vi.stubGlobal("grove", {
    invoke: vi.fn(async (key: string) =>
      key === "jobs"
        ? [
            { key: "root", group: "Make", command: "make all" },
            {
              key: "first",
              group: "Make",
              command: "make all",
              modulePath: "packages/api",
              moduleVersion: "current",
            },
            {
              key: "second",
              group: "Make",
              command: "make all",
              modulePath: "packages/web",
              moduleVersion: "other",
            },
          ]
        : undefined,
    ),
  });
  render(<RunTasks {...props} repo="pinned-module-test" />);
  const directory = await screen.findByRole("combobox", { name: "作業先" });
  fireEvent.change(directory, { target: { value: "packages/api" } });
  fireEvent.click(screen.getByRole("button", { name: "Make make all" }));
  fireEvent.click(
    screen.getByRole("button", { name: "手順に追加 packages/api · make all" }),
  );
  fireEvent.change(directory, { target: { value: "packages/web" } });
  expect(screen.queryByRole("button", { name: /^実行する$/ })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "1. packages/api · make all" }),
  );
  expect(directory).toHaveProperty("value", "packages/api");
  fireEvent.click(screen.getByRole("button", { name: /^実行する$/ }));
  expect(window.grove.invoke).toHaveBeenLastCalledWith(
    "runModuleTask",
    "first",
    "first",
    "current",
  );
});

it("Gradle の依存関係は入力後の確認を経て選んだ作業先で実行する", async () => {
  const job = {
    key: "gradle-key",
    group: "Gradle",
    command:
      "../gradlew --offline dependencyInsight --configuration=runtimeClasspath --dependency=demo:common",
    modulePath: "app",
    moduleVersion: "app-version",
  };
  const preview = {
    job,
    cwd: "/worktrees/current",
    tree: "approved-tree",
    confirmation: "confirmation-id",
  };
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) => {
    if (key === "jobs") return [job];
    if (key === "previewGradleDependencies") return preview;
  });
  vi.stubGlobal("grove", { invoke });
  const done = vi.fn();
  render(<RunTasks {...props} done={done} />);
  const directory = await screen.findByRole("combobox", { name: "作業先" });
  fireEvent.change(directory, { target: { value: "app" } });
  fireEvent.click(screen.getByRole("button", { name: "Gradle の依存関係" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Configuration" }), {
    target: { value: "runtimeClasspath" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "依存関係" }), {
    target: { value: "demo:common" },
  });
  const query = {
    modulePath: "app",
    configuration: "runtimeClasspath",
    dependency: "demo:common",
  };
  fireEvent.click(screen.getByRole("button", { name: "実行内容を確認" }));
  expect(await screen.findByText("/worktrees/current")).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    ["jobs", "first"],
    ["previewGradleDependencies", "first", query],
  ]);
  const run = screen.getByRole("button", { name: "Gradle を実行する" });
  fireEvent.click(run);
  expect(invoke).toHaveBeenLastCalledWith(
    "runGradleDependencies",
    "first",
    "confirmation-id",
  );
});
