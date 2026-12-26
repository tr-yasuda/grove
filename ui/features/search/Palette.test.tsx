// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shortcuts } from "../settings/keyboard.ts";

import type { Result } from "./search.ts";

const transport = vi.hoisted(() => ({
  current: undefined as undefined | SearchPeer,
}));
class SearchPeer {
  last?: { query: string; id: number };
  onmessage?: (event: {
    data: { id: number; query: string; results: Result[] };
  }) => void;
  onerror?: () => void;
  constructor() {
    transport.current = this;
  }
  postMessage(request: { query: string; id: number }) {
    this.last = request;
  }
  deliver(...labels: string[]) {
    const request = this.last;
    if (!request) throw Error("No search request");
    this.onmessage?.({
      data: {
        ...request,
        results: labels.map((label) => ({ type: "File", label })),
      },
    });
  }
  terminate() {}
}
vi.mock("./search.worker.ts?worker", () => ({ default: SearchPeer }));
const { Palette } = await import("./Palette.tsx");
const setup = () => {
  const select = vi.fn();
  const view = render(
    <Palette
      bindings={shortcuts}
      sessions={[]}
      commands={false}
      select={select}
    />,
  );
  const peer = transport.current;
  if (!peer) throw Error("No worker");
  act(() => peer.deliver("alpha", "bravo"));
  return { peer, select, field: screen.getByRole("combobox"), view };
};
beforeEach(() => {
  vi.useFakeTimers();
  window.grove = { on: () => () => {}, invoke: async () => [] };
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("次の検索が失敗したらマウスでもキーボードでも古い結果を開けない", () => {
  const { peer, select, field } = setup();
  fireEvent.change(field, { target: { value: "updated" } });
  act(() => peer.onerror?.());
  const obsolete = screen.queryAllByRole("option")[0];
  if (obsolete) fireEvent.click(obsolete);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).not.toHaveBeenCalled();
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  expect(screen.getByRole("alert")).toBeTruthy();
});
it("遅れて届いた更新で候補の順番が変わっても選択したファイルを維持する", () => {
  const { peer, select, field, view } = setup();
  fireEvent.keyDown(field, { key: "ArrowDown" });
  view.rerender(
    <Palette
      bindings={shortcuts}
      sessions={[]}
      commands={false}
      select={select}
      meta={{
        rev: "latest",
        head: "head",
        branch: "main",
        branches: ["main"],
        trees: [],
        files: ["bravo", "alpha"],
        stagedChangesDiffer: false,
      }}
    />,
  );
  act(() => peer.deliver("bravo", "alpha"));
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledWith({ type: "File", label: "bravo" });
});
it("次の描画を待たずに連続入力をまとめ、古い検索結果とIMEの確定操作を無視する", () => {
  const { peer, select, field } = setup();
  const post = vi.spyOn(peer, "postMessage");
  fireEvent.change(field, { target: { value: "a" } });
  fireEvent.change(field, { target: { value: "ab" } });
  act(() => vi.advanceTimersByTime(0));
  expect(post).toHaveBeenCalledTimes(1);
  expect(peer.last?.query).toBe("ab");
  act(() => vi.advanceTimersByTime(32));
  expect(post).toHaveBeenCalledTimes(1);
  fireEvent.change(field, { target: { value: "abc" } });
  act(() => peer.deliver("ab"));
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(32));
  expect(peer.last?.query).toBe("abc");
  act(() => peer.deliver("abc"));
  fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
  expect(select).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledWith({ type: "File", label: "abc" });
});
it("スクロール前でも末尾の候補へ移動でき、次の検索中は候補を開けない", () => {
  const { peer, field, select } = setup();
  fireEvent.change(field, { target: { value: "sample" } });
  act(() => vi.advanceTimersByTime(32));
  act(() =>
    peer.deliver(
      ...Array.from({ length: 60 }, (_, position) => `sample-${position}`),
    ),
  );
  fireEvent.keyDown(field, { key: "End", ctrlKey: true });
  const last = screen.getByRole("option", { selected: true });
  expect(last.textContent).toContain("sample-59");
  expect(last.getAttribute("aria-setsize")).toBe("60");
  fireEvent.change(field, { target: { value: "next" } });
  fireEvent.click(last);
  expect(select).not.toHaveBeenCalled();
});
it("スクロールすると残りの検索結果を表示できる", () => {
  const { peer, field } = setup();
  fireEvent.change(field, { target: { value: "path" } });
  act(() => vi.advanceTimersByTime(32));
  act(() =>
    peer.deliver(
      ...Array.from({ length: 60 }, (_, position) => `path-${position}`),
    ),
  );
  fireEvent.scroll(screen.getByRole("listbox"));
  expect(screen.getByText("path-59")).toBeTruthy();
});
it("新しい検索で先頭候補の位置が変わらなくても画面内に表示する", () => {
  const { peer, field } = setup();
  fireEvent.scroll(screen.getByRole("listbox"));
  const scroll = vi.mocked(Element.prototype.scrollIntoView);
  scroll.mockClear();
  fireEvent.change(field, { target: { value: "new" } });
  act(() => vi.advanceTimersByTime(32));
  act(() => peer.deliver("new.ts", "new.txt"));
  expect(scroll.mock.instances).toContain(
    screen.getByRole("option", { selected: true }),
  );
});

it("要対応検索は履歴の応答に影響されず、解決した要求とアーカイブを除く", () => {
  const { peer, select, field, view } = setup();
  const session = {
    id: "1",
    name: "API",
    base: "base",
    repo: "/repo",
    cwd: "/cwd",
    state: "waiting" as const,
    archived: 0,
  };
  function refresh(state: "waiting" | "running") {
    view.rerender(
      <Palette
        bindings={shortcuts}
        sessions={[
          { ...session, state },
          { ...session, id: "2", archived: 1 },
        ]}
        commands={false}
        select={select}
      />,
    );
  }
  refresh("waiting");
  fireEvent.change(field, { target: { value: "@inbox api" } });
  act(() => peer.deliver("obsolete"));
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledWith(
    expect.objectContaining({ id: "1", type: "Session" }),
  );
  refresh("running");
  expect(screen.queryByRole("option")).toBeNull();
  fireEvent.change(field, { target: { value: "@running" } });
  expect(screen.getByRole("option").textContent).toContain("API");
  fireEvent.change(field, { target: { value: "alpha" } });
  act(() => vi.runOnlyPendingTimers());
  act(() => peer.deliver("alpha"));
  expect(screen.getByRole("option").textContent).toContain("alpha");
});

it("先頭の待機が解消しても選択中のセッションを維持する", () => {
  const { select, field, view } = setup();
  function show(ids: string[]) {
    const sessions = ids.map((id) => ({
      id,
      name: id,
      base: "base",
      repo: "/repo",
      cwd: "/" + id,
      state: "waiting" as const,
      archived: 0,
    }));
    view.rerender(
      <Palette
        bindings={shortcuts}
        sessions={sessions}
        commands={false}
        select={select}
      />,
    );
  }
  show(["A", "B", "C"]);
  fireEvent.change(field, { target: { value: "@waiting" } });
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.scroll(screen.getByRole("listbox"));
  const scroll = vi.mocked(Element.prototype.scrollIntoView);
  scroll.mockClear();
  show(["B", "C"]);
  expect(scroll.mock.instances).toContain(
    screen.getByRole("option", { selected: true }),
  );
  scroll.mockClear();
  show(["B", "C"]);
  expect(scroll).not.toHaveBeenCalled();
  show([...Array.from({ length: 40 }, (_, i) => String(i)), "B", "C"]);
  expect(scroll.mock.instances).toContain(
    screen.getByRole("option", { selected: true }),
  );
  fireEvent.wheel(screen.getByRole("listbox"));
  scroll.mockClear();
  show(["B", "C"]);
  expect(scroll).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ id: "B" }));
});

it("手動スクロールでは先頭に戻らず、先頭への追加後も初期選択が変わらない", () => {
  const { select, field, view } = setup();
  function show(ids: string[]) {
    const sessions = ids.map((id) => ({
      id,
      name: id,
      base: "base",
      repo: "/repo",
      cwd: "/" + id,
      state: "waiting" as const,
      archived: 0,
    }));
    view.rerender(
      <Palette
        bindings={shortcuts}
        sessions={sessions}
        commands={false}
        select={select}
      />,
    );
  }
  show(["B", "C"]);
  fireEvent.change(field, { target: { value: "@waiting" } });
  vi.mocked(Element.prototype.scrollIntoView).mockClear();
  fireEvent.scroll(screen.getByRole("listbox"));
  show(["B", "C"]);
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  show(["A", "B", "C"]);
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Enter" });
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ id: "B" }));
});

it("パレットを開いた後に読み込んだプラグインも入力中の検索に反映する", () => {
  const props = {
    bindings: shortcuts,
    sessions: [],
    commands: true,
    select: vi.fn(),
  };
  const { rerender } = render(<Palette {...props} plugins={[]} />);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "Echo" } });
  const plugin = { type: "Plugin", id: "team.test.echo", label: "Echo" };
  rerender(
    <Palette
      {...props}
      plugins={[plugin]}
      pluginTitle={() => "team.test.echo"}
    />,
  );
  expect(screen.getByRole("option", { name: /Echo/ }).title).toBe(
    "team.test.echo",
  );
  fireEvent.click(screen.getByRole("option", { name: /Echo/ }));
  expect(props.select).toHaveBeenCalledWith(plugin);
});
