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
import { deferred } from "../../../test/deferred.ts";
import { RunTasks } from "./RunTasks.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("実行時のコミットを入力して Java のフレームからソースの行を読む", async () => {
  const commit = "a".repeat(40);
  const path = "src/example/Invoice.java";
  const invoke = vi.fn(async (operation: string, ..._args: unknown[]) => {
    if (operation === "javaTraceSources")
      return { commit, sourcePaths: [path], unverifiedModulePaths: [] };
    if (operation === "javaTraceSource")
      return "package example;\nclass Invoice {}\n";
    return [];
  });
  vi.stubGlobal("grove", { invoke });
  try {
    render(<RunTasks id="session" repo="repo" busy={false} done={() => {}} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Java スタックトレース" }),
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "スタックトレースの本文" }),
      {
        target: {
          value:
            "java.lang.Exception\n\tat example.Invoice.main(Invoice.java:2)",
        },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "解析する" }));
    fireEvent.change(
      screen.getByRole("textbox", { name: "実行時のコミット ID" }),
      {
        target: { value: commit },
      },
    );
    const frame = screen.getByRole("button", {
      name: "example.Invoice.main(Invoice.java:2)",
    });
    frame.focus();
    fireEvent.click(frame);
    const candidates = await screen.findByRole("region", {
      name: "ソース候補",
    });
    expect(document.activeElement).toBe(candidates);
    fireEvent.click(screen.getByRole("button", { name: path }));
    expect(await screen.findByText("2 class Invoice {}")).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith(
      "javaTraceSources",
      "session",
      expect.any(String),
      commit,
      "example/Invoice.java",
      undefined,
      undefined,
    );
    expect(invoke).toHaveBeenCalledWith(
      "javaTraceSource",
      "session",
      expect.any(String),
      commit,
      path,
    );
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it("JUnit XML の例外から版不明の候補を表示し、選ぶまでソースを読まない", async () => {
  const commit = "b".repeat(40);
  const sourceTrace =
    "java.lang.Exception: sample\n\tat example.Invoice.main(Invoice.java:2)";
  const path = "billing/src/main/java/example/Invoice.java";
  const invoke = vi.fn(async (operation: string, ..._args: unknown[]) => {
    if (operation === "read")
      return (
        '<testsuite><testcase name="invoice"><failure><![CDATA[' +
        sourceTrace +
        "]]></failure></testcase></testsuite>"
      );
    if (operation === "javaTraceSources")
      return { commit, sourcePaths: [path], unverifiedModulePaths: [] };
    if (operation === "javaTraceSource")
      return "package example;\nclass Invoice {}\n";
    return [];
  });
  vi.stubGlobal("grove", { invoke });
  try {
    render(<RunTasks id="session" repo="repo" busy={false} done={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "XML テストレポート" }));
    fireEvent.change(
      screen.getByRole("textbox", { name: "XML レポートのパス" }),
      {
        target: { value: "result.xml" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "XML を読み込む" }));
    (await screen.findByText("invoice", { exact: true })).closest(
      "details",
    )!.open = true;
    fireEvent.click(
      await screen.findByRole("button", { name: "Java のソースを調べる" }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "example.Invoice.main(Invoice.java:2)",
      }),
    );
    expect(
      await screen.findByText("検索開始時の HEAD の候補（実行時の版は不明）"),
    ).toBeTruthy();
    expect(
      invoke.mock.calls.some(([operation]) => operation === "javaTraceSource"),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: path }));
    expect(await screen.findByText("2 class Invoice {}")).toBeTruthy();
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it("セッションを切り替えた後で前の検索結果が返っても現在の候補を保持する", async () => {
  const oldCommit = "a".repeat(40);
  const newCommit = "b".repeat(40);
  type CandidateResult = {
    commit: string;
    sourcePaths: string[];
    unverifiedModulePaths: string[];
  };
  let resolveOld!: (result: CandidateResult) => void;
  const oldResponse = new Promise<CandidateResult>((resolve) => {
    resolveOld = resolve;
  });
  const invoke = vi.fn(async (operation: string, session?: string) => {
    if (operation !== "javaTraceSources") return [];
    if (session === "earlier") return oldResponse;
    return {
      commit: newCommit,
      sourcePaths: ["new/src/example/Invoice.java"],
      unverifiedModulePaths: [],
    };
  });
  vi.stubGlobal("grove", { invoke });
  const tasks = (id: string) => (
    <RunTasks id={id} repo="repo" busy={false} done={() => {}} />
  );
  const findFrame = () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Java スタックトレース" }),
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "スタックトレースの本文" }),
      {
        target: {
          value:
            "java.lang.Exception\n\tat example.Invoice.main(Invoice.java:2)",
        },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "解析する" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "example.Invoice.main(Invoice.java:2)",
      }),
    );
  };
  try {
    const view = render(tasks("earlier"));
    findFrame();
    expect(screen.getByText("ソース候補を探しています…")).toBeTruthy();
    view.rerender(tasks("later"));
    expect(invoke).toHaveBeenCalledWith(
      "cancelJavaTraceRead",
      "earlier",
      expect.any(String),
    );
    findFrame();
    await screen.findByText(newCommit, { exact: true });
    await act(async () => {
      resolveOld({
        commit: oldCommit,
        sourcePaths: ["old/src/example/Invoice.java"],
        unverifiedModulePaths: [],
      });
    });
    expect(screen.getByText(newCommit, { exact: true })).toBeTruthy();
    expect(screen.queryByText(oldCommit, { exact: true })).toBeNull();
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it("上限を超える貼り付けで入力中のスタックトレースを保持する", () => {
  vi.stubGlobal("grove", { invoke: async () => [] });
  try {
    render(<RunTasks id="session" repo="repo" busy={false} done={() => {}} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Java スタックトレース" }),
    );
    const field = screen.getByRole("textbox", {
      name: "スタックトレースの本文",
    }) as HTMLTextAreaElement;
    const existing = "java.lang.IllegalStateException: existing trace";
    fireEvent.change(field, { target: { value: existing } });
    const handled = fireEvent.paste(field, {
      clipboardData: { getData: () => "x".repeat(256 * 1024 + 1) },
    });
    expect(handled).toBe(false);
    expect(field.value).toBe(existing);
    expect(screen.getByRole("alert").textContent).toContain(
      "対象の例外に絞って",
    );
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it("候補の絞り込みでは検索開始時の版を使い、確認できないモジュールや行を明示する", async () => {
  const commit = "a".repeat(64);
  const path = "modules/billing/example/Invoice.java";
  const invoke = vi.fn(async (operation: string, ...args: unknown[]) => {
    if (operation === "jobs") return [];
    if (operation === "javaTraceSources") {
      if (args[5] === undefined)
        return {
          commit,
          sourcePaths: [],
          unverifiedModulePaths: [],
          truncated: true,
        };
      if (args[5] === "modules/billing")
        return { commit, sourcePaths: [], unverifiedModulePaths: [path] };
    }
    if (operation === "javaTraceSource")
      return "package example;\nclass Invoice {}\n";
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks id="session" repo="repo" busy={false} done={() => {}} />);
  fireEvent.click(
    screen.getByRole("button", { name: "Java スタックトレース" }),
  );
  const trace =
    "java.lang.Exception\n\tat billing/example.Invoice.run(Invoice.java:42)";
  fireEvent.change(
    screen.getByRole("textbox", { name: "スタックトレースの本文" }),
    {
      target: { value: trace },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "解析する" }));
  const frame = screen.getByRole("button", {
    name: "billing/example.Invoice.run(Invoice.java:42)",
  });
  const commitField = screen.getByRole("textbox", {
    name: "実行時のコミット ID",
  });
  fireEvent.change(commitField, { target: { value: "short-id" } });
  fireEvent.click(frame);
  expect(screen.getByRole("alert").textContent).toContain(
    "完全なコミット ID を入力してください。",
  );
  expect(
    invoke.mock.calls.filter(([operation]) => operation === "javaTraceSources"),
  ).toEqual([]);
  fireEvent.change(commitField, { target: { value: "" } });
  fireEvent.click(frame);
  expect(await screen.findByText(/256 件を超えました/)).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith(
    "javaTraceSources",
    "session",
    expect.any(String),
    undefined,
    "example/Invoice.java",
    "billing",
    undefined,
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: "作業ツリーからの相対ディレクトリ" }),
    {
      target: { value: " ./modules/billing/ " },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "候補を検索" }));
  expect(await screen.findByText("モジュール未確認の候補")).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith(
    "javaTraceSources",
    "session",
    expect.any(String),
    commit,
    "example/Invoice.java",
    "billing",
    "modules/billing",
  );
  fireEvent.click(screen.getByRole("button", { name: path }));
  const source = await screen.findByRole("region", { name: "ソース行" });
  expect(
    within(source).getByText("この候補のモジュールは未確認です。"),
  ).toBeTruthy();
  expect(
    within(source).getByText("候補のコード（実行時の版は不明）"),
  ).toBeTruthy();
  expect((await within(source).findByRole("alert")).textContent).toContain(
    "このコミットに該当行がありません。",
  );
  expect(invoke).toHaveBeenLastCalledWith(
    "javaTraceSource",
    "session",
    expect.any(String),
    commit,
    path,
  );
  fireEvent.click(screen.getByRole("button", { name: "本文を編集" }));
  const editor = screen.getByRole("textbox", {
    name: "スタックトレースの本文",
  });
  expect(editor).toHaveProperty("value", trace);
  expect(document.activeElement).toBe(editor);
  expect(screen.queryByRole("region", { name: "ソース行" })).toBeNull();
});

it("同じ候補画面で別ファイルへ移ると、前のソース読込を中断して遅い応答を破棄する", async () => {
  const commit = "b".repeat(40);
  const first = "first/example/Invoice.java";
  const second = "second/example/Invoice.java";
  const pending = deferred<string>();
  let canceled = false;
  const invoke = vi.fn(async (operation: string, ...args: unknown[]) => {
    if (operation === "jobs") return [];
    if (operation === "javaTraceSources")
      return {
        commit,
        sourcePaths: [first, second],
        unverifiedModulePaths: [],
      };
    if (operation === "javaTraceSource") {
      if (args[3] === first) return pending.promise;
      if (!canceled) return { canceled: true };
      return "package example;\nclass SecondInvoice {}\n";
    }
    if (operation === "cancelJavaTraceRead") {
      canceled = true;
      return;
    }
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("grove", { invoke });
  render(<RunTasks id="session" repo="repo" busy={false} done={() => {}} />);
  fireEvent.click(
    screen.getByRole("button", { name: "Java スタックトレース" }),
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: "スタックトレースの本文" }),
    {
      target: {
        value: "java.lang.Exception\n\tat example.Invoice.run(Invoice.java:2)",
      },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "解析する" }));
  const frame = screen.getByRole("button", {
    name: "example.Invoice.run(Invoice.java:2)",
  });
  fireEvent.click(frame);
  fireEvent.click(await screen.findByRole("button", { name: second }));
  expect(
    await screen.findByText(/別の読み込みが始まったため中断しました/),
  ).toBeTruthy();
  fireEvent.click(frame);
  fireEvent.click(await screen.findByRole("button", { name: first }));
  const firstRequest = invoke.mock.calls.find(
    ([operation, , , , path]) =>
      operation === "javaTraceSource" && path === first,
  );
  expect(firstRequest).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: second }));
  expect(invoke).toHaveBeenCalledWith(
    "cancelJavaTraceRead",
    "session",
    firstRequest?.[2],
  );
  expect(await screen.findByText("2 class SecondInvoice {}")).toBeTruthy();
  await act(async () =>
    pending.resolve("package example;\nclass StaleInvoice {}\n"),
  );
  expect(screen.queryByText(/StaleInvoice/)).toBeNull();
  expect(screen.getByText("2 class SecondInvoice {}")).toBeTruthy();
});
