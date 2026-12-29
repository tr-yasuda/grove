// @vitest-environment jsdom
import { createHash, webcrypto } from "node:crypto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NodeRunPreview } from "../../../src/modules/nodeRun/contract.ts";
import { deferred } from "../../../test/deferred.ts";
import { NodeRunLaunch } from "./NodeRunLaunch.tsx";

const title = "Node.js を実行またはデバッグ";
const source = 'console.log("confirmed source");';
const version = createHash("sha256").update(source).digest("hex");
const draft = {
  session: "orders-session",
  path: "orders.mjs",
  source,
  selectedLine: () => 4,
  disabled: false,
};

function confirmation(overrides: Partial<NodeRunPreview> = {}): NodeRunPreview {
  return {
    kind: "ready",
    token: "approval-1",
    path: draft.path,
    cwd: "/worktree/orders",
    executable: "/bin/node",
    mode: "debug",
    args: [],
    breakpoints: [4],
    pauseOnExceptions: "none",
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("無効な引数や停止点を直すまでは実行確認に進めず、有効な値をそのまま確認できる", async () => {
  const user = userEvent.setup();
  const args = ["--report", "two words", ""];
  const invoke = vi.fn().mockResolvedValue(
    confirmation({
      args,
      breakpoints: [],
      pauseOnExceptions: "uncaught",
    }),
  );
  vi.stubGlobal("grove", { invoke });
  const onRunChange = vi.fn();
  render(<NodeRunLaunch {...draft} onRunChange={onRunChange} />);
  const launcher = screen.getByRole("button", { name: title });
  await user.click(launcher);
  const dialog = within(screen.getByRole("dialog", { name: title }));
  const review = dialog.getByRole("button", { name: "実行内容を確認" });
  const argumentText = dialog.getByRole("textbox", {
    name: "引数（JSON 配列）",
  });
  for (const invalid of [
    "[",
    "{}",
    "[7]",
    String.raw`["\u0000"]`,
    JSON.stringify(["a".repeat(1_025)]),
    JSON.stringify(Array.from({ length: 65 }, () => "arg")),
  ]) {
    fireEvent.change(argumentText, { target: { value: invalid } });
    await user.click(review);
    expect(dialog.getByRole("alert").textContent).toMatch(
      /引数を文字列の JSON 配列/,
    );
    expect(invoke).not.toHaveBeenCalled();
  }
  fireEvent.change(argumentText, { target: { value: JSON.stringify(args) } });
  await user.selectOptions(
    dialog.getByRole("combobox", { name: "モード" }),
    "デバッグ",
  );
  const lines = dialog.getByRole("textbox", { name: /停止点の行番号/ });
  expect((lines as HTMLInputElement).value).toBe("4");
  for (const invalid of ["1,2.5", "0", "9007199254740992"]) {
    fireEvent.change(lines, { target: { value: invalid } });
    await user.click(review);
    expect(dialog.getByRole("alert").textContent).toMatch(/停止点に正の行番号/);
    expect(invoke).not.toHaveBeenCalled();
  }
  fireEvent.change(lines, {
    target: {
      value: Array.from({ length: 33 }, (_, index) => index + 1).join(","),
    },
  });
  await user.click(review);
  expect(dialog.getByRole("alert").textContent).toMatch(/停止点に正の行番号/);
  expect(invoke).not.toHaveBeenCalled();
  await user.clear(lines);
  await user.selectOptions(
    dialog.getByRole("combobox", { name: "例外で停止" }),
    "未捕捉の例外のみ",
  );
  await user.click(review);

  expect(await dialog.findByText("起動時の停止")).toBeTruthy();
  expect(dialog.getByText("未捕捉の例外のみ")).toBeTruthy();
  expect(dialog.getByText(/ES Modules の読み込み中の例外/)).toBeTruthy();
  expect(dialog.getByText(JSON.stringify(args))).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    [
      "prepareNodeRun",
      draft.session,
      draft.path,
      {
        version,
        mode: "debug",
        args,
        breakpoints: [],
        pauseOnExceptions: "uncaught",
      },
    ],
  ]);
  expect(onRunChange).not.toHaveBeenCalled();

  const cancel = dialog.getByRole("button", { name: "キャンセル" });
  expect(document.activeElement).toBe(cancel);
  await user.click(cancel);
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelNodeRunPreview",
    draft.session,
    "approval-1",
  );
  expect(document.activeElement).toBe(launcher);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("確認後にファイルが変わったら古い承認を解放し、開き直した版だけを実行できる", async () => {
  const user = userEvent.setup();
  const changedSource = 'console.log("new source");';
  const onRunChange = vi.fn();
  const first = deferred<NodeRunPreview>();
  const invoke = vi.fn((method: string): Promise<unknown> => {
    if (method === "prepareNodeRun") return first.promise;
    return Promise.resolve(undefined);
  });
  vi.stubGlobal("grove", { invoke });
  const view = render(<NodeRunLaunch {...draft} onRunChange={onRunChange} />);

  await user.click(screen.getByRole("button", { name: title }));
  await user.click(screen.getByRole("button", { name: "実行内容を確認" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "prepareNodeRun",
      draft.session,
      draft.path,
      expect.objectContaining({ version }),
    ),
  );

  view.rerender(
    <NodeRunLaunch
      {...draft}
      source={changedSource}
      disabled
      onRunChange={onRunChange}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    (screen.getByRole("button", { name: title }) as HTMLButtonElement).disabled,
  ).toBe(true);
  await act(async () => first.resolve(confirmation({ token: "outdated" })));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelNodeRunPreview",
    draft.session,
    "outdated",
  );
  expect(onRunChange).not.toHaveBeenCalled();

  invoke.mockImplementation((method) =>
    Promise.resolve(
      method === "prepareNodeRun"
        ? confirmation({ token: "latest", mode: "run", breakpoints: [] })
        : { kind: "started", id: "run-current" },
    ),
  );
  view.rerender(
    <NodeRunLaunch
      {...draft}
      source={changedSource}
      onRunChange={onRunChange}
    />,
  );
  await user.click(screen.getByRole("button", { name: title }));
  await user.click(screen.getByRole("button", { name: "実行内容を確認" }));
  const start = await screen.findByRole("button", { name: "実行を開始" });
  expect(invoke).toHaveBeenLastCalledWith(
    "prepareNodeRun",
    draft.session,
    draft.path,
    expect.objectContaining({
      version: createHash("sha256").update(changedSource).digest("hex"),
    }),
  );
  await user.click(start);
  expect(
    invoke.mock.calls.filter(([method]) => method === "startNodeRun"),
  ).toEqual([["startNodeRun", draft.session, "latest"]]);
  expect(onRunChange).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "run-current",
      path: draft.path,
      mode: "run",
      phase: "starting",
    }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("古い起動確認で失敗したら、モードの変更を反映して新しい確認を取り直す", async () => {
  const user = userEvent.setup();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(confirmation({ pauseOnExceptions: "all" }))
    .mockResolvedValueOnce({ kind: "changed" })
    .mockResolvedValueOnce(
      confirmation({ token: "cpu-approval", mode: "cpu", breakpoints: [] }),
    )
    .mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  render(<NodeRunLaunch {...draft} onRunChange={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: title }));
  await user.selectOptions(
    screen.getByRole("combobox", { name: "モード" }),
    "デバッグ",
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "例外で停止" }),
    "すべての例外",
  );
  await user.click(screen.getByRole("button", { name: "実行内容を確認" }));
  expect(await screen.findByText("すべての例外")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "実行を開始" }));

  expect((await screen.findByRole("alert")).textContent).toMatch(
    /ファイルを開き直して再確認してください/,
  );
  expect(screen.queryByRole("button", { name: "実行を開始" })).toBeNull();
  await user.selectOptions(
    screen.getByRole("combobox", { name: "モード" }),
    "CPU 計測",
  );
  expect(screen.queryByRole("combobox", { name: "例外で停止" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "実行内容を確認" }));
  expect(await screen.findByText(/短時間で終了する実行向け/)).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    [
      "prepareNodeRun",
      draft.session,
      draft.path,
      {
        version,
        mode: "debug",
        args: [],
        breakpoints: [4],
        pauseOnExceptions: "all",
      },
    ],
    ["startNodeRun", draft.session, "approval-1"],
    [
      "prepareNodeRun",
      draft.session,
      draft.path,
      {
        version,
        mode: "cpu",
        args: [],
        breakpoints: [],
        pauseOnExceptions: "none",
      },
    ],
  ]);
});

it.each([
  ["unavailable", /Grove の起動環境の PATH を確認/],
  ["busy", /停止または完了してから再試行/],
  ["lineSeparators", /通常実行を選ぶか、ファイルの行区切りを確認/],
] as const)(
  "実行確認が %s の場合に対処を表示し、実行ボタンは表示しない",
  async (kind, message) => {
    const user = userEvent.setup();
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ kind })
      .mockResolvedValueOnce(confirmation({ mode: "run", breakpoints: [] }))
      .mockResolvedValue(undefined);
    vi.stubGlobal("grove", { invoke });
    const onRunChange = vi.fn();
    render(<NodeRunLaunch {...draft} onRunChange={onRunChange} />);

    await user.click(screen.getByRole("button", { name: title }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "モード" }),
      "デバッグ",
    );
    await user.click(screen.getByRole("button", { name: "実行内容を確認" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(message);
    expect(screen.queryByRole("button", { name: "実行を開始" })).toBeNull();
    expect(onRunChange).not.toHaveBeenCalled();
    expect(invoke.mock.calls.map(([method]) => method)).toEqual([
      "prepareNodeRun",
    ]);

    await user.selectOptions(
      screen.getByRole("combobox", { name: "モード" }),
      "実行",
    );
    await user.click(screen.getByRole("button", { name: "実行内容を確認" }));
    expect(
      await screen.findByRole("button", { name: "実行を開始" }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(invoke).toHaveBeenLastCalledWith(
      "prepareNodeRun",
      draft.session,
      draft.path,
      {
        version,
        mode: "run",
        args: [],
        breakpoints: [],
        pauseOnExceptions: "none",
      },
    );
  },
);

it("確認の通信に失敗した場合は入力済みの引数を保持し、再確認できる", async () => {
  const user = userEvent.setup();
  const args = ["pending order"];
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(Error("connection lost"))
    .mockResolvedValueOnce(confirmation({ args, mode: "run", breakpoints: [] }))
    .mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  render(<NodeRunLaunch {...draft} onRunChange={vi.fn()} />);

  await user.click(screen.getByRole("button", { name: title }));
  const argument = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "引数（JSON 配列）",
  });
  fireEvent.change(argument, { target: { value: JSON.stringify(args) } });
  const review = screen.getByRole("button", { name: "実行内容を確認" });
  await user.click(review);
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Node.js の実行に失敗しました。",
  );
  expect(argument.value).toBe(JSON.stringify(args));
  await user.click(review);
  expect(await screen.findByText(JSON.stringify(args))).toBeTruthy();
  expect(invoke.mock.calls[0]).toEqual(invoke.mock.calls[1]);
});

it("ファイルの指紋を計算中にキャンセルすると、計算が終わっても実行内容を取得しない", async () => {
  const user = userEvent.setup();
  const pending = deferred<ArrayBuffer>();
  const digest = vi.fn(() => pending.promise);
  vi.stubGlobal("crypto", { subtle: { digest } });
  const invoke = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  const onRunChange = vi.fn();
  render(<NodeRunLaunch {...draft} onRunChange={onRunChange} />);

  const launcher = screen.getByRole("button", { name: title });
  await user.click(launcher);
  await user.click(screen.getByRole("button", { name: "実行内容を確認" }));
  expect(digest).toHaveBeenCalledOnce();
  await user.click(screen.getByRole("button", { name: "キャンセル" }));
  const result = await webcrypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(source),
  );
  await act(async () => pending.resolve(result));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  expect(onRunChange).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(launcher);
});

it("起動要求の通信が失敗したら、同じ承認で起動を繰り返さず再確認を求める", async () => {
  const user = userEvent.setup();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(confirmation({ mode: "run" }))
    .mockRejectedValueOnce(Error("connection lost"))
    .mockResolvedValueOnce(confirmation({ token: "new-approval", mode: "run" }))
    .mockResolvedValue(undefined);
  vi.stubGlobal("grove", { invoke });
  render(<NodeRunLaunch {...draft} onRunChange={vi.fn()} />);

  await user.click(screen.getByRole("button", { name: title }));
  await user.click(screen.getByRole("button", { name: "実行内容を確認" }));
  await user.click(await screen.findByRole("button", { name: "実行を開始" }));
  expect((await screen.findByRole("alert")).textContent).toBe(
    "Node.js の実行に失敗しました。",
  );
  expect(screen.queryByRole("button", { name: "実行を開始" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "実行内容を確認" }));
  expect(
    await screen.findByRole("button", { name: "実行を開始" }),
  ).toBeTruthy();
  expect(
    invoke.mock.calls.filter(([method]) => method === "startNodeRun"),
  ).toEqual([["startNodeRun", draft.session, "approval-1"]]);
});

it("シェルの実行前にインタープリターと引数を確認して、明示的に起動する", async () => {
  const user = userEvent.setup();
  const path = "report.bash";
  const source = "printf '%s' \"$1\"";
  const args = ["two words", "", "🧪"];
  const invoke = vi.fn().mockImplementation((operation: string) => {
    if (operation === "prepareShellRun")
      return Promise.resolve(
        confirmation({
          path,
          executable: "/bin/bash",
          interpreter: "bash",
          mode: "run",
          breakpoints: [],
          args,
        }),
      );
    return Promise.resolve({ kind: "started", id: "run-1" });
  });
  vi.stubGlobal("grove", { invoke });
  const onRunChange = vi.fn();
  render(
    <NodeRunLaunch
      {...draft}
      runner="shell"
      path={path}
      source={source}
      onRunChange={onRunChange}
    />,
  );

  await user.click(
    screen.getByRole("button", { name: "シェルスクリプトを実行" }),
  );
  const dialog = within(
    screen.getByRole("dialog", { name: "シェルスクリプトを実行" }),
  );
  const input = dialog.getByRole("textbox", { name: "引数（JSON 配列）" });
  expect(dialog.queryByRole("combobox")).toBeNull();
  fireEvent.change(input, { target: { value: '["\\ud800"]' } });
  await user.click(dialog.getByRole("button", { name: "実行内容を確認" }));
  expect(dialog.getByRole("alert").textContent).toContain(
    "引数を文字列の JSON 配列で",
  );
  expect(invoke).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: JSON.stringify(args) } });
  await user.click(dialog.getByRole("button", { name: "実行内容を確認" }));
  await dialog.findByText("/bin/bash");
  expect(dialog.getByText("bash")).toBeDefined();
  expect(dialog.getByText(JSON.stringify(args))).toBeDefined();
  expect(dialog.getByText(/BASH_SOURCE/)).toBeDefined();
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "prepareShellRun",
    draft.session,
    path,
    {
      version: createHash("sha256").update(source).digest("hex"),
      args,
    },
  );
  expect(onRunChange).not.toHaveBeenCalled();

  await user.click(dialog.getByRole("button", { name: "実行を開始" }));
  expect(invoke).toHaveBeenLastCalledWith(
    "startNodeRun",
    draft.session,
    "approval-1",
  );
  expect(onRunChange).toHaveBeenCalledWith(
    expect.objectContaining({
      id: "run-1",
      path,
      interpreter: "bash",
    }),
  );
});

it.each([
  ["unavailable", "シェルを起動できません"],
  ["shellBom", "先頭の UTF-8 BOM を取り除き"],
  ["shellShebang", "引数を伴わない sh または bash"],
] as const)(
  "シェルの確認を作れない理由 %s と利用者の操作を表示する",
  async (kind, guidance) => {
    const user = userEvent.setup();
    const invoke = vi.fn().mockResolvedValue({ kind });
    vi.stubGlobal("grove", { invoke });
    render(
      <NodeRunLaunch
        {...draft}
        runner="shell"
        path="report.sh"
        onRunChange={vi.fn()}
      />,
    );
    await user.click(
      screen.getByRole("button", { name: "シェルスクリプトを実行" }),
    );
    await user.click(screen.getByRole("button", { name: "実行内容を確認" }));
    expect((await screen.findByRole("alert")).textContent).toContain(guidance);
    expect(screen.queryByRole("button", { name: "実行を開始" })).toBeNull();
  },
);

it("Groovy の対象と引数を確認し、デバッグの選択を出さずに実行する", async () => {
  const user = userEvent.setup();
  const path = "scripts/集計.groovy";
  const source = "println 'ready'";
  const args = ["@args", "--version", ""];
  const invoke = vi.fn().mockImplementation((operation: string) => {
    if (operation === "prepareGroovyRun")
      return Promise.resolve(
        confirmation({
          path,
          executable: "/opt/groovy/bin/groovy",
          interpreter: "groovy",
          mode: "run",
          breakpoints: [],
          args,
        }),
      );
    return Promise.resolve({ kind: "started", id: "run-1" });
  });
  vi.stubGlobal("grove", { invoke });
  const onRunChange = vi.fn();
  render(
    <NodeRunLaunch
      {...draft}
      runner="groovy"
      path={path}
      source={source}
      onRunChange={onRunChange}
    />,
  );
  const launcher = screen.getByRole("button", {
    name: "Groovy スクリプトを実行",
  });
  await user.click(launcher);
  const dialog = within(
    screen.getByRole("dialog", { name: "Groovy スクリプトを実行" }),
  );
  expect(dialog.queryByRole("combobox")).toBeNull();
  fireEvent.change(dialog.getByRole("textbox", { name: "引数（JSON 配列）" }), {
    target: { value: JSON.stringify(args) },
  });
  await user.click(dialog.getByRole("button", { name: "実行内容を確認" }));
  await dialog.findByText("/opt/groovy/bin/groovy");
  expect(dialog.getByText(path)).toBeDefined();
  expect(dialog.getByText(JSON.stringify(args))).toBeDefined();
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "prepareGroovyRun",
    draft.session,
    path,
    {
      version: createHash("sha256").update(source).digest("hex"),
      args,
    },
  );
  expect(onRunChange).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: "実行を開始" }));
  expect(invoke).toHaveBeenLastCalledWith(
    "startNodeRun",
    draft.session,
    "approval-1",
  );
  expect(onRunChange).toHaveBeenCalledWith(
    expect.objectContaining({ id: "run-1", path, interpreter: "groovy" }),
  );
});

it.each([
  ["unavailable", "PATH に groovy と対応する JDK"],
  ["groovyBom", "先頭の UTF-8 BOM を取り除き"],
])(
  "Groovy の実行確認に進めないときは原因 %s の対処を案内する",
  async (kind, message) => {
    const user = userEvent.setup();
    const invoke = vi.fn().mockResolvedValue({ kind });
    vi.stubGlobal("grove", { invoke });
    render(
      <NodeRunLaunch
        {...draft}
        runner="groovy"
        path="report.groovy"
        onRunChange={vi.fn()}
      />,
    );
    await user.click(
      screen.getByRole("button", { name: "Groovy スクリプトを実行" }),
    );
    await user.click(screen.getByRole("button", { name: "実行内容を確認" }));
    expect((await screen.findByRole("alert")).textContent).toContain(message);
    expect(screen.queryByRole("button", { name: "実行を開始" })).toBeNull();
  },
);
