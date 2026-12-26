// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Tree } from "./Tree.tsx";
import { writeReview, REVIEW_RECORDS } from "../../shared/reviewStorage.ts";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});
const filePaths = Array.from(
  { length: 100_000 },
  (_, position) => `source-${position}.ts`,
);
const treeProps = {
  editing: true,
  files: filePaths,
  changes: [],
  dir: "",
  folder: () => {},
  view: () => {},
};

it("ほかのペインからフォーカスを奪わずに画面外の検索結果を表示する", () => {
  const pane = render(
    <>
      <button type="button">Agent</button>
      <Tree {...treeProps} />
    </>,
  );
  const agent = screen.getByText("Agent");
  agent.focus();
  pane.rerender(
    <>
      <button type="button">Agent</button>
      <Tree {...treeProps} current="source-90000.ts" />
    </>,
  );
  expect(document.activeElement).toBe(agent);
  const selected = screen.getByTitle("source-90000.ts");
  expect(selected.tabIndex).toBe(0);
  expect(selected.getAttribute("aria-current")).toBe("true");
  expect(screen.getAllByTestId("file").length).toBeLessThan(50);
  expect(selected.closest("li")?.getAttribute("aria-setsize")).toBe("100000");
  expect(selected.closest("li")?.getAttribute("aria-posinset")).toBe("90001");
});

it("10万件の変更でも末尾にすぐ移動でき、ホイール操作で対象が画面外に出てもフォーカスを保つ", () => {
  const changes = filePaths.map((path) => ({
    status: "M",
    path,
    oldPath: path,
  }));
  const view = vi.fn();
  render(
    <Tree
      {...treeProps}
      editing={false}
      files={[]}
      changes={changes}
      view={view}
    />,
  );
  const first = screen.getByTitle(filePaths[0]);
  act(() => first.focus());
  fireEvent.keyDown(first, { key: "End" });
  const last = screen.getByTitle(filePaths[filePaths.length - 1]);
  expect(document.activeElement).toBe(last);
  expect(view).not.toHaveBeenCalled();
  fireEvent.scroll(screen.getByRole("region"), { target: { scrollTop: 0 } });
  expect(document.activeElement).toBe(last);
  expect(screen.getAllByTestId("change").length).toBeLessThan(50);
  fireEvent.keyDown(last, { key: "Home" });
  expect(document.activeElement).toBe(screen.getByTitle(filePaths[0]));
  fireEvent.click(screen.getByTitle(filePaths[0]));
  expect(view).toHaveBeenCalledExactlyOnceWith(false, filePaths[0]);
});

function Browser() {
  const [dir, folder] = useState("");
  return (
    <Tree
      {...treeProps}
      dir={dir}
      folder={folder}
      files={dir ? ["nested.ts"] : [...filePaths, "z/"]}
    />
  );
}

it("フォルダーから戻ると先頭ではなく元のフォルダーの行に移動する", () => {
  render(<Browser />);
  const first = screen.getByTitle(filePaths[0]);
  act(() => first.focus());
  fireEvent.keyDown(first, { key: "End" });
  fireEvent.keyDown(screen.getByTitle("z/"), { key: "ArrowRight" });
  expect(document.activeElement).toBe(screen.getByTitle("z/nested.ts"));
  fireEvent.keyDown(screen.getByTitle("z/nested.ts"), { key: "Backspace" });
  expect(document.activeElement).toBe(screen.getByTitle("z/"));
});

it("IME変換中や修飾キーを押している間はキーボードで項目を移動しない", () => {
  render(<Tree {...treeProps} />);
  const first = screen.getByTitle(filePaths[0]);
  act(() => first.focus());
  fireEvent.keyDown(first, { key: "ArrowDown", keyCode: 229 });
  fireEvent.keyDown(first, { key: "ArrowDown", shiftKey: true });
  expect(document.activeElement).toBe(first);
});

it("メタデータの更新後も選択項目とは独立してキーボードのカーソル位置を維持する", () => {
  const pane = render(<Tree {...treeProps} current={filePaths[0]} />);
  const first = screen.getByTitle(filePaths[0]);
  act(() => first.focus());
  fireEvent.keyDown(first, { key: "End" });
  const last = screen.getByTitle(filePaths[filePaths.length - 1]);
  expect(document.activeElement).toBe(last);
  pane.rerender(
    <Tree
      {...treeProps}
      files={[...filePaths, "z.ts"]}
      current={filePaths[0]}
    />,
  );
  expect(last.tabIndex).toBe(0);
  expect(document.activeElement).toBe(last);
});

it.each([true, false])(
  "項目が挿入されても画面外の同じパスにフォーカスを保つ（編集中＝%s）",
  (editing) => {
    const propsFor = (paths: string[]) => ({
      ...treeProps,
      editing,
      files: editing ? paths : [],
      changes: editing
        ? []
        : paths.map((path) => ({ path, oldPath: path, status: "M" })),
    });
    const pane = render(<Tree {...propsFor(filePaths)} />);
    const first = screen.getByTitle(filePaths[0]);
    act(() => first.focus());
    fireEvent.keyDown(first, { key: "End" });
    const last = screen.getByTitle(filePaths[filePaths.length - 1]);
    fireEvent.scroll(screen.getByRole("region"), { target: { scrollTop: 0 } });
    pane.rerender(<Tree {...propsFor(["a.ts", ...filePaths])} />);
    expect(document.activeElement === last).toBe(true);
    expect(last.tabIndex).toBe(0);
    expect(last.dataset.index).toBe(String(filePaths.length));
  },
);

it("確認済みの件数を変えずに表示中の版を記録し、同じ版とも比較できる", () => {
  const from = vi.fn();
  const flushDraftStorage = vi.fn(async () => {});
  vi.stubGlobal("grove", { flushDraftStorage });
  const target = "e".repeat(40);
  render(
    <Tree
      {...treeProps}
      editing={false}
      current="a"
      changes={[{ path: "a", oldPath: "a", status: "M", version: "one" }]}
      review={{
        session: "direct",
        base: "main",
        defaultBase: "main",
        target,
        from,
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "この版をレビュー済みにする" }),
  );
  expect(screen.getByRole("checkbox", { name: "確認済み 0/1" })).toBeTruthy();
  expect(flushDraftStorage).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "前回レビュー以降" }));
  expect(from).toHaveBeenCalledWith(target);
  localStorage.clear();
});

it("確認済みの版を再起動後も保持し、更新されたファイルだけを再表示して前回の版と比較できる", () => {
  localStorage.clear();
  const from = vi.fn();
  const target = "a".repeat(40);
  const review = {
    session: "A",
    base: "main",
    defaultBase: "main",
    target,
    from,
  };
  const changes = ["a", "b"].map((path) => ({
    path,
    oldPath: path,
    status: "M",
    version: "one",
  }));
  const props = { ...treeProps, editing: false, changes, review };
  const pane = render(<Tree {...props} current="a" />);
  fireEvent.click(screen.getByRole("checkbox", { name: /確認済み/ }));
  pane.rerender(<Tree {...props} current="b" />);
  fireEvent.click(screen.getByRole("checkbox", { name: /確認済み/ }));
  fireEvent.click(
    screen.getByRole("button", { name: "この版をレビュー済みにする" }),
  );
  pane.unmount();
  const updated = {
    ...props,
    changes: [changes[0], { ...changes[1], version: "two" }],
    review: { ...review, target: "b".repeat(40) },
  };
  const resumed = render(<Tree {...updated} current="b" />);
  fireEvent.click(screen.getByRole("button", { name: "未確認のみ" }));
  expect(screen.queryByTitle("a")).toBeNull();
  expect(screen.getByRole("button", { name: /b · 確認後に変更/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "前回レビュー以降" }));
  expect(from).toHaveBeenCalledExactlyOnceWith(target);
  resumed.rerender(
    <Tree
      {...updated}
      changes={[updated.changes[1]]}
      review={{ ...updated.review, base: target }}
      current="b"
    />,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: /確認済み/ }));
  fireEvent.click(
    screen.getByRole("button", { name: "この版をレビュー済みにする" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "すべての変更" }));
  expect(from).toHaveBeenLastCalledWith("");
  resumed.rerender(
    <Tree
      {...updated}
      review={{ ...updated.review, session: "B" }}
      current="a"
    />,
  );
  expect(screen.queryByRole("button", { name: "前回レビュー以降" })).toBeNull();
  expect(screen.getByRole("checkbox", { name: "確認済み 0/2" })).toBeTruthy();
  localStorage.clear();
});

it("キーボードで比較元を切り替えると、読み込み中も変更一覧にフォーカスが残る", async () => {
  const user = userEvent.setup();
  const baseline = "c".repeat(40);
  const key = "grove.lastReview.focus";
  localStorage.setItem(key, JSON.stringify(baseline));
  const change = {
    path: "api.ts",
    oldPath: "api.ts",
    status: "M",
    version: "one",
  };
  const from = vi.fn();
  const tree = (base: string, loading = false) => (
    <Tree
      {...treeProps}
      editing={false}
      current={loading ? undefined : change.path}
      changes={loading ? [] : [change]}
      review={{
        session: "focus",
        base,
        defaultBase: "main",
        target: "d".repeat(40),
        from,
      }}
    />
  );
  try {
    const pane = render(tree("main"));
    screen.getByRole("button", { name: "前回レビュー以降" }).focus();
    await user.keyboard("{Enter}");
    expect(from).toHaveBeenLastCalledWith(baseline);
    pane.rerender(tree(baseline, true));
    const region = screen.getByRole("region", { name: "変更ファイル" });
    expect(document.activeElement).toBe(region);
    pane.rerender(tree(baseline));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByTitle(change.path));
    screen.getByRole("button", { name: "すべての変更" }).focus();
    await user.keyboard(" ");
    expect(from).toHaveBeenLastCalledWith("");
    pane.rerender(tree("main"));
    expect(document.activeElement).toBe(screen.getByTitle(change.path));
    const otherPane = render(<button type="button">Agent</button>);
    const agent = otherPane.getByText("Agent");
    await user.click(screen.getByRole("button", { name: "前回レビュー以降" }));
    agent.focus();
    pane.rerender(tree(baseline));
    expect(document.activeElement).toBe(agent);
  } finally {
    localStorage.removeItem(key);
  }
});

it("保存上限を超える確認状況は画面内に残し、一時的な状態であることを知らせる", () => {
  const review = {
    session: "large",
    base: "main",
    defaultBase: "main",
    target: "a".repeat(40),
    from: vi.fn(),
  };
  const change = {
    path: "a",
    oldPath: "a",
    status: "M",
    version: "x".repeat(512 * 1024),
  };
  render(
    <Tree
      {...treeProps}
      editing={false}
      review={review}
      current="a"
      changes={[change]}
    />,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: /確認済み/ }));
  expect(screen.getByRole("checkbox", { name: "確認済み 1/1" })).toBeTruthy();
  expect(screen.getByText(/確認状況を保存できません/)).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "この版をレビュー済みにする" }),
  );
  expect(screen.getByText(/確認状況を保存できません/)).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: /確認済み/ }));
  expect(screen.queryByText(/確認状況を保存できません/)).toBeNull();
});

it("完了地点の保存失敗は再試行に成功すると解消し、未保存の確認状況とは区別する", () => {
  const review = {
    session: "retry",
    base: "main",
    defaultBase: "main",
    target: "f".repeat(40),
    from: vi.fn(),
  };
  const change = {
    path: "retry.ts",
    oldPath: "retry.ts",
    status: "M",
    version: "1",
  };
  render(
    <Tree
      {...treeProps}
      editing={false}
      review={review}
      current={change.path}
      changes={[change]}
    />,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: /確認済み/ }));
  const save = screen.getByRole("button", {
    name: "この版をレビュー済みにする",
  });
  const spy = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw new DOMException("denied", "SecurityError");
    });
  try {
    fireEvent.click(save);
    expect(screen.getByText(/レビュー完了を記録できません/)).toBeTruthy();
    fireEvent.click(save);
    expect(screen.queryByText(/記録できません|失われます/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "この版をレビュー済みにする" }),
    ).toBeNull();
    expect(localStorage.getItem("grove.lastReview.retry")).toContain(
      review.target,
    );
  } finally {
    spy.mockRestore();
    localStorage.clear();
  }
});

it("保存上限で削除された完了地点は表示中の比較元からも消える", () => {
  localStorage.clear();
  try {
    writeReview("grove.lastReview.active", "a".repeat(40));
    render(
      <Tree
        {...treeProps}
        editing={false}
        changes={[]}
        review={{
          session: "active",
          base: "main",
          defaultBase: "main",
          target: "b".repeat(40),
          from: vi.fn(),
        }}
      />,
    );
    expect(
      screen.getByRole("button", { name: "前回レビュー以降" }),
    ).toBeTruthy();
    act(() => {
      for (let i = 0; i < REVIEW_RECORDS; i++)
        writeReview("grove.lastReview." + i, "c".repeat(40));
    });
    expect(
      screen.queryByRole("button", { name: "前回レビュー以降" }),
    ).toBeNull();
  } finally {
    localStorage.clear();
  }
});

it("読めないパスを操作対象から外し、残りを確認してもレビューを完了させない", () => {
  const label = "bad-\\xff";
  const props = {
    ...treeProps,
    editing: false,
    files: [label],
    current: label,
    review: {
      session: "invalid",
      base: "main",
      defaultBase: "main",
      target: "b".repeat(40),
      from: vi.fn(),
    },
    changes: [{ status: "A", path: label, oldPath: label, version: "v1" }],
    unsupportedPaths: [label],
  };
  const pane = render(<Tree {...props} />);
  expect(screen.getByText(/UTF-8/)).toBeTruthy();
  expect(screen.getAllByText(label)).toHaveLength(2);
  expect(screen.getAllByTestId("change")).toHaveLength(1);
  fireEvent.click(screen.getByRole("checkbox", { name: /確認済み 0\/2/ }));
  expect(
    screen.queryByRole("button", { name: "この版をレビュー済みにする" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "未確認のみ" }));
  expect(screen.getByText(label)).toBeTruthy();
  expect(screen.queryByText("すべて確認済み")).toBeNull();
  pane.rerender(<Tree {...props} editing />);
  expect(screen.getByText(/UTF-8/)).toBeTruthy();
  expect(screen.getAllByTestId("file")).toHaveLength(1);
});
