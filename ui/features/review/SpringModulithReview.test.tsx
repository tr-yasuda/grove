// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  SpringModulithResult,
  SpringModulithSource,
} from "../../../src/modules/modulith/contract.ts";
import { deferred } from "../../../test/deferred.ts";
import { SpringModulithReview } from "./SpringModulithReview.tsx";

const base = "a".repeat(40);
const target = "b".repeat(40);
const version = "c".repeat(64);
const path = "demo/checkout/package-info.java";
const title = "Spring Modulith の境界宣言";
const compareLabel = "宣言を比較";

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
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

it("比較中に閉じた要求を取り消し、再表示したダイアログに前の結果を出さない", async () => {
  const first = deferred<SpringModulithResult>();
  const second = deferred<SpringModulithResult>();
  const invoke = vi
    .fn()
    .mockImplementationOnce(() => first.promise)
    .mockRejectedValueOnce(new Error("IPC"))
    .mockImplementationOnce(() => second.promise);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <SpringModulithReview
      session="review"
      base={base}
      target={target}
      worktree
    />,
  );
  const control = screen.getByRole("button", { name: title });
  await user.click(control);
  const dialog = within(screen.getByRole("dialog", { name: title }));
  await user.click(dialog.getByRole("button", { name: compareLabel }));
  expect(dialog.getByText("境界宣言を比較中…")).toBeDefined();
  const [, , , request] = invoke.mock.calls[0];
  await user.click(dialog.getAllByRole("button", { name: "閉じる" })[1]);
  expect(invoke).toHaveBeenCalledWith(
    "cancelSpringModulith",
    "review",
    request,
  );
  await user.click(control);
  const reopened = within(screen.getByRole("dialog", { name: title }));
  await user.click(reopened.getByRole("button", { name: compareLabel }));
  await act(async () => first.resolve({ kind: "jdk" }));
  expect(reopened.queryByRole("alert")).toBeNull();
  await act(async () =>
    second.resolve({
      kind: "compared",
      changes: [],
      issues: [{ path, reason: "unresolved", side: "target" }],
    }),
  );
  expect(
    reopened.getByText("確認できた宣言に差分はありません。"),
  ).toBeDefined();
  expect(reopened.getByText(path)).toBeDefined();
});

it("別の宣言に切り替えた後で古い本文を受け取っても表示せず、比較に使った版で開く", async () => {
  const previous = deferred<SpringModulithSource>();
  const report: SpringModulithResult = {
    kind: "compared",
    changes: [
      {
        path,
        kind: "applicationModule",
        before: {
          annotation: {
            kind: "applicationModule",
            id: null,
            type: "CLOSED",
            allowedDependencies: [],
          },
          packageName: "demo.checkout",
          start: 0,
          end: 18,
          line: 1,
          version,
        },
        after: {
          annotation: {
            kind: "applicationModule",
            id: "checkout",
            type: "OPEN",
            allowedDependencies: ["orders::spi"],
          },
          packageName: "demo.checkout",
          start: 13,
          end: 49,
          line: 2,
          version,
        },
      },
      {
        path,
        kind: "namedInterface",
        before: null,
        after: {
          annotation: { kind: "namedInterface", names: ["spi"] },
          packageName: "demo.checkout",
          start: 50,
          end: 65,
          line: 3,
          version,
        },
      },
    ],
    issues: [
      { path: "legacy/package-info.java", side: "base", reason: "syntax" },
    ],
  };
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(report)
    .mockImplementationOnce(() => previous.promise)
    .mockResolvedValueOnce({
      kind: "source",
      line: 2,
      declaration: '@ApplicationModule(id = "checkout")',
    })
    .mockRejectedValueOnce(new Error("IPC"));
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <SpringModulithReview
      session="review"
      base={base}
      target={target}
      worktree={false}
    />,
  );
  await user.click(screen.getByRole("button", { name: title }));
  const dialog = within(screen.getByRole("dialog", { name: title }));
  await user.click(dialog.getByRole("button", { name: compareLabel }));
  expect(dialog.getByText('["orders::spi"]')).toBeDefined();
  expect(dialog.getByText('["spi"]')).toBeDefined();
  await user.click(dialog.getByRole("button", { name: `比較元 · ${path}:1` }));
  expect(dialog.getByText("宣言を読み込み中…")).toBeDefined();
  await user.click(dialog.getByRole("button", { name: `比較先 · ${path}:2` }));
  expect(invoke).toHaveBeenLastCalledWith("springModulithSource", "review", {
    path,
    revision: target,
    start: 13,
    end: 49,
    version,
    worktree: false,
  });
  const source = () =>
    within(dialog.getByRole("region", { name: "宣言のソース" }));
  expect(
    source().getByText('@ApplicationModule(id = "checkout")'),
  ).toBeDefined();
  await act(async () =>
    previous.resolve({ kind: "source", line: 1, declaration: "以前の宣言" }),
  );
  expect(source().queryByText("以前の宣言")).toBeNull();
  await user.click(dialog.getByRole("button", { name: `比較先 · ${path}:3` }));
  expect(source().getByRole("alert").textContent).toContain(
    "この版の宣言を照合できません",
  );
});

it("比較の通信エラーと再比較後の作業ツリーの変更を案内する", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(new Error("IPC"))
    .mockResolvedValueOnce({
      kind: "compared",
      changes: [
        {
          path,
          kind: "namedInterface",
          before: null,
          after: {
            annotation: { kind: "namedInterface", names: ["spi"] },
            packageName: "demo.checkout",
            start: 5,
            end: 15,
            line: 3,
            version,
          },
        },
      ],
      issues: [],
    })
    .mockResolvedValueOnce({ kind: "stale" })
    .mockResolvedValueOnce({
      kind: "source",
      line: 3,
      declaration: '@NamedInterface("spi")',
    });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <SpringModulithReview
      session="review"
      base={base}
      target={target}
      worktree
    />,
  );
  await user.click(screen.getByRole("button", { name: title }));
  const dialog = within(screen.getByRole("dialog", { name: title }));
  await user.click(dialog.getByRole("button", { name: compareLabel }));
  expect(dialog.getByRole("alert").textContent).toContain(
    "宣言を比較できませんでした",
  );
  await user.click(dialog.getByRole("button", { name: compareLabel }));
  await user.click(
    dialog.getByRole("button", { name: `作業ツリー · ${path}:3` }),
  );
  expect(dialog.getByRole("alert").textContent).toContain(
    "作業ツリーのファイルが変わりました",
  );
  await user.click(
    dialog.getByRole("button", { name: "比較時の Git 版を開く" }),
  );
  expect(invoke).toHaveBeenLastCalledWith("springModulithSource", "review", {
    path,
    revision: target,
    start: 5,
    end: 15,
    version,
    worktree: false,
  });
  expect(dialog.getByText('@NamedInterface("spi")')).toBeDefined();
});

it("開いている比較を保ったまま版の更新を知らせ、再比較で更新後の版を使う", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      kind: "compared",
      changes: [],
      issues: [{ path, side: "target", reason: "input", escapedPath: true }],
    })
    .mockResolvedValueOnce({ kind: "replacements" });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const view = render(
    <SpringModulithReview
      session="review"
      base={base}
      target={target}
      worktree
    />,
  );
  const control = screen.getByRole("button", { name: title });
  await user.click(control);
  const dialog = within(screen.getByRole("dialog", { name: title }));
  const compare = dialog.getByRole("button", { name: compareLabel });
  await user.click(compare);
  expect(
    dialog.getByText("（エスケープしたパス）", { exact: false }),
  ).toBeDefined();
  const updated = "d".repeat(40);
  view.rerender(
    <SpringModulithReview
      session="review"
      base={base}
      target={updated}
      worktree
    />,
  );
  expect(screen.getByRole("button", { name: title, hidden: true })).toBe(
    control,
  );
  expect(
    dialog.getByText("レビューの版が更新されました。", { exact: false }),
  ).toBeDefined();
  await user.click(compare);
  expect(invoke).toHaveBeenLastCalledWith(
    "compareSpringModulith",
    "review",
    { base, target: updated },
    expect.any(String),
  );
  expect(dialog.getByRole("alert").textContent).toContain("Git の置換参照");
});

it("空白数の異なる宣言先を区別し、表示用に置き換えたパスを IPC に渡さない", async () => {
  const oneSpace = "demo/a b/package-info.java";
  const twoSpaces = "demo/a  b/package-info.java";
  const escapedPath = "demo/bad-\\xff path/package-info.java";
  const after = {
    annotation: { kind: "namedInterface", names: ["spi"] },
    packageName: "demo.checkout",
    start: 5,
    end: 15,
    line: 3,
    version,
  };
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      kind: "compared",
      changes: [oneSpace, twoSpaces].map((path) => ({
        path,
        kind: "namedInterface",
        before: null,
        after,
      })),
      issues: [
        {
          path: "demo/file name/package-info.java",
          side: "base",
          reason: "syntax",
        },
        {
          path: escapedPath,
          side: "target",
          reason: "input",
          escapedPath: true,
        },
      ],
    })
    .mockResolvedValueOnce({
      kind: "source",
      line: 3,
      declaration: '@NamedInterface("spi")',
    });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <SpringModulithReview
      session="review"
      base={base}
      target={target}
      worktree
    />,
  );
  await user.click(screen.getByRole("button", { name: title }));
  const dialog = within(screen.getByRole("dialog", { name: title }));
  await user.click(dialog.getByRole("button", { name: compareLabel }));

  const first = "demo/a\\u0020b/package-info.java";
  const second = "demo/a\\u0020\\u0020b/package-info.java";
  expect(dialog.getByText(first)).toBeDefined();
  expect(dialog.getByText(second)).toBeDefined();
  expect(
    dialog.getByText("demo/file\\u0020name/package-info.java"),
  ).toBeDefined();
  expect(dialog.getByText(escapedPath).textContent).toBe(escapedPath);
  expect(
    dialog.getByRole("button", { name: `作業ツリー · ${first}:3` }),
  ).toBeDefined();
  await user.click(
    dialog.getByRole("button", { name: `作業ツリー · ${second}:3` }),
  );
  const source = within(dialog.getByRole("region", { name: "宣言のソース" }));
  expect(source.getByText(`${second}:3`)).toBeDefined();
  expect(invoke).toHaveBeenLastCalledWith("springModulithSource", "review", {
    path: twoSpaces,
    revision: target,
    start: 5,
    end: 15,
    version,
    worktree: true,
  });
});

it("宣言の読み込み中に Tab で移った操作へフォーカスを残す", async () => {
  const read = deferred<SpringModulithSource>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({
      kind: "compared",
      changes: [
        {
          path,
          kind: "namedInterface",
          before: null,
          after: {
            annotation: { kind: "namedInterface", names: ["spi"] },
            packageName: "demo.checkout",
            start: 5,
            end: 15,
            line: 3,
            version,
          },
        },
      ],
      issues: [],
    })
    .mockImplementationOnce(() => read.promise);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <SpringModulithReview
      session="review"
      base={base}
      target={target}
      worktree
    />,
  );
  await user.click(screen.getByRole("button", { name: title }));
  const dialog = within(screen.getByRole("dialog", { name: title }));
  await user.click(dialog.getByRole("button", { name: compareLabel }));
  await user.click(
    dialog.getByRole("button", { name: `作業ツリー · ${path}:3` }),
  );
  const source = dialog.getByRole("region", { name: "宣言のソース" });
  expect(within(source).getByText("宣言を読み込み中…")).toBeDefined();
  await user.tab({ shift: true });
  const nextControl = document.activeElement;
  expect(nextControl?.tagName).toBe("BUTTON");
  await act(async () =>
    read.resolve({
      kind: "source",
      line: 3,
      declaration: '@NamedInterface("spi")',
    }),
  );
  expect(within(source).getByText('@NamedInterface("spi")')).toBeDefined();
  expect(document.activeElement).toBe(nextControl);
});
