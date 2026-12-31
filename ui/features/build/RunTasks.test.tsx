// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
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
  localStorage.clear();
  vi.restoreAllMocks();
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
  fireEvent.click(screen.getByRole("button", { name: "前の分岐ページ" }));
  expect(screen.getByRole("row", { name: "1 1 / 2" })).toBeTruthy();
  expect(screen.queryByRole("row", { name: "21 1 / 2" })).toBeNull();
  fireEvent.click(totals);
  await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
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
  fireEvent.click(screen.getByRole("button", { name: "前のページ" }));
  expect(screen.getByText("module-0.ts")).toBeTruthy();
  expect(screen.queryByText("module-20.ts")).toBeNull();
  fireEvent.click(next);
  fireEvent.change(
    screen.getByRole("textbox", { name: "ファイル名で絞り込む" }),
    {
      target: { value: "MODULE-4" },
    },
  );
  expect(screen.getByText("module-4.ts")).toBeTruthy();
  expect(screen.queryByText("module-20.ts")).toBeNull();
  fireEvent.change(
    screen.getByRole("textbox", { name: "ファイル名で絞り込む" }),
    {
      target: { value: "not recorded" },
    },
  );
  expect(screen.getByText("一致するファイルがありません。")).toBeTruthy();
  expect(screen.queryByText("module-4.ts")).toBeNull();
});

it("記録のないファイルと対象ファイルのないレポートを区別する", async () => {
  const invoke = vi.fn(async (key: string, _id: string, path?: string) => {
    if (key === "jobs") return [];
    if (path === "coverage/lcov.info")
      return "SF:totals.mjs\nLF:0\nLH:0\nend_of_record\n";
    if (path === "target/jacoco.xml") return '<report name="Empty"/>';
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "カバレッジレポート" }));
  const load = screen.getByRole("button", { name: "レポートを読み込む" });
  fireEvent.click(load);
  expect(await screen.findByText("行の計測記録なし")).toBeTruthy();
  expect(screen.getByText("totals.mjs")).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "レポートのパス" }), {
    target: { value: "target/jacoco.xml" },
  });
  fireEvent.click(load);
  expect(
    await screen.findByText("ソースファイルの記録がありません。"),
  ).toBeTruthy();
  expect(screen.queryByText("totals.mjs")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("カバレッジを読込中は重複送信せず、読込エラーからパスを直して再試行できる", async () => {
  const unavailable = deferred<Error>();
  const invoke = vi.fn(async (key: string, _id: string, path?: string) => {
    if (key === "jobs") return [];
    if (path === "coverage/lcov.info") throw await unavailable.promise;
    if (path === "actual.info") return report;
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "カバレッジレポート" }));
  const path = screen.getByRole("textbox", { name: "レポートのパス" });
  const load = screen.getByRole("button", { name: "レポートを読み込む" });
  const form = load.closest("form")!;
  fireEvent.change(path, { target: { value: "" } });
  fireEvent.submit(form);
  expect(invoke.mock.calls.filter(([command]) => command === "read")).toEqual(
    [],
  );
  fireEvent.change(path, { target: { value: "coverage/lcov.info" } });
  fireEvent.click(load);
  expect(screen.getByText("読み込み中…")).toBeTruthy();
  expect(path).toHaveProperty("readOnly", true);
  fireEvent.submit(form);
  expect(invoke.mock.calls.filter(([command]) => command === "read")).toEqual([
    ["read", "first", "coverage/lcov.info"],
  ]);
  await act(async () => unavailable.resolve(new Error("file missing")));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "作業ツリー内のパスを確認してください",
  );
  fireEvent.change(path, { target: { value: "./actual.info" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(load);
  expect(await screen.findByText("totals.mjs")).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith("read", "first", "actual.info");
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

it("セットアップ手順を並べ替えて再度開け、定義が変わった手順は実行できない", async () => {
  const install = { key: "install", group: "npm", command: "npm run install" };
  const test = { key: "test", group: "npm", command: "npm run test" };
  let discovered = [install, test];
  const invoke = vi.fn(async (operation: string) => {
    if (operation === "jobs") return discovered;
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("grove", { invoke });
  const first = render(<RunTasks {...props} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "npm npm run install" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "手順に追加 npm run install" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "npm npm run test" }));
  fireEvent.click(
    screen.getByRole("button", { name: "手順に追加 npm run test" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "上へ npm run test" }));
  expect(screen.getByRole("button", { name: "1. npm run test" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "2. npm run install" }),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("jobs", "first");
  first.unmount();

  discovered = [{ ...install, command: "npm run prepare" }, test];
  render(<RunTasks {...props} id="second" />);
  expect(
    await screen.findByRole("button", { name: "1. npm run test" }),
  ).toHaveProperty("disabled", false);
  const unavailable = screen.getByRole("button", {
    name: "2. npm run install",
  });
  expect(unavailable).toHaveProperty("disabled", true);
  expect(screen.getByText(/タスクが消えたか定義が変わりました/)).toBeTruthy();
  fireEvent.click(unavailable);
  expect(screen.queryByRole("button", { name: /^実行する$/ })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "手順から外す npm run install" }),
  );
  expect(
    screen.queryByRole("button", { name: /2\. npm run install/ }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "1. npm run test" })).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    ["jobs", "first"],
    ["jobs", "second"],
  ]);
});

it("未保存の実行要求の応答が遅れても、閉じたダイアログの完了処理を呼ばない", async () => {
  const accepted = deferred<void>();
  const invoke = vi.fn(async (operation: string) => {
    if (operation === "jobs")
      return [
        {
          key: "test",
          group: "npm",
          command: "npm run test",
          script: "node --test",
        },
      ];
    if (operation === "run") return accepted.promise;
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("grove", { invoke });
  const done = vi.fn();
  const view = render(<RunTasks {...props} done={done} busy />);
  fireEvent.click(
    await screen.findByRole("button", { name: "npm npm run test" }),
  );
  expect(screen.getByText(/node --test/)).toBeTruthy();
  const disabled = screen.getByRole("button", { name: "現在は実行できません" });
  expect(disabled).toHaveProperty("disabled", true);
  fireEvent.click(disabled);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("jobs", "first");
  view.rerender(<RunTasks {...props} done={done} />);
  fireEvent.click(screen.getByRole("button", { name: "実行する" }));
  expect(invoke).toHaveBeenLastCalledWith("run", "first", "", [], "test");
  view.unmount();
  await act(async () => accepted.resolve());
  expect(done).not.toHaveBeenCalled();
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

it("Gradle の確認が返る前に作業先を変えたら古い確認を破棄し、新しい作業先の条件で確認する", async () => {
  const rootJob = { key: "root", group: "Gradle", command: "./gradlew tasks" };
  const moduleJob = {
    key: "module",
    group: "Gradle",
    command: "../gradlew tasks",
    modulePath: "app",
  };
  const rootPreview = {
    job: rootJob,
    cwd: "/worktrees/original",
    tree: "original",
    confirmation: "old-confirmation",
  };
  const pending = deferred<typeof rootPreview>();
  const invoke = vi.fn(async (key: string, ...args: unknown[]) => {
    if (key === "jobs") return [rootJob, moduleJob];
    if (key === "previewGradleDependencies") {
      if (!(args[1] as { modulePath?: string }).modulePath)
        return pending.promise;
      return {
        job: moduleJob,
        cwd: "/worktrees/current",
        tree: "current",
        confirmation: "new-confirmation",
      };
    }
    if (key === "cancelGradleConfirmation") return;
    if (key === "runGradleDependencies") throw new Error("IPC interrupted");
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("grove", { invoke });
  const done = vi.fn();
  render(<RunTasks {...props} done={done} />);
  const directory = await screen.findByRole("combobox", { name: "作業先" });
  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "Gradle の依存関係" }));
  open();
  fireEvent.click(screen.getByRole("button", { name: "実行内容を確認" }));
  fireEvent.change(directory, { target: { value: "app" } });
  open();
  await act(async () => pending.resolve(rootPreview));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelGradleConfirmation",
    "first",
    "old-confirmation",
  );
  expect(screen.queryByText("/worktrees/original")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Gradle を実行する" }),
  ).toBeNull();

  const configuration = screen.getByRole("textbox", { name: "Configuration" });
  const dependency = screen.getByRole("textbox", { name: "依存関係" });
  expect(
    fireEvent.keyDown(configuration, { key: "Enter", isComposing: true }),
  ).toBe(false);
  expect(
    fireEvent.keyDown(dependency, { key: "Enter", isComposing: false }),
  ).toBe(true);
  fireEvent.change(dependency, { target: { value: " demo:common " } });
  fireEvent.click(screen.getByRole("button", { name: "実行内容を確認" }));
  expect(screen.getByRole("alert").textContent).toContain(
    "Configuration も入力してください。",
  );
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelGradleConfirmation",
    "first",
    "old-confirmation",
  );

  fireEvent.change(configuration, { target: { value: " runtimeClasspath " } });
  fireEvent.click(screen.getByRole("button", { name: "実行内容を確認" }));
  expect(await screen.findByText("/worktrees/current")).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith(
    "previewGradleDependencies",
    "first",
    {
      modulePath: "app",
      configuration: "runtimeClasspath",
      dependency: "demo:common",
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "Gradle を実行する" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "履歴で実行状況を確認してください。",
  );
  expect(
    screen.queryByRole("button", { name: "Gradle を実行する" }),
  ).toBeNull();
  await waitFor(() => {
    expect(invoke).toHaveBeenLastCalledWith(
      "cancelGradleConfirmation",
      "first",
      "new-confirmation",
    );
  });
  expect(done).not.toHaveBeenCalled();
  expect(
    invoke.mock.calls.filter(([key]) => key === "runGradleDependencies"),
  ).toEqual([["runGradleDependencies", "first", "new-confirmation"]]);
});

it("今回の取り込みを明示した Node タスクだけを承認し、選び直すと解除する", async () => {
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) =>
    key === "jobs"
      ? [
          {
            key: "browser",
            group: "npm",
            command: "npm run test:browser",
            script: "karma start --single-run",
          },
          {
            key: "lint",
            group: "npm",
            command: "npm run lint",
            script: "eslint .",
          },
          { key: "make", group: "Make", command: "make all" },
        ]
      : undefined,
  );
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} />);
  const browser = await screen.findByRole("button", {
    name: "npm npm run test:browser",
  });
  fireEvent.click(browser);
  const option = () =>
    screen.getByRole("checkbox", { name: "Karma の JUnit 結果を取り込む" });
  expect(option()).toHaveProperty("checked", false);
  fireEvent.click(option());
  expect(screen.getByText(/テスト名や失敗の詳細は/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "npm npm run lint" }));
  expect(option()).toHaveProperty("checked", false);
  fireEvent.click(screen.getByRole("button", { name: "Make make all" }));
  expect(
    screen.queryByRole("checkbox", { name: "Karma の JUnit 結果を取り込む" }),
  ).toBeNull();
  fireEvent.click(browser);
  fireEvent.click(option());
  fireEvent.click(screen.getByRole("button", { name: /^実行する$/ }));
  expect(invoke).toHaveBeenLastCalledWith("runKarmaTask", "first", "browser");
});

it("ビルド・テストで Gradle タスクの作業先と実行内容を確認してから開始する", async () => {
  const command =
    "../gradlew --init-script '<Grove init script>' :app:verifyRules";
  const job = {
    key: "module-task",
    group: "Gradle",
    command: "../gradlew tasks",
    modulePath: "app",
  };
  const done = vi.fn();
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) => {
    if (key === "jobs") return [job];
    if (key === "previewGradleTask")
      return {
        cwd: "/worktree",
        tree: "revision",
        job: { ...job, command },
        confirmation: "confirmed",
      };
  });
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} done={done} />);
  fireEvent.change(await screen.findByRole("combobox", { name: "作業先" }), {
    target: { value: "app" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Gradle タスク" }));
  fireEvent.change(
    screen.getByRole("textbox", { name: "完全修飾タスクパス" }),
    {
      target: { value: ":app:verifyRules" },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "実行内容を確認" }));
  expect(await screen.findByText(command)).toBeTruthy();
  expect(screen.getByText("/worktree")).toBeTruthy();
  expect(screen.getByText(/依存タスク/)).toBeTruthy();
  expect(
    screen.getByText(/選んだ Gradle ビルドのルートとサブプロジェクト/u),
  ).toBeTruthy();
  expect(
    screen.getByText(/Git の無視対象の追加設定や外部の依存関係/u),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("previewGradleTask", "first", {
    modulePath: "app",
    taskPath: ":app:verifyRules",
  });
  expect(invoke).not.toHaveBeenCalledWith(
    "runGradleTask",
    expect.anything(),
    expect.anything(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Gradle タスクを実行" }));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenCalledWith("runGradleTask", "first", "confirmed");
});

it.each([
  ["Gradle タスク", "Gradle の依存関係"],
  ["Gradle の依存関係", "Gradle タスク"],
])(
  "「%s」の確認後に「%s」を開くと先の承認を破棄する",
  async (first, second) => {
    const job = { key: "task", group: "Gradle", command: "./gradlew tasks" };
    const invoke = vi.fn(async (key: string, ..._args: unknown[]) => {
      if (key === "jobs") return [job];
      if (key === "previewGradleTask" || key === "previewGradleDependencies")
        return {
          cwd: "/worktree",
          tree: "revision",
          job: {
            ...job,
            command:
              key === "previewGradleTask"
                ? "./gradlew :check"
                : "./gradlew dependencies",
          },
          confirmation: "first-confirmation",
        };
    });
    vi.stubGlobal("grove", { invoke });
    render(<RunTasks {...props} />);
    const firstPanel = await screen.findByRole("button", {
      name: first,
    });
    fireEvent.click(firstPanel);
    if (first === "Gradle タスク") {
      fireEvent.change(
        screen.getByRole("textbox", { name: "完全修飾タスクパス" }),
        {
          target: { value: ":check" },
        },
      );
    }
    fireEvent.click(screen.getByRole("button", { name: "実行内容を確認" }));
    const run =
      first === "Gradle タスク" ? "Gradle タスクを実行" : "Gradle を実行する";
    expect(await screen.findByRole("button", { name: run })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: second }));
    expect(screen.queryByRole("button", { name: run })).toBeNull();
    expect(invoke).toHaveBeenCalledWith(
      "cancelGradleConfirmation",
      props.id,
      "first-confirmation",
    );
  },
);

it("Gradle タスクの確認中に依存関係を確認すると遅い応答を表示しない", async () => {
  const job = { key: "task", group: "Gradle", command: "./gradlew tasks" };
  const first = {
    cwd: "/worktree",
    tree: "revision",
    job: { ...job, command: "./gradlew :check" },
    confirmation: "old",
  };
  const second = {
    ...first,
    job: { ...job, command: "./gradlew dependencies" },
    confirmation: "new",
  };
  const pending = deferred<typeof first>();
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) => {
    if (key === "jobs") return [job];
    if (key === "previewGradleTask") return pending.promise;
    if (key === "previewGradleDependencies") return second;
  });
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Gradle タスク" }));
  fireEvent.change(
    screen.getByRole("textbox", { name: "完全修飾タスクパス" }),
    {
      target: { value: ":check" },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "実行内容を確認" }));
  fireEvent.click(screen.getByRole("button", { name: "Gradle の依存関係" }));
  fireEvent.click(
    within(
      screen.getByRole("textbox", { name: "Configuration" }).closest("form")!,
    ).getByRole("button", { name: "実行内容を確認" }),
  );
  expect(await screen.findByText("./gradlew dependencies")).toBeTruthy();
  await act(async () => pending.resolve(first));
  expect(screen.queryByText("./gradlew :check")).toBeNull();
  expect(invoke).toHaveBeenCalledWith(
    "cancelGradleConfirmation",
    props.id,
    "old",
  );
  fireEvent.click(screen.getByRole("button", { name: "Gradle を実行する" }));
  expect(invoke).toHaveBeenCalledWith("runGradleDependencies", props.id, "new");
});

it("IME の変換を実行確認にせず、確認エラーから入力した Gradle タスクを確認し直せる", async () => {
  const job = { key: "task", group: "Gradle", command: "./gradlew tasks" };
  const command = "./gradlew :check";
  let previews = 0;
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) => {
    if (key === "jobs") return [job];
    if (key === "previewGradleTask") {
      previews++;
      if (previews === 1) return;
      if (previews === 2) throw Error("invalid path");
      return {
        cwd: "/worktree",
        tree: "revision",
        job: { ...job, command },
        confirmation: "checked",
      };
    }
    if (key === "runGradleTask") throw Error("lost acknowledgement");
  });
  const done = vi.fn();
  vi.stubGlobal("grove", { invoke });
  const view = render(<RunTasks {...props} done={done} />);
  const disclosure = await screen.findByRole("button", {
    name: "Gradle タスク",
  });
  fireEvent.click(disclosure);
  const input = screen.getByRole<HTMLInputElement>("textbox", {
    name: "完全修飾タスクパス",
  });
  const confirm = screen.getByRole<HTMLButtonElement>("button", {
    name: "実行内容を確認",
  });
  expect(confirm.disabled).toBe(true);
  fireEvent.change(input, { target: { value: ":check" } });
  expect(fireEvent.keyDown(input, { key: "Enter", isComposing: true })).toBe(
    false,
  );
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
  expect(previews).toBe(0);
  fireEvent.click(confirm);
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /Gradle Wrapper または Grove の PATH/u,
  );
  fireEvent.click(confirm);
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /入力と作業ツリー/u,
  );
  fireEvent.click(confirm);
  expect(await screen.findByText(command)).toBeTruthy();

  view.rerender(<RunTasks {...props} done={done} busy />);
  expect(
    screen.getByRole<HTMLButtonElement>("button", {
      name: "Gradle タスクを実行",
    }).disabled,
  ).toBe(true);
  view.rerender(<RunTasks {...props} done={done} />);
  fireEvent.click(screen.getByRole("button", { name: "Gradle タスクを実行" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /履歴で実行状況/u,
  );
  await waitFor(() => {
    expect(invoke).toHaveBeenCalledWith(
      "cancelGradleConfirmation",
      props.id,
      "checked",
    );
  });
  expect(done).not.toHaveBeenCalled();

  fireEvent.click(disclosure);
  fireEvent.click(disclosure);
  expect(
    screen.getByRole<HTMLInputElement>("textbox", {
      name: "完全修飾タスクパス",
    }).value,
  ).toBe(":check");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("Gradle タスクの開始応答を待つ間に表示を切り替えても依存関係の画面を閉じない", async () => {
  const job = { key: "task", group: "Gradle", command: "./gradlew tasks" };
  const started = deferred<void>();
  const done = vi.fn();
  const invoke = vi.fn(async (key: string, ..._args: unknown[]) => {
    if (key === "jobs") return [job];
    if (key === "previewGradleTask")
      return {
        cwd: "/worktree",
        tree: "revision",
        job: { ...job, command: "./gradlew :check" },
        confirmation: "confirmed",
      };
    if (key === "runGradleTask") return started.promise;
  });
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks {...props} done={done} />);
  fireEvent.click(await screen.findByRole("button", { name: "Gradle タスク" }));
  fireEvent.change(
    screen.getByRole("textbox", { name: "完全修飾タスクパス" }),
    {
      target: { value: ":check" },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "実行内容を確認" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Gradle タスクを実行" }),
  );
  const dependencies = screen.getByRole("button", {
    name: "Gradle の依存関係",
  });
  fireEvent.click(dependencies);
  await act(async () => started.resolve());
  expect(screen.getByRole("textbox", { name: "Configuration" })).toBeTruthy();
  expect(done).not.toHaveBeenCalled();
  fireEvent.click(dependencies);
  expect(screen.queryByRole("textbox", { name: "Configuration" })).toBeNull();
});
