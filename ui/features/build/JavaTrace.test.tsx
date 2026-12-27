// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RunTasks } from "./RunTasks.tsx";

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
