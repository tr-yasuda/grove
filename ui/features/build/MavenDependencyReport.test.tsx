// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Entry } from "../../../src/store.ts";
import { deferred } from "../../../test/deferred.ts";
import { ActivityLog } from "../activity/ActivityLog.tsx";
import { RerunTask } from "./RerunTask.tsx";
import { RunTasks } from "./RunTasks.tsx";

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

const revision = "a".repeat(40);
const nodes = [
  {
    depth: 1,
    groupId: "example",
    artifactId: "client",
    type: "jar",
    version: "1.0",
    scope: "compile",
  },
  {
    depth: 2,
    groupId: "test.libs",
    artifactId: "wire",
    type: "jar",
    version: "2.0",
    scope: "compile",
  },
  {
    depth: 1,
    groupId: "example",
    artifactId: "server",
    type: "jar",
    version: "1.0",
    scope: "runtime",
  },
  {
    depth: 2,
    groupId: "test.libs",
    artifactId: "wire",
    type: "jar",
    version: "1.0",
    scope: "runtime",
    omitted: "conflict",
    winner: "2.0",
  },
  {
    depth: 2,
    groupId: "test.libs",
    artifactId: "helper",
    type: "jar",
    version: "3.0",
    scope: "test",
    omitted: "duplicate",
  },
] as const;

const result = {
  command: "../mvnw --offline --non-recursive dependency:tree",
  state: "completed",
  revision,
  modulePath: "apps/api",
  locations: [],
  mavenDependencies: {
    kind: "tree",
    warning: false,
    tree: { root: "example:api:jar:1.0", nodes: [...nodes] },
  },
} satisfies NonNullable<Entry["jobResult"]>;

function showHistory(jobResult: NonNullable<Entry["jobResult"]> = result) {
  const event = {
    seq: 1,
    sid: "session",
    kind: "jobResult",
    text: "",
    time: 1,
    jobResult,
  } satisfies Entry;
  return render(<ActivityLog events={[event]} filter="Tools" />);
}

it("履歴で採用版と競合した要求版を見分け、経路をたどる", () => {
  showHistory();
  const report = openReport();
  const [selected, conflict] =
    within(report).getAllByText("test.libs:wire:jar");
  expect(selected.closest("li")?.textContent).toContain("採用版 2.0");
  const conflictRow = conflict.closest("li")!;
  expect(conflictRow.textContent).toContain("競合");
  expect(conflictRow.textContent).toContain("要求版 1.0");
  expect(conflictRow.textContent).toContain("採用版 2.0");
  fireEvent.click(
    within(conflictRow).getByRole("button", {
      name: /依存経路.*test.libs:wire:jar:1.0/,
    }),
  );
  const path = within(conflictRow).getByRole("list", { name: "依存経路" });
  expect(Array.from(path.children, (entry) => entry.textContent)).toEqual([
    "example:api:jar:1.0",
    "example:server:jar:1.0",
    "test.libs:wire:jar:1.0",
  ]);
  expect(within(report).getByText("重複")).toBeTruthy();
});

const job = {
  command: result.command,
  group: "Maven",
  key: "c".repeat(64),
  modulePath: "apps/api",
  moduleVersion: "d".repeat(64),
  mavenDependencies: true,
} as const;

it("子 POM の調査タスクを選び、コマンドと実行条件を確認してから起動する", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce([job])
    .mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  const done = vi.fn();
  render(<RunTasks id="session" repo="repository" busy={false} done={done} />);

  const workingDirectory = await screen.findByRole("combobox", {
    name: "作業先",
  });
  fireEvent.change(workingDirectory, { target: { value: job.modulePath } });
  fireEvent.click(
    screen.getByRole("button", { name: /Maven の依存関係.*mvnw --offline/ }),
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith("jobs", "session");
  expect(screen.getByText("apps/api/pom.xml")).toBeTruthy();
  expect(
    screen.getByText(/オフライン.*ローカルリポジトリ.*一時ファイル/),
  ).toBeTruthy();
  expect(
    screen.getByText(/Wrapper.*ローカルユーザーの権限.*ファイル/),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "実行する" }));
  await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(invoke).toHaveBeenLastCalledWith(
    "runModuleTask",
    "session",
    job.key,
    job.moduleVersion,
  );
});

it("再実行を開始する前にも選んだ POM とオフラインでの実行を確認できる", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValue({ cwd: "/work/session", tree: revision, job });
  vi.stubGlobal("grove", { invoke });
  render(
    <RerunTask
      session="session"
      sequence={1}
      blocked={false}
      onStarted={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "再実行を確認" }));
  const dialog = screen.getByRole("dialog", {
    name: "現在の作業ツリーで再実行",
  });
  expect(await within(dialog).findByText("apps/api/pom.xml")).toBeTruthy();
  expect(
    within(dialog).getByText(/オフライン.*ローカルリポジトリ.*一時ファイル/),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "previewTaskRerun",
    "session",
    1,
  );
});

it("座標・採用版・scope と競合の条件を組み合わせても元の依存経路を開ける", () => {
  showHistory();
  const report = openReport();
  const search = within(report).getByRole("searchbox", {
    name: "座標・バージョンで絞り込む",
  });
  const scope = within(report).getByRole("combobox", { name: "Scope" });
  fireEvent.change(search, { target: { value: "TEST.LIBS:WIRE" } });
  expect(within(report).getAllByText("test.libs:wire:jar")).toHaveLength(2);
  expect(within(report).queryByText("example:server:jar")).toBeNull();
  fireEvent.change(search, { target: { value: "2.0" } });
  expect(within(report).getAllByText("test.libs:wire:jar")).toHaveLength(2);
  fireEvent.change(scope, { target: { value: "runtime" } });
  const conflict = within(report)
    .getByText("test.libs:wire:jar")
    .closest("li")!;
  expect(within(conflict).getByText("競合")).toBeTruthy();
  fireEvent.click(within(conflict).getByRole("button", { name: /依存経路/ }));
  expect(within(conflict).getByText("example:server:jar:1.0")).toBeTruthy();
  fireEvent.change(scope, { target: { value: "" } });
  fireEvent.click(within(report).getByRole("checkbox", { name: "競合のみ" }));
  expect(within(report).getAllByText("test.libs:wire:jar")).toHaveLength(1);
  fireEvent.change(scope, { target: { value: "test" } });
  expect(
    within(report).getByText("条件に一致する依存関係がありません。"),
  ).toBeTruthy();
});

it("直接依存だけ実行前の POM の宣言行を開き、別の行へ移動したあとの応答を無視する", async () => {
  const previousLine = deferred<number>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(previousLine.promise)
    .mockResolvedValueOnce(2)
    .mockResolvedValueOnce({
      exists: true,
      text: "<dependencies>\n  <dependency>\n    <artifactId>server</artifactId>\n  </dependency>",
    });
  vi.stubGlobal("grove", { invoke });
  showHistory();
  const report = openReport();
  const buttons = within(report).getAllByRole("button", {
    name: /POM の宣言行/,
  });
  expect(buttons).toHaveLength(2);
  fireEvent.click(
    within(report).getByRole("button", {
      name: /POM の宣言行.*example:client:jar/,
    }),
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "mavenDependencyDeclaration",
    "session",
    revision,
    "apps/api",
    { groupId: "example", artifactId: "client", type: "jar" },
  );
  fireEvent.click(
    within(report).getByRole("button", {
      name: /POM の宣言行.*example:server:jar/,
    }),
  );
  expect((await within(report).findByText("2 <dependency>")).tagName).toBe(
    "MARK",
  );
  expect(invoke).toHaveBeenLastCalledWith(
    "snapshotFile",
    "session",
    revision,
    "apps/api/pom.xml",
  );
  expect(within(report).getByText("apps/api/pom.xml:2")).toBeTruthy();
  await act(async () => previousLine.resolve(1));
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(within(report).queryByText("apps/api/pom.xml:1")).toBeNull();
});

it("実行前の POM で照合できない依存に別の行を表示しない", async () => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  showHistory({ ...result, modulePath: undefined });
  openReport();
  fireEvent.click(
    screen.getByRole("button", { name: /POM の宣言行.*example:client:jar/ }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "宣言行を照合できませんでした",
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "mavenDependencyDeclaration",
    "session",
    revision,
    "",
    { groupId: "example", artifactId: "client", type: "jar" },
  );
  expect(document.querySelector("mark")).toBeNull();
});

function openReport() {
  fireEvent.click(
    screen.getByRole("button", { name: "Maven の依存関係ツリーを開く" }),
  );
  return screen.getByRole("dialog", { name: "Maven の依存関係ツリー" });
}

it("履歴から詳細を開くと検索欄にフォーカスが移り、閉じると履歴のボタンへ戻る", () => {
  showHistory();
  expect(screen.queryAllByText("test.libs:wire:jar")).toHaveLength(0);
  const opener = screen.getByRole("button", {
    name: "Maven の依存関係ツリーを開く",
  });
  opener.focus();
  const report = openReport();
  expect(document.activeElement).toBe(
    within(report).getByRole("searchbox", {
      name: "座標・バージョンで絞り込む",
    }),
  );
  fireEvent.click(within(report).getByRole("button", { name: "結果を閉じる" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("依存関係ゼロでも警告を区別し、実行ログの確認先を伝える", () => {
  showHistory({
    ...result,
    mavenDependencies: {
      kind: "tree",
      warning: true,
      tree: { root: "example:api:jar:1.0", nodes: [] },
    },
  });
  expect(screen.getByText("Maven の依存関係はありません。")).toBeTruthy();
  const report = openReport();
  expect(within(report).getByText(/Maven が警告.*実行ログを確認/)).toBeTruthy();
  expect(within(report).queryByRole("searchbox")).toBeNull();
  expect(within(report).getByText("example:api:jar:1.0")).toBeTruthy();
});

it.each([
  ["unavailable", "Maven の依存ツリー出力を取得できませんでした。"],
  ["limit", "Maven の依存ツリーが読み込み上限を超えました。"],
  ["invalid", "Maven の依存ツリー出力を読み取れませんでした。"],
] as const)(
  "失敗した実行を空のツリーと扱わず %s の理由を伝える",
  (kind, message) => {
    showHistory({ ...result, state: "failed", mavenDependencies: { kind } });
    expect(screen.getByText(/失敗 · apps\/api/)).toBeTruthy();
    expect(screen.getByText(new RegExp(message))).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Maven の依存関係ツリーを開く" }),
    ).toBeNull();
  },
);

it("推移依存で絞り込んだ経路から、始点となる直接依存の宣言行を開ける", async () => {
  const invoke = vi.fn().mockResolvedValueOnce(2).mockResolvedValueOnce({
    exists: true,
    text: "<dependencies>\n  <dependency>\n    <artifactId>server</artifactId>",
  });
  vi.stubGlobal("grove", { invoke });
  showHistory();
  const report = openReport();
  fireEvent.change(within(report).getByRole("searchbox"), {
    target: { value: "wire" },
  });
  fireEvent.click(
    within(report).getByRole("button", {
      name: /依存経路.*test.libs:wire:jar:1.0/,
    }),
  );
  fireEvent.click(
    within(report).getByRole("button", {
      name: /直接依存の POM の宣言行.*example:server:jar/,
    }),
  );
  expect(await within(report).findByText("apps/api/pom.xml:2")).toBeTruthy();
  expect(invoke).toHaveBeenNthCalledWith(
    1,
    "mavenDependencyDeclaration",
    "session",
    revision,
    "apps/api",
    { groupId: "example", artifactId: "server", type: "jar" },
  );
  expect(within(report).getByRole("list", { name: "依存経路" })).toBeTruthy();
});

it("依存管理で書き換えられた元の要求版を検索し、管理後の版と採用版を見分ける", () => {
  showHistory({
    ...result,
    mavenDependencies: {
      ...result.mavenDependencies,
      tree: {
        ...result.mavenDependencies.tree,
        nodes: [
          ...nodes.slice(0, 3),
          {
            ...nodes[3],
            note: "version managed from 1.1; scope managed from compile",
          },
          nodes[4],
        ],
      },
    },
  });
  const report = openReport();
  fireEvent.change(within(report).getByRole("searchbox"), {
    target: { value: "1.1" },
  });
  const conflict = within(report)
    .getByText("test.libs:wire:jar")
    .closest("li")!;
  expect(conflict.textContent).toContain("元の要求版 1.1");
  expect(conflict.textContent).toContain("管理後の版 1.0");
  expect(conflict.textContent).toContain("採用版 2.0");
  fireEvent.click(within(conflict).getByRole("button", { name: /依存経路/ }));
  expect(
    within(conflict).getByText(
      "version managed from 1.1; scope managed from compile",
    ),
  ).toBeTruthy();
});
